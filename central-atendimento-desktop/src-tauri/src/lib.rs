use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Manager, WindowEvent};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_updater::UpdaterExt;
use std::sync::Mutex;

fn show_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

#[cfg(windows)]
use std::os::windows::process::CommandExt;

const APP_ID: &str = "br.com.atualrnc.central-atendimento-operador";

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

#[cfg(windows)]
fn no_console_command(program: &str) -> std::process::Command {
    let mut command = std::process::Command::new(program);
    command.creation_flags(CREATE_NO_WINDOW);
    command
}

#[cfg(windows)]
fn register_windows_notification_identity() -> bool {
    let key = format!(r"HKCU\Software\Classes\AppUserModelId\{}", APP_ID);
    let settings_key = format!(r"HKCU\Software\Microsoft\Windows\CurrentVersion\Notifications\Settings\{}", APP_ID);
    let icon_uri = std::env::current_exe()
        .map(|path| path.display().to_string())
        .unwrap_or_default();

    let values = [
        ("DisplayName", "Central de Atendimento Operador"),
        ("IconUri", icon_uri.as_str()),
        ("IconBackgroundColor", "0"),
    ];

    for (name, value) in values {
        let status = no_console_command("reg.exe")
            .args(["add", &key, "/v", name, "/t", "REG_SZ", "/d", value, "/f"])
            .status();

        match status {
            Ok(status) if status.success() => {}
            Ok(status) => eprintln!("Falha ao registrar {name} da notificacao: {status}"),
            Err(error) => eprintln!("Falha ao registrar {name} da notificacao: {error}"),
        }
    }

    // O Windows mantém a entrada exibida em Configurações por usuário.
    // Criamos somente na primeira execução para não sobrescrever a escolha do usuário.
    let settings_exists = no_console_command("reg.exe")
        .args(["query", &settings_key])
        .status()
        .map(|status| status.success())
        .unwrap_or(false);

    if !settings_exists {
        let _ = no_console_command("reg.exe")
            .args(["add", &settings_key, "/v", "Enabled", "/t", "REG_DWORD", "/d", "1", "/f"])
            .status();
    }

    !settings_exists
}

#[tauri::command]
fn trigger_message_alert(
    app: tauri::AppHandle,
    sender: String,
    preview: String,
    instance: Option<String>,
    timestamp: Option<String>,
) {
    let sender = sender.trim().to_string();
    let preview = preview.trim().to_string();
    let instance = instance.unwrap_or_default().trim().to_string();
    let timestamp = timestamp.unwrap_or_default().trim().to_string();
    let message = if preview.is_empty() {
        "Nova mensagem recebida pelo WhatsApp.".to_string()
    } else {
        preview.chars().take(240).collect::<String>()
    };
    let mut body_parts = vec![message];
    if !instance.is_empty() || !timestamp.is_empty() {
        let mut context = Vec::new();
        if !instance.is_empty() {
            context.push(format!("Canal: {instance}"));
        }
        if !timestamp.is_empty() {
            context.push(format!("Horário: {timestamp}"));
        }
        body_parts.push(context.join(" · "));
    }
    let body = body_parts.join("\n");
    const APP_TITLE: &str = concat!("Central de Atendimento v", env!("CARGO_PKG_VERSION"));
    const ALERT_TITLE: &str = concat!("NOVA MENSAGEM · Central de Atendimento v", env!("CARGO_PKG_VERSION"));

    // Mantém o ícone da barra de tarefas piscando até o operador abrir/focar a janela.
    if let Some(window) = app.get_webview_window("main") {
        let is_focused = window.is_focused().unwrap_or(false);
        let is_minimized = window.is_minimized().unwrap_or(false);
        if !is_focused || is_minimized {
            let _ = window.set_title(ALERT_TITLE);
            let _ = window.request_user_attention(Some(tauri::UserAttentionType::Critical));
        } else {
            let _ = window.set_title(APP_TITLE);
        }
    }

    // Notificação nativa Windows (toast no canto da tela)
    let result = app.notification()
        .builder()
        .title(&format!("Nova mensagem · {}", if sender.is_empty() { "Cliente" } else { &sender }))
        .body(&body)
        .show();
    if let Err(error) = result {
        eprintln!("Falha ao exibir notificacao do Windows (AUMID={APP_ID}): {error}");
    }
}

