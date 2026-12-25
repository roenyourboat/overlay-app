//! The part of the screen that a question is about, when the user has chosen one.

use image::{RgbaImage, imageops::crop_imm};
use serde::Deserialize;
use tauri::Monitor;

/// A part of a monitor, in fractions of its width and height from its top left corner. Unlike
/// pixels, they stay right whatever the monitor's density. Matches src/regions.ts.
#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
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
