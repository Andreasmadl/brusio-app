// Brusio per Windows: un guscio leggero attorno al sito (stessa interfaccia, passkey valide),
// con icona nel tray, avvio con Windows facoltativo, una sola istanza e aggiornamenti automatici
// (all'avvio e ogni 4 ore; se sei in un canale l'installazione aspetta che tu esca).
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, WindowEvent};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};
use tauri_plugin_updater::UpdaterExt;

const UPDATE_EVERY: Duration = Duration::from_secs(4 * 3600);
const MINIMIZED_ARG: &str = "--minimized";

#[derive(Default)]
struct AppState {
    in_call: AtomicBool,
    updating: AtomicBool,
    update_status: Mutex<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopInfo {
    version: String,
    autostart: bool,
    update_status: String,
}

type AnyError = Box<dyn std::error::Error + Send + Sync>;

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

fn set_status(app: &AppHandle, s: impl Into<String>) {
    let s = s.into();
    log::info!("aggiornamenti: {s}");
    if let Ok(mut g) = app.state::<AppState>().update_status.lock() {
        *g = s.clone();
    }
    let _ = app.emit("brusio-update-status", s);
}

/// Un giro di aggiornamento: controlla, scarica subito, installa quando non sei in un canale.
async fn update_once(app: &AppHandle) -> Result<String, AnyError> {
    let state = app.state::<AppState>();
    if state.updating.swap(true, Ordering::SeqCst) {
        return Ok("già in corso".into());
    }
    let res = update_inner(app).await;
    state.updating.store(false, Ordering::SeqCst);
    if let Err(e) = &res {
        set_status(app, format!("Errore: {e}"));
    }
    res
}

async fn update_inner(app: &AppHandle) -> Result<String, AnyError> {
    set_status(app, "Controllo aggiornamenti…");
    let Some(update) = app.updater()?.check().await? else {
        set_status(app, "Aggiornata");
        return Ok("aggiornata".into());
    };
    let version = update.version.clone();
    set_status(app, format!("Scarico la versione {version}…"));
    let bytes = update.download(|_, _| {}, || {}).await?;

    let state = app.state::<AppState>();
    if state.in_call.load(Ordering::SeqCst) {
        set_status(app, format!("La versione {version} si installa quando esci dal canale"));
        while state.in_call.load(Ordering::SeqCst) {
            tokio::time::sleep(Duration::from_secs(3)).await;
        }
    }
    set_status(app, format!("Installo la versione {version}…"));
    // Windows: parte l'installer (modalità "passive", senza domande), che chiude e riapre Brusio
    update.install(bytes)?;
    app.restart();
}

#[tauri::command]
fn desktop_info(app: AppHandle, state: tauri::State<'_, AppState>) -> DesktopInfo {
    DesktopInfo {
        version: app.package_info().version.to_string(),
        autostart: app.autolaunch().is_enabled().unwrap_or(false),
        update_status: state.update_status.lock().map(|g| g.clone()).unwrap_or_default(),
    }
}

#[tauri::command]
fn set_autostart(app: AppHandle, enabled: bool) -> Result<bool, String> {
    let al = app.autolaunch();
    let r = if enabled { al.enable() } else { al.disable() };
    r.map_err(|e| e.to_string())?;
    al.is_enabled().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_in_call(state: tauri::State<'_, AppState>, in_call: bool) {
    state.in_call.store(in_call, Ordering::SeqCst);
}

#[tauri::command]
async fn check_updates(app: AppHandle) -> Result<String, String> {
    update_once(&app).await.map_err(|e| e.to_string())
}

#[tauri::command]
fn show_window(app: AppHandle) {
    show_main(&app);
}

pub fn run() {
    tauri::Builder::default()
        // deve essere il primo plugin: una seconda apertura porta in primo piano quella già aperta
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main(app)))
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, Some(vec![MINIMIZED_ARG])))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(AppState::default())
        .invoke_handler(tauri::generate_handler![desktop_info, set_autostart, set_in_call, check_updates, show_window])
        .setup(|app| {
            // icona nel tray
            let open = MenuItem::with_id(app, "open", "Apri Brusio", true, None::<&str>)?;
            let mute = MenuItem::with_id(app, "mute", "Muta / riattiva il microfono", true, None::<&str>)?;
            let sep = PredefinedMenuItem::separator(app)?;
            let quit = MenuItem::with_id(app, "quit", "Esci da Brusio", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &mute, &sep, &quit])?;
            let mut tray = TrayIconBuilder::with_id("main")
                .tooltip("Brusio")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, ev| match ev.id().as_ref() {
                    "open" => show_main(app),
                    "mute" => {
                        let _ = app.emit("brusio-toggle-mute", ());
                    }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, ev| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = ev {
                        show_main(tray.app_handle());
                    }
                });
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            tray.build(app)?;

            // avviata con Windows → resta nel tray; altrimenti mostra la finestra
            if !std::env::args().any(|a| a == MINIMIZED_ARG) {
                show_main(app.handle());
            }

            // aggiornamenti: subito all'avvio, poi ogni 4 ore
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_secs(5)).await;
                loop {
                    let _ = update_once(&handle).await;
                    tokio::time::sleep(UPDATE_EVERY).await;
                }
            });
            Ok(())
        })
        // la X chiude nel tray (come le app di chat); per uscire: menu del tray → Esci
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    let _ = window.hide();
                    api.prevent_close();
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("errore all'avvio di Brusio");
}
