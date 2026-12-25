//! Answers a question about the screen: takes a picture, sends it to the answer service and
//! passes the reply to the window piece by piece.

use std::{thread, time::Duration};

use base64::{Engine, engine::general_purpose::STANDARD};
use image::{DynamicImage, RgbaImage, codecs::jpeg::JpegEncoder, imageops::FilterType};
use reqwest::{Client, Response};
use serde::Deserialize;
use serde_json::{Value, json};
use tauri::{State, WebviewWindow, async_runtime::spawn_blocking, ipc::Channel};
use xcap::Monitor;

use crate::{
    panel,
    region::{self, Region},
    session::{OFFLINE, Session},
};

const API: &str = "https://overlay-app.cuagain1000.workers.dev/api/answer";
const CUT: &str = "The answer was cut short. Please try again.";
const NO_PICTURE: &str = "Couldn't take a picture of the screen.";
const NO_PERMISSION: &str = "This app isn't allowed to see your screen. In System Settings > Privacy & Security, turn on \"Overlay\" for screen recording. If it's already on, remove it with − and add it again with +. Then quit this app from the menu bar and open it again.";
/// Enough to read text on, and well under the size the service accepts.
const LONGEST_SIDE: u32 = 1280;
/// Sent with the picture. The service's "solve" mode also has the question worked out first; left
/// alone, it expects code. Asked for the answer straight away, the AI often guesses it wrong.
/// `answer_in` leaves the working out, and src/Answer.tsx turns the rest into the panel.
const MODE: &str = "solve";
const HOW_TO_ANSWER: &str = r"Answer the question on this screen. It can be about any subject, not only maths.

Start by working the question out in short notes between <work> and </work>. Check them before you go on.

Then, on the next line: only the answer, as short as possible, with no label in front of it.
Then a blank line, then the explanation in two to five short steps, each on its own line.
Write each step as one or two short sentences that someone new to the subject can follow. Use everyday words, and say why each step works.

Put all maths between \( and \), on the first line too. Put a line of working on its own line between \[ and \].
Don't use headings, tables or bold. If the answer is code, put it in a ``` block after the first line.
If you can't find or read the question, say so in one line.";

/// One message from the service. Matches answerStream in web/app/api/answer/route.ts.
#[derive(Debug, PartialEq, Deserialize)]
#[serde(untagged)]
enum Message {
    Text { t: String },
    Failed { e: String },
    Done { cut: bool },
}

/// Takes the complete messages out of `buffer` and leaves an unfinished one for next time.
fn take_messages(buffer: &mut Vec<u8>) -> Vec<Message> {
    let mut messages = Vec::new();
    while let Some(end) = buffer.windows(2).position(|pair| pair == b"\n\n") {
        let event: Vec<u8> = buffer.drain(..end + 2).collect();
        if let Some(data) = event.strip_prefix(b"data: ") {
            messages.extend(serde_json::from_slice::<Message>(data));
        }
    }
    messages
}

/// The part of a reply to show: all of it but the working, which it starts with.
fn answer_in(reply: &str) -> &str {
    let reply = reply.trim_start();
    if let Some(rest) = reply.strip_prefix("<work>") {
        return rest
            .split_once("</work>")
            .map_or("", |(_, answer)| answer.trim_start());
    }
    // This may still turn into the mark.
    if "<work>".starts_with(reply) {
        ""
    } else {
        reply
    }
}

/// The reply so far, and how much of its answer has been shown.
#[derive(Default)]
struct Reply {
    text: String,
    shown: usize,
}

impl Reply {
    /// Adds the next piece and returns what can be shown because of it.
    fn add(&mut self, piece: &str) -> &str {
        self.text.push_str(piece);
        let answer = answer_in(&self.text);
        let new = &answer[self.shown..];
        self.shown = answer.len();
        new
    }
}

fn encode(picture: RgbaImage, region: Option<Region>) -> Result<String, String> {
    let picture = match region {
        Some(region) => region::crop(picture, region),
        None => picture,
    };
    let mut picture = DynamicImage::ImageRgba8(picture);
    if picture.width().max(picture.height()) > LONGEST_SIDE {
        picture = picture.resize(LONGEST_SIDE, LONGEST_SIDE, FilterType::Triangle);
    }
    let mut jpeg = Vec::new();
    // JPEG has no transparency.
    picture
        .to_rgb8()
        .write_with_encoder(JpegEncoder::new_with_quality(&mut jpeg, 80))
        .map_err(|e| format!("{NO_PICTURE} {e}"))?;
    Ok(STANDARD.encode(jpeg))
}

