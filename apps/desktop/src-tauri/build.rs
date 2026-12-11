fn main() {
    // i comandi dell'app diventano permessi (allow-<comando>) da concedere al sito nelle capability
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "desktop_info",
            "set_autostart",
            "set_in_call",
            "check_updates",
            "show_window",
        ]),
    ))
    .expect("errore nella build di Tauri");
}
