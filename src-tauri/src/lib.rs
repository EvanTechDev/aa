use std::{
    fs,
    io,
    net::{SocketAddr, TcpListener, TcpStream},
    sync::Mutex,
    thread,
    time::Duration,
};

use tauri::{webview::WebviewWindowBuilder, Manager, RunEvent, WebviewUrl};
use tauri_plugin_shell::{process::CommandChild, ShellExt};

const HOST: &str = "127.0.0.1";

struct ServerProcess(Mutex<Option<CommandChild>>);

impl ServerProcess {
    fn kill(&self) {
        if let Ok(mut process) = self.0.lock() {
            if let Some(child) = process.take() {
                let _ = child.kill();
            }
        }
    }
}

fn available_port() -> io::Result<u16> {
    let listener = TcpListener::bind((HOST, 0))?;
    Ok(listener.local_addr()?.port())
}

fn wait_for_server(port: u16) -> bool {
    let address = SocketAddr::from(([127, 0, 0, 1], port));
    for _ in 0..200 {
        if TcpStream::connect_timeout(&address, Duration::from_millis(100)).is_ok() {
            return true;
        }
        thread::sleep(Duration::from_millis(50));
    }
    false
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let data_dir = app.path().app_local_data_dir()?.join("library");
            fs::create_dir_all(&data_dir)?;

            let resource_dir = app.path().resource_dir()?;
            let dist_dir = resource_dir.join("dist");
            let decoder_path = resource_dir.join("tools").join("kgm-decoder.exe");
            let port = available_port()?;

            let command = app
                .shell()
                .sidecar("radio-server")?
                .set_process_group(true)
                .kill_on_drop(true)
                .env("HOST", HOST)
                .env("PORT", port.to_string())
                .env("RADIO_DATA_DIR", &data_dir)
                .env("RADIO_SESSION_LIBRARY", "1")
                .env("RADIO_DIST_DIR", &dist_dir)
                .env("KGM_DECODER_PATH", &decoder_path);
            let (mut events, child) = command.spawn()?;

            tauri::async_runtime::spawn(async move {
                while events.recv().await.is_some() {}
            });
            app.manage(ServerProcess(Mutex::new(Some(child))));

            if !wait_for_server(port) {
                app.state::<ServerProcess>().kill();
                return Err(io::Error::new(
                    io::ErrorKind::TimedOut,
                    "本地播放服务启动超时，请检查安全软件是否拦截了应用",
                )
                .into());
            }

            let url = format!("http://{HOST}:{port}")
                .parse()
                .expect("localhost URL must be valid");
            WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
                .title("播放器")
                .inner_size(1120.0, 760.0)
                .min_inner_size(360.0, 600.0)
                .build()?;
            Ok(())
        })
        .on_event(|app, event| {
            if matches!(event, RunEvent::Exit) {
                if let Some(process) = app.try_state::<ServerProcess>() {
                    process.kill();
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("播放器启动失败");
}