/// Whether macOS lets this app see the screen. If not, asks macOS to offer it: that adds the app
/// to the list in System Settings, so the user only has to turn on its switch.
#[cfg(target_os = "macos")]
fn may_see_screen() -> bool {
    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        safe fn CGPreflightScreenCaptureAccess() -> bool;
        safe fn CGRequestScreenCaptureAccess() -> bool;
    }
    CGPreflightScreenCaptureAccess() || CGRequestScreenCaptureAccess()
}

#[cfg(not(target_os = "macos"))]
fn may_see_screen() -> bool {
    true
}

/// Refuses without permission, because macOS may still give a picture, with the windows missing.
fn capture(allowed: bool, region: Option<Region>) -> Result<String, String> {
    if !allowed {
        return Err(NO_PERMISSION.into());
    }
    let failed = |e| format!("{NO_PICTURE} {e}");
    let mut monitors = Monitor::all().map_err(failed)?;
    let main = monitors
        .iter()
        .position(|m| m.is_primary().unwrap_or(false))
        .unwrap_or(0);
    if monitors.is_empty() {
        return Err(NO_PICTURE.into());
    }
    let picture = monitors.swap_remove(main).capture_image();
    encode(picture.map_err(failed)?, region)
}

/// Sends the picture, with a new access token if the first one has run out.
async fn send(picture: &str, session: &Session) -> Result<Response, String> {
    let client = Client::builder()
        .connect_timeout(Duration::from_secs(20))
        .read_timeout(Duration::from_secs(60))
        .build()
        .map_err(|_| OFFLINE)?;
    let body = json!({
        "mode": MODE,
        "text": HOW_TO_ANSWER,
        "image": picture,
        "mimeType": "image/jpeg",
    });
    let post = |token: &str| client.post(API).bearer_auth(token).json(&body).send();

    let token = session.access_token(None).await?;
    let mut reply = post(&token).await.map_err(|_| OFFLINE)?;
    if reply.status() == 401 {
        let token = session.access_token(Some(&token)).await?;
        reply = post(&token).await.map_err(|_| OFFLINE)?;
    }
    if reply.status() == 200 {
        return Ok(reply);
    }
    let refusal: Value = reply.json().await.map_err(|_| OFFLINE)?;
    Err(refusal["error"].as_str().unwrap_or(OFFLINE).into())
}

/// Hides the window while the picture is taken, so an old answer isn't in it.
#[tauri::command]
pub async fn ask_image(
    window: WebviewWindow,
    session: State<'_, Session>,
    on_text: Channel<String>,
    region: Option<Region>,
) -> Result<(), String> {
    let was_visible = window.is_visible().unwrap_or(false);
    panel::hide(&window);
    let picture = spawn_blocking(move || {
        if was_visible {
            thread::sleep(Duration::from_millis(150));
        }
        capture(may_see_screen(), region)
    })
    .await;
    panel::hang(&window);
    let _ = window.show();

    let picture = picture.map_err(|_| NO_PICTURE)??;
    let mut response = send(&picture, &session).await?;
    let mut reply = Reply::default();
    let mut buffer = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| OFFLINE)? {
        buffer.extend_from_slice(&chunk);
        for message in take_messages(&mut buffer) {
            match message {
                Message::Text { t } => {
                    let new = reply.add(&t);
                    if !new.is_empty() {
                        on_text.send(new.into()).map_err(|e| e.to_string())?;
                    }
                }
                Message::Failed { e } => return Err(e),
                Message::Done { cut: true } => return Err(CUT.into()),
                Message::Done { cut: false } => return Ok(()),
            }
        }
    }
    Err(CUT.into())
}

#[cfg(test)]
mod tests {
    use std::time::Instant;

    use super::*;

    #[test]
    fn a_message_split_between_chunks_is_read_once_it_is_whole() {
        let whole = "data: {\"t\":\"caf\u{e9}\"}\n\n".as_bytes();
        let middle_of_the_accent = whole.len() - 5;
        let mut buffer = whole[..middle_of_the_accent].to_vec();
        assert_eq!(take_messages(&mut buffer), []);
        buffer.extend_from_slice(&whole[middle_of_the_accent..]);
        let text = Message::Text {
            t: "caf\u{e9}".into(),
        };
        assert_eq!(take_messages(&mut buffer), [text]);
        assert!(buffer.is_empty());
    }

    #[test]
    fn every_kind_of_message_is_told_apart() {
        let mut buffer = concat!(
            "data: {\"t\":\"4\"}\n\n",
            "data: {\"e\":\"busy\"}\n\n",
            "data: {\"done\":true,\"cut\":true,\"ms\":9,\"ttft\":null,\"remaining\":3}\n\n",
        )
        .as_bytes()
        .to_vec();
        assert_eq!(
            take_messages(&mut buffer),
            [
                Message::Text { t: "4".into() },
                Message::Failed { e: "busy".into() },
                Message::Done { cut: true },
            ]
        );
    }

