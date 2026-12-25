//! Hangs the answer panel from the menu bar and fits its window to it.

use tauri::{LogicalPosition, LogicalSize, Manager, PhysicalPosition, PhysicalRect, WebviewWindow};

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

fn is_over(panel: &PhysicalRect<i32, u32>, pointer: PhysicalPosition<f64>) -> bool {
    let x = pointer.x - f64::from(panel.position.x);
    let y = pointer.y - f64::from(panel.position.y);
    (0.0..f64::from(panel.size.width)).contains(&x)
        && (0.0..f64::from(panel.size.height)).contains(&y)
}

/// Whether the pointer is over the panel. The page can't tell by itself: a Mac only reports the
/// pointer to a page while its window has the focus, which goes when another app is clicked.
#[tauri::command]
pub fn pointer_over_panel(window: WebviewWindow) -> Result<bool, String> {
    let look = || {
        let mut pointer = window.cursor_position()?;
        // A Mac counts the pointer in the main screen's pixels, and a window in its own screen's.
        if cfg!(target_os = "macos")
            && let Some(main) = window.primary_monitor()?
        {
            let ratio = window.scale_factor()? / main.scale_factor();
            pointer = PhysicalPosition::new(pointer.x * ratio, pointer.y * ratio);
        }
        let panel = PhysicalRect {
            position: window.outer_position()?,
            size: window.outer_size()?,
        };
        Ok(is_over(&panel, pointer))
    };
    look().map_err(|e: tauri::Error| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::PhysicalSize;

    #[test]
    fn it_hangs_under_the_menu_bar_at_the_right_edge() {
        // A 1470 x 956 screen at double density, with a 33 point menu bar.
        let area = PhysicalRect {
            position: PhysicalPosition::new(0, 66),
            size: PhysicalSize::new(2940, 1846),
        };
        assert_eq!(top_right(&area, 2.0), LogicalPosition::new(1042.0, 33.0));
    }

    #[test]
    fn the_pointer_is_over_the_panel_only_inside_its_edges() {
        let panel = PhysicalRect {
            position: PhysicalPosition::new(2084, 66),
            size: PhysicalSize::new(856, 400),
        };
        for (x, y, over) in [
            (2084.0, 66.0, true),
            (2939.5, 465.5, true),
            (2083.5, 200.0, false),
            (2940.0, 200.0, false),
            (2500.0, 65.5, false),
            (2500.0, 466.0, false),
        ] {
            assert_eq!(
                is_over(&panel, PhysicalPosition::new(x, y)),
                over,
                "{x}, {y}"
            );
        }
    }
}
