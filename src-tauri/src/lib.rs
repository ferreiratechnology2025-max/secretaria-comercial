use std::{
    fs,
    net::{TcpStream, ToSocketAddrs},
    path::PathBuf,
    sync::Mutex,
    thread,
    time::Duration,
};

use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    webview::WebviewWindowBuilder,
    AppHandle, Manager, RunEvent, Runtime, WebviewUrl, WindowEvent,
};
use tauri_plugin_autostart::ManagerExt as AutoStartManagerExt;
use tauri_plugin_shell::{
    process::{CommandChild, CommandEvent},
    ShellExt,
};
use url::Url;

const PANEL_HOST: &str = "127.0.0.1";
const PANEL_PORT: u16 = 28787;

struct BackendProcess(Mutex<Option<CommandChild>>);

fn panel_is_ready() -> bool {
    (PANEL_HOST, PANEL_PORT)
        .to_socket_addrs()
        .ok()
        .and_then(|mut addresses| addresses.next())
        .and_then(|address| TcpStream::connect_timeout(&address, Duration::from_millis(250)).ok())
        .is_some()
}

fn wait_for_panel() -> Result<(), String> {
    for _ in 0..120 {
        if panel_is_ready() {
            return Ok(());
        }
        thread::sleep(Duration::from_millis(250));
    }
    Err(format!("o painel não respondeu em http://{PANEL_HOST}:{PANEL_PORT}"))
}

fn start_backend<R: Runtime>(app: &tauri::App<R>) -> Result<CommandChild, Box<dyn std::error::Error>> {
    let data_dir: PathBuf = app.path().app_data_dir()?;
    fs::create_dir_all(&data_dir)?;
    let resource_dir = app.path().resource_dir()?;
    let worker_path = resource_dir.join("tools").join("faster_whisper_worker.py");
    let command = app
        .shell()
        .sidecar("secretaria-backend")?
        .env("SECRETARIA_DATA_DIR", data_dir.to_string_lossy().to_string())
        .env("SECRETARIA_PANEL_HOST", PANEL_HOST)
        .env("SECRETARIA_PANEL_PORT", PANEL_PORT.to_string())
        .env("SECRETARIA_ENABLE_WHATSAPP", "false")
        .env("SECRETARIA_ENABLE_TELEGRAM", "false")
        .env("SECRETARIA_WHISPER_WORKER", worker_path.to_string_lossy().to_string());
    let (mut events, child) = command.spawn()?;
    tauri::async_runtime::spawn(async move {
        while let Some(event) = events.recv().await {
            match event {
                CommandEvent::Stdout(line) => println!("backend: {}", String::from_utf8_lossy(&line)),
                CommandEvent::Stderr(line) => eprintln!("backend: {}", String::from_utf8_lossy(&line)),
                CommandEvent::Error(error) => eprintln!("backend: {error}"),
                CommandEvent::Terminated(payload) => println!("backend encerrado: {:?}", payload),
                _ => {}
            }
        }
    });
    match wait_for_panel() {
        Ok(()) => Ok(child),
        Err(message) => {
            let _ = child.kill();
            Err(message.into())
        }
    }
}

fn show_main_window<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn build_tray<R: Runtime>(app: &tauri::App<R>) -> Result<(), Box<dyn std::error::Error>> {
    let show = MenuItem::with_id(app, "show", "Abrir painel", true, None::<&str>)?;
    let autostart_enabled = app.autolaunch().is_enabled().unwrap_or(false);
    let autostart_label = if autostart_enabled {
        "Desativar inicialização automática"
    } else {
        "Ativar inicialização automática"
    };
    let autostart = MenuItem::with_id(app, "autostart", autostart_label, true, None::<&str>)?;
    let status = MenuItem::with_id(app, "status", "Secretária em funcionamento", false, None::<&str>)?;
    let exit = MenuItem::with_id(app, "exit", "Sair da Secretária", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &status, &autostart, &exit])?;
    TrayIconBuilder::new()
        .menu(&menu)
        .tooltip("Secretária Comercial — Ferreira Technology")
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => show_main_window(app),
            "autostart" => {
                let _ = if app.autolaunch().is_enabled().unwrap_or(false) {
                    app.autolaunch().disable()
                } else {
                    app.autolaunch().enable()
                };
            }
            "exit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

pub fn run() {
    tauri::Builder::default()
        .manage(BackendProcess(Mutex::new(None)))
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .setup(|app| {
            let child = start_backend(app)?;
            app.state::<BackendProcess>().0.lock().unwrap().replace(child);

            let url = Url::parse(&format!("http://{PANEL_HOST}:{PANEL_PORT}/"))?;
            let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
                .title("Secretária Comercial — Ferreira Technology")
                .inner_size(1280.0, 820.0)
                .min_inner_size(980.0, 680.0)
                .resizable(true)
                .build()?;
            let close_window = window.clone();
            window.on_window_event(move |event| {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = close_window.hide();
                }
            });
            build_tray(app)?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("falha ao inicializar a Secretária Comercial")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                if let Some(child) = app.state::<BackendProcess>().0.lock().unwrap().take() {
                    let _ = child.kill();
                }
            }
        });
}