    /// What each piece of a reply adds to the panel.
    fn shown(pieces: &[&str]) -> Vec<String> {
        let mut reply = Reply::default();
        pieces.iter().map(|piece| reply.add(piece).into()).collect()
    }

    #[test]
    fn the_working_is_never_shown() {
        let pieces = [
            "<wo",
            "rk>24 loaves, so 72",
            " muffins</wo",
            "rk>\n",
            "\n72",
            "\n\nFirst,",
        ];
        assert_eq!(shown(&pieces), ["", "", "", "", "72", "\n\nFirst,"]);
        assert_eq!(shown(&["<work>3 x 24</work>\n72\n"]), ["72\n"]);
    }

    #[test]
    fn an_answer_without_working_is_shown_as_it_comes() {
        assert_eq!(shown(&["7", "2\n\nFirst,"]), ["7", "2\n\nFirst,"]);
        assert_eq!(
            shown(&["<", "\n\nThe left side is smaller."]),
            ["", "<\n\nThe left side is smaller."]
        );
    }

    #[test]
    fn the_ai_is_told_to_mark_its_working_the_way_it_is_looked_for() {
        assert!(HOW_TO_ANSWER.contains("between <work> and </work>"));
    }

    #[test]
    fn without_permission_there_is_a_reason_and_no_picture() {
        assert_eq!(capture(false, None), Err(NO_PERMISSION.into()));
    }

    #[test]
    fn the_app_is_called_what_system_settings_calls_it() {
        let config: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let name = config["productName"].as_str().unwrap();
        assert!(NO_PERMISSION.contains(&format!("\"{name}\"")), "{NO_PERMISSION}");
    }

    #[test]
    fn a_large_screen_is_shrunk_to_a_jpeg_the_service_accepts() {
        // Noise is the hardest picture to compress.
        let mut seed = 1u32;
        let screen = RgbaImage::from_fn(3456, 2234, |_, _| {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            image::Rgba(seed.to_be_bytes())
        });
        let sent = encode(screen, None).unwrap();
        assert!(sent.len() <= 2_600_000, "{} characters", sent.len());
        let jpeg = STANDARD.decode(sent).unwrap();
        let picture = image::load_from_memory(&jpeg).unwrap();
        assert_eq!((picture.width(), picture.height()), (1280, 827));
    }

    #[test]
    fn a_screen_two_fifths_full_of_text_is_sent_in_under_180_kb() {
        // Lines of made-up letters, each a few strokes in its own 16 x 28 pixel space.
        let mut seed = 1u32;
        let mut random = |below: u32| {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (seed >> 16) % below
        };
        let mut screen = RgbaImage::from_pixel(2940, 1912, image::Rgba([255; 4]));
        for top in (100..1800).step_by(52) {
            for left in (200..1580).step_by(16) {
                if random(6) == 0 {
                    continue; // a space between words
                }
                for _ in 0..3 {
                    let (x, y) = (left + random(10), top + random(20));
                    let (w, h) = if random(2) == 0 { (3, 28) } else { (12, 3) };
                    for (dx, dy) in (0..w).flat_map(|dx| (0..h).map(move |dy| (dx, dy))) {
                        if y + dy < top + 28 {
                            screen.put_pixel(x + dx, y + dy, image::Rgba([20, 20, 20, 255]));
                        }
                    }
                }
            }
        }
        let jpeg = STANDARD.decode(encode(screen, None).unwrap()).unwrap();
        assert!(jpeg.len() < 180_000, "{} bytes", jpeg.len());
    }

    #[test]
    fn a_region_is_cut_out_before_the_picture_is_shrunk() {
        // Otherwise a small region would lose the detail that makes its text readable.
        let region = Region {
            x: 0.5,
            y: 0.5,
            width: 0.25,
            height: 0.25,
        };
        let sent = encode(RgbaImage::new(3456, 2234), Some(region)).unwrap();
        let picture = image::load_from_memory(&STANDARD.decode(sent).unwrap()).unwrap();
        assert_eq!(picture.width(), 864);
    }

    /// Test builds of the app are used for real questions, so they have to be quick as well.
    #[test]
    fn a_5k_screen_is_shrunk_in_under_a_second_in_a_test_build() {
        let screen = RgbaImage::new(5120, 2880);
        let started = Instant::now();
        encode(screen, None).unwrap();
        let took = started.elapsed();
        assert!(took < Duration::from_secs(1), "took {took:?}");
    }
}
