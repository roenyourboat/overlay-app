//! Hangs the answer panel from the menu bar and fits its window to it.

use tauri::{LogicalPosition, LogicalSize, Manager, PhysicalRect, WebviewWindow};

/// The window around the rolled-up panel, with room for its glow. Matches Panel.css.
const WIDTH: f64 = 428.0;
const ROLLED_UP: f64 = 80.0;

fn top_right(area: &PhysicalRect<i32, u32>, scale: f64) -> LogicalPosition<f64> {
    let right = f64::from(area.position.x) + f64::from(area.size.width);
    LogicalPosition::new(right / scale - WIDTH, f64::from(area.position.y) / scale)
}

/// Rolls the window up and puts it under the menu bar, at the right of the main screen.
pub fn hang(window: &WebviewWindow) {
    let _ = window.set_size(LogicalSize::new(WIDTH, ROLLED_UP));
    if let Ok(Some(monitor)) = window.primary_monitor() {
        let _ = window.set_position(top_right(monitor.work_area(), monitor.scale_factor()));
    }
}

/// Hides the panel. When a window that was clicked hides, a Mac brings the app's next one to the
/// front, so the main window can't be next until this one is gone.
pub fn hide(window: &WebviewWindow) {
    let main = window
        .get_webview_window("main")
        .filter(|_| cfg!(target_os = "macos"));
    if let Some(main) = &main {
        let _ = main.set_focusable(false);
    }
    let _ = window.hide();
    if let Some(main) = &main {
        let _ = main.set_focusable(true);
    }
}

#[tauri::command]
pub fn hide_panel(window: WebviewWindow) {
    hide(&window);
}

/// Makes the window tall enough for the answer. A Mac window grows upwards, so this puts its
/// top edge back.
#[tauri::command]
pub fn fit_panel(window: WebviewWindow, height: f64) -> Result<(), String> {
    let fit = || {
        let top_left = window.outer_position()?;
        window.set_size(LogicalSize::new(WIDTH, height))?;
        window.set_position(top_left)
    };
    fit().map_err(|e: tauri::Error| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::{PhysicalPosition, PhysicalSize};

    #[test]
    fn it_hangs_under_the_menu_bar_at_the_right_edge() {
        // A 1470 x 956 screen at double density, with a 33 point menu bar.
        let area = PhysicalRect {
            position: PhysicalPosition::new(0, 66),
            size: PhysicalSize::new(2940, 1846),
        };
        assert_eq!(top_right(&area, 2.0), LogicalPosition::new(1042.0, 33.0));
    }
}
