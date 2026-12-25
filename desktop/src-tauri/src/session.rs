//! Activates this computer and keeps its session. The refresh token lives in the system's
//! password store and never reaches the window, which only learns the resulting status.

use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tauri::{State, async_runtime::Mutex};

const API: &str = "https://overlay-app.cuagain1000.workers.dev/api/device";
pub const OFFLINE: &str = "Couldn't reach the server. Check your internet connection and try again.";

/// Held during every call: a refresh token works once, so two calls must not share one.
/// Holds the access token that questions are sent with, once there is one.
#[derive(Default)]
pub struct Session(Mutex<Option<String>>);

#[derive(Debug, PartialEq, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum Status {
    Ready { used: u32, seats: u32 },
    NeedsKey { message: Option<String> },
    Problem { message: String },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Activated {
    access_token: String,
    refresh_token: String,
    used: u32,
    seats: u32,
}

#[derive(Debug, PartialEq)]
enum Failure {
    /// The token is no use any more.
    NotActivated,
    Other(String),
}

fn read(status: u16, body: &str) -> Result<Value, Failure> {
    if status == 401 {
        return Err(Failure::NotActivated);
    }
    // A page that isn't ours, such as a Wi-Fi login, is not JSON.
    let reply: Value = serde_json::from_str(body).map_err(|_| Failure::Other(OFFLINE.into()))?;
    if status == 200 {
        return Ok(reply);
    }
    Err(Failure::Other(
        reply["error"].as_str().unwrap_or(OFFLINE).into(),
    ))
}

async fn post(path: &str, body: Value) -> Result<Value, Failure> {
    let offline = |_| Failure::Other(OFFLINE.into());
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(offline)?;
    let reply = client
        .post(format!("{API}/{path}"))
        .json(&body)
        .send()
        .await
        .map_err(offline)?;
    let status = reply.status().as_u16();
    read(status, &reply.text().await.map_err(offline)?)
}

/// Hashed with the app's name, so the id itself is never sent and no other service can match it.
fn fingerprint(machine_id: &str) -> String {
    format!(
        "{:x}",
        Sha256::digest(format!("overlay-app:{}", machine_id.trim()))
    )
}

/// Where the refresh token is kept: Keychain on a Mac, Credential Manager on Windows.
fn store() -> keyring::Result<keyring::Entry> {
    keyring::Entry::new("com.roenyourboat.overlayapp", "refresh-token")
}

fn save(reply: Value, access: &mut Option<String>) -> Result<Status, Failure> {
    let new: Activated =
        serde_json::from_value(reply).map_err(|_| Failure::Other(OFFLINE.into()))?;
    store()
        .and_then(|s| s.set_password(&new.refresh_token))
        .map_err(locked)?;
    *access = Some(new.access_token);
    Ok(Status::Ready {
        used: new.used,
        seats: new.seats,
    })
}

fn saved() -> Result<Option<String>, Failure> {
    match store().and_then(|s| s.get_password()) {
        Ok(token) => Ok(Some(token)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(locked(e)),
    }
}

fn forget() -> Result<Status, Failure> {
    match store().and_then(|s| s.delete_credential()) {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(Status::NeedsKey { message: None }),
        Err(e) => Err(locked(e)),
    }
}

fn locked(e: keyring::Error) -> Failure {
    Failure::Other(format!("Couldn't use this computer's password store: {e}"))
}

/// Swaps the saved refresh token for new tokens.
async fn refresh(access: &mut Option<String>) -> Result<Status, Failure> {
    *access = None;
    let Some(token) = saved()? else {
        return Ok(Status::NeedsKey { message: None });
    };
    match post("refresh", json!({ "refreshToken": token })).await {
        Err(Failure::NotActivated) => forget(),
        reply => save(reply?, access),
    }
}

impl Session {
    /// The token to send a question with. Pass the one that was `refused` to get a new one.
    pub async fn access_token(&self, refused: Option<&str>) -> Result<String, String> {
        let mut access = self.0.lock().await;
        if access.is_none() || access.as_deref() == refused {
            if let Status::Problem { message } = or_problem(refresh(&mut access).await) {
                return Err(message);
            }
        }
        access
            .clone()
            .ok_or_else(|| "Activate this computer first.".into())
    }
}

fn or_problem(result: Result<Status, Failure>) -> Status {
    result.unwrap_or_else(|failure| match failure {
        Failure::NotActivated => Status::NeedsKey { message: None },
        Failure::Other(message) => Status::Problem { message },
    })
}

/// Picks up the saved session when the window opens.
#[tauri::command]
pub async fn status(session: State<'_, Session>) -> Result<Status, ()> {
    let mut access = session.0.lock().await;
    Ok(or_problem(refresh(&mut access).await))
}

#[tauri::command]
pub async fn activate(key: String, session: State<'_, Session>) -> Result<Status, ()> {
    let mut access = session.0.lock().await;
    let result = async {
        let id = machine_uid::get()
            .map_err(|e| Failure::Other(format!("Couldn't identify this computer: {e}")))?;
        let computer = json!({
            "licenceKey": key,
            "fingerprint": fingerprint(&id),
            "platform": std::env::consts::OS,
            "appVersion": env!("CARGO_PKG_VERSION"),
        });
        save(post("activate", computer).await?, &mut access)
    };
    // Stay on the key screen, so a typo can be fixed.
    Ok(match or_problem(result.await) {
        Status::Problem { message } => Status::NeedsKey {
            message: Some(message),
        },
        status => status,
    })
}

/// Frees this computer's place on the licence.
#[tauri::command]
pub async fn deactivate(session: State<'_, Session>) -> Result<Status, ()> {
    let mut access = session.0.lock().await;
    let result = async {
        if let Some(token) = saved()? {
            match post("deactivate", json!({ "refreshToken": token })).await {
                Ok(_) | Err(Failure::NotActivated) => {}
                Err(failure) => return Err(failure),
            }
        }
        *access = None;
        forget()
    };
    Ok(or_problem(result.await))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_good_reply_is_passed_on() {
        assert_eq!(read(200, r#"{"used":1}"#), Ok(json!({ "used": 1 })));
    }

    #[test]
    fn a_dead_token_means_the_key_is_needed_again() {
        assert_eq!(read(401, r#"{"error":"x"}"#), Err(Failure::NotActivated));
    }

    #[test]
    fn a_refusal_shows_the_reason_from_the_server() {
        let reply = read(403, r#"{"error":"already on 2 computers"}"#);
        assert_eq!(reply, Err(Failure::Other("already on 2 computers".into())));
    }

    #[test]
    fn a_reply_that_is_not_ours_shows_a_plain_message() {
        for (status, body) in [
            (502, "<html>Bad gateway</html>"),
            (200, "<html>Wi-Fi login</html>"),
        ] {
            assert_eq!(read(status, body), Err(Failure::Other(OFFLINE.into())));
        }
    }

    #[test]
    fn the_fingerprint_is_steady_and_hides_the_machine_id() {
        let print = fingerprint("ABC-123");
        assert_eq!(print, fingerprint("ABC-123\n"));
        assert_ne!(print, fingerprint("ABC-124"));
        assert!(print.len() == 64 && print.bytes().all(|b| b.is_ascii_hexdigit()));
    }
}
