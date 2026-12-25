//! The part of the screen that a question is about, when the user has chosen one.

use image::{RgbaImage, imageops::crop_imm};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, Monitor, PhysicalRect};

use crate::panel;

/// A part of a monitor, in fractions of its width and height from its top left corner. Unlike
/// pixels, they stay right whatever the monitor's density. Matches src/regions.ts.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Region {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// What a monitor's region is saved under.
pub fn key(monitor: &Monitor) -> String {
    let size = monitor.size();
    let name = monitor.name().map_or("", |name| name.as_str());
    format!("{name} {}x{}", size.width, size.height)
}

/// What src/RegionPicker.tsx has to know about the monitor that its window covers.
#[derive(Clone, Serialize)]
struct Screen {
    monitor: String,
    place: Region,
}

/// Where an area of a monitor is on it.
fn place(area: &PhysicalRect<i32, u32>, monitor: &PhysicalRect<i32, u32>) -> Region {
    let (width, height) = (
        f64::from(monitor.size.width),
        f64::from(monitor.size.height),
    );
    Region {
        x: f64::from(area.position.x - monitor.position.x) / width,
        y: f64::from(area.position.y - monitor.position.y) / height,
        width: f64::from(area.size.width) / width,
        height: f64::from(area.size.height) / height,
    }
}

/// Covers the main monitor, below its menu bar, with the window for drawing a box.
pub fn choose(app: &AppHandle) {
    let Some(window) = app.get_webview_window("region") else {
        return;
    };
    let Ok(Some(monitor)) = app.primary_monitor() else {
        return;
    };
    if let Some(answer) = app.get_webview_window("overlay") {
        panel::hide(&answer);
    }
    let area = monitor.work_area();
    let whole = PhysicalRect {
        position: *monitor.position(),
        size: *monitor.size(),
    };
    let scale = monitor.scale_factor();
    let _ = window.set_size(area.size.to_logical::<f64>(scale));
    let _ = window.set_position(area.position.to_logical::<f64>(scale));
    let screen = Screen {
        monitor: key(&monitor),
        place: place(area, &whole),
    };
    let _ = app.emit_to("region", "choose", screen);
    let _ = window.show();
    let _ = window.set_focus();
}

/// Leaves only the region of the picture. One that isn't on the picture is ignored.
pub fn crop(picture: RgbaImage, region: Region) -> RgbaImage {
    let pixel = |at: f64, side: u32| (at.clamp(0.0, 1.0) * f64::from(side)).round() as u32;
    let (width, height) = picture.dimensions();
    let (left, right) = (
        pixel(region.x, width),
        pixel(region.x + region.width, width),
    );
    let (top, bottom) = (
        pixel(region.y, height),
        pixel(region.y + region.height, height),
    );
    if right <= left || bottom <= top {
        return picture;
    }
    crop_imm(&picture, left, top, right - left, bottom - top).to_image()
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgba;
    use tauri::{PhysicalPosition, PhysicalSize};

    /// Each pixel holds its own place, so a cut shows where it was made.
    fn picture() -> RgbaImage {
        RgbaImage::from_fn(200, 100, |x, y| Rgba([x as u8, y as u8, 0, 255]))
    }

    fn cut(x: f64, y: f64, width: f64, height: f64) -> ((u32, u32), [u8; 2]) {
        let region = Region {
            x,
            y,
            width,
            height,
        };
        let cut = crop(picture(), region);
        let first = cut.get_pixel(0, 0);
        (cut.dimensions(), [first[0], first[1]])
    }

    #[test]
    fn the_window_knows_where_it_is_on_the_monitor() {
        let rect = |x, y, width, height| PhysicalRect {
            position: PhysicalPosition::new(x, y),
            size: PhysicalSize::new(width, height),
        };
        // Below a menu bar, on the main monitor and on one to the left of it.
        for left in [0, -2000] {
            let found = place(&rect(left, 50, 2000, 900), &rect(left, 0, 2000, 1000));
            let expected = Region {
                x: 0.0,
                y: 0.05,
                width: 1.0,
                height: 0.9,
            };
            assert_eq!(found, expected);
        }
    }

    #[test]
    fn only_the_region_is_left() {
        assert_eq!(cut(0.25, 0.5, 0.5, 0.25), ((100, 25), [50, 50]));
    }

    #[test]
    fn a_region_that_hangs_over_the_edge_stops_there() {
        assert_eq!(cut(0.9, 0.8, 0.5, 0.5), ((20, 20), [180, 80]));
        assert_eq!(cut(-0.1, -0.1, 0.2, 0.2), ((20, 10), [0, 0]));
    }

    #[test]
    fn a_region_with_nothing_in_it_leaves_the_whole_picture() {
        for (x, y, width, height) in [
            (0.5, 0.5, 0.0, 0.5),
            (0.5, 0.5, 0.5, -0.1),
            (1.0, 0.0, 0.5, 0.5),
            (0.0, 7.0, 0.5, 0.5),
        ] {
            assert_eq!(cut(x, y, width, height), ((200, 100), [0, 0]));
        }
    }
}