#[tauri::command]
fn request_native_notification_permission(app: tauri::AppHandle) -> Result<String, String> {
    let permission = app
        .notification()
        .request_permission()
        .map_err(|error| format!("Falha ao solicitar permissão de notificação: {error}"))?;
    Ok(format!("{permission:?}"))
}

#[tauri::command]
fn exit_app(app: tauri::AppHandle) {
    app.exit(0);
}

struct PendingUpdate(Mutex<Option<tauri_plugin_updater::Update>>);

#[tauri::command]
async fn fetch_update(
    app: tauri::AppHandle,
    pending_update: tauri::State<'_, PendingUpdate>,
) -> Result<Option<String>, String> {
    let updater = app.updater().map_err(|error| error.to_string())?;
    let update = updater.check().await.map_err(|error| error.to_string())?;
    let version = update.as_ref().map(|item| item.version.clone());
    *pending_update.0.lock().map_err(|error| error.to_string())? = update;
    Ok(version)
}

#[tauri::command]
async fn install_update(
    app: tauri::AppHandle,
    pending_update: tauri::State<'_, PendingUpdate>,
) -> Result<(), String> {
    let cached_update = pending_update
        .0
        .lock()
        .map_err(|error| error.to_string())?
        .take();
    let update = match cached_update {
        Some(update) => update,
        None => {
            let updater = app.updater().map_err(|error| error.to_string())?;
            updater
                .check()
                .await
                .map_err(|error| error.to_string())?
                .ok_or_else(|| "Nenhuma atualização disponível.".to_string())?
        }
    };
    update
        .download_and_install(|_, _| {}, || {})
        .await
        .map_err(|error| error.to_string())?;
    // O instalador NSIS precisa que o processo atual seja encerrado para
    // substituir o executável. O plugin já deixa o instalador preparado;
    // sair aqui permite que ele finalize a instalação sem o executável ficar
    // bloqueado e o próprio instalador relança a aplicação.
    app.exit(0);
    #[allow(unreachable_code)]
    Ok(())
}


#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main_window(app);
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let show_item = MenuItem::with_id(app, "show", "Abrir Central", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "Sair", true, None::<&str>)?;
            let separator = PredefinedMenuItem::separator(app)?;
            let menu = Menu::with_items(app, &[&show_item, &separator, &quit_item])?;
            let tray_icon = app.default_window_icon().cloned();
            let mut tray_builder = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("Central de Atendimento")
                .show_menu_on_left_click(false);
            if let Some(icon) = tray_icon {
                tray_builder = tray_builder.icon(icon);
            }
            tray_builder
                .on_tray_icon_event(|tray, event| match event {
                    TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    }
                    | TrayIconEvent::DoubleClick {
                        button: MouseButton::Left,
                        ..
                    } => show_main_window(tray.app_handle()),
                    _ => {}
                })
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "show" => show_main_window(app),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .build(app)?;

            if let Some(window) = app.get_webview_window("main") {
                let window_for_events = window.clone();
                let _ = window.on_window_event(move |event| match event {
                    WindowEvent::CloseRequested { api, .. } => {
                        api.prevent_close();
                        // Fechar a janela apenas a esconde; o Tauri continua
                        // ativo na bandeja para receber novas mensagens.
                        let _ = window_for_events.hide();
                    }
                    WindowEvent::Focused(true) => {
                        let _ = window_for_events.request_user_attention(None);
                        let _ = window_for_events.set_title(concat!(
                            "Central de Atendimento v",
                            env!("CARGO_PKG_VERSION")
                        ));
                    }
                    _ => {}
                });
            }

            #[cfg(windows)]
            if register_windows_notification_identity() {
                let result = app.notification()
                    .builder()
                    .title("Central de Atendimento")
                    .body("Notificações do Windows ativadas para este usuário.")
                    .show();
                if let Err(error) = result {
                    eprintln!("Falha ao enviar notificacao inicial: {error}");
                }
            }
            app.manage(PendingUpdate(Mutex::new(None)));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            trigger_message_alert,
            request_native_notification_permission,
            exit_app,
            fetch_update,
            install_update
        ])
        .run(tauri::generate_context!())
        .expect("erro ao iniciar a Central de Atendimento");
}
