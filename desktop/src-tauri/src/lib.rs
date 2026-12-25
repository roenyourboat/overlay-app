mod answer;
mod panel;
mod region;
mod session;
mod update;

use tauri::{
    AppHandle, Emitter, Manager, RunEvent, WindowEvent,
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};

fn show_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// What the region of the monitor that questions are about is saved under.
fn main_monitor(app: &AppHandle) -> String {
    let monitor = app.primary_monitor().ok().flatten();
    monitor.map(|monitor| region::key(&monitor)).unwrap_or_default()
}

fn add_tray(app: &AppHandle) -> tauri::Result<()> {
    let ask = MenuItem::with_id(app, "ask", "Ask about my screen", true, None::<&str>)?;
    let choose = MenuItem::with_id(app, "choose", "Choose an area\u{2026}", true, None::<&str>)?;
    let hide = MenuItem::with_id(app, "hide", "Hide answer", true, None::<&str>)?;
    let open = MenuItem::with_id(app, "open", "Open", true, None::<&str>)?;
    let updates = MenuItem::with_id(app, "updates", "Check for updates\u{2026}", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let mut tray = TrayIconBuilder::new()
        .tooltip("Overlay")
        .menu(&Menu::with_items(app, &[&ask, &choose, &hide, &open, &updates, &quit])?)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            // The overlay's panel takes it from here: see Panel.tsx.
            "ask" => drop(app.emit_to("overlay", "ask", main_monitor(app))),
            "choose" => region::choose(app),
            "hide" => {
                if let Some(window) = app.get_webview_window("overlay") {
                    panel::hide(&window);
                }
            }
            "open" => show_window(app),
            "updates" => update::ask(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(session::Session::default())
        .setup(|app| Ok(add_tray(app.handle())?))
        // Closing the window leaves the app in the tray; Quit is in the tray's menu.
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![
            session::status,
            session::activate,
            session::deactivate,
            answer::ask_image,
            panel::fit_panel,
            panel::hide_panel,
            panel::pointer_over_panel,
            update::check_update,
            update::install_update,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_app, _event| {
            // Clicking the Dock icon brings a closed window back.
            #[cfg(target_os = "macos")]
            if let RunEvent::Reopen { .. } = _event {
                show_window(_app);
            }
        });
}
