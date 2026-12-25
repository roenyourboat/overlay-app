use serde::Serialize;
use tauri::{AppHandle, Emitter};
use tauri_plugin_updater::{Error, Update, UpdaterExt};

/// Matches Found in src/Updates.tsx.
#[derive(Serialize)]
pub struct Found {
    current: String,
    newer: Option<String>,
}

/// Opens the main window, which asks for the check and shows what it finds.
pub fn ask(app: &AppHandle) {
    crate::show_window(app);
    let _ = app.emit_to("main", "check-updates", ());
}

async fn newer(app: &AppHandle) -> Result<Option<Update>, Error> {
    app.updater()?.check().await
}

#[tauri::command]
pub async fn check_update(app: AppHandle) -> Result<Found, String> {
    let update = newer(&app).await.map_err(|e| {
        eprintln!("update check: {e}");
        "Couldn't check for updates. Check your internet connection and try again."
    })?;
    Ok(Found {
        current: app.package_info().version.to_string(),
        newer: update.map(|update| update.version),
    })
}

/// The updater refuses a download that isn't signed with the key in tauri.conf.json.
async fn install(app: &AppHandle) -> Result<(), Error> {
    match newer(app).await? {
        Some(update) => update.download_and_install(|_, _| {}, || {}).await,
        None => Ok(()),
    }
}

#[tauri::command]
pub async fn install_update(app: AppHandle) -> Result<(), String> {
    install(&app).await.map_err(|e| {
        eprintln!("update: {e}");
        "Couldn't install the update. Check your internet connection and try again."
    })?;
    app.restart()
}

#[cfg(test)]
mod tests {
    use base64::{Engine, engine::general_purpose::STANDARD};

    /// With a key that isn't right, the app would still start and still find updates, and then
    /// refuse every one of them.
    #[test]
    fn updates_are_checked_with_a_real_public_key() {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let file = STANDARD
            .decode(config["plugins"]["updater"]["pubkey"].as_str().unwrap())
            .unwrap();
        let file = String::from_utf8(file).unwrap();
        // A comment that says it is the public half, then the key: "Ed", its number and 32 bytes.
        let (comment, key) = file
            .trim()
            .split_once('\n')
            .expect("no public key in tauri.conf.json");
        assert!(comment.contains("minisign public key"), "{comment}");
        let key = STANDARD.decode(key).unwrap();
        assert_eq!((&key[..2], key.len()), (&b"Ed"[..], 42));
    }
}
