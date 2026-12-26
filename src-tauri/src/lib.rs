use std::{
    fs,
    io,
    net::{SocketAddr, TcpListener, TcpStream},
    path::Path,
    sync::Mutex,
    thread,
    time::Duration,
};

use tauri::{webview::WebviewWindowBuilder, Manager, RunEvent, WebviewUrl};
use tauri_plugin_shell::{process::CommandChild, ShellExt};

const HOST: &str = "127.0.0.1";
const SUPPORTED_EXTENSIONS: [&str; 8] = [
    "mp3", "wav", "ogg", "flac", "m4a", "aac", "opus", "mp4",
];

struct PendingFiles(Mutex<Vec<String>>);

impl PendingFiles {
    fn new(files: Vec<String>) -> Self {
        Self(Mutex::new(files))
    }

    fn take(&self) -> Vec<String> {
        let mut files = self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        std::mem::take(&mut *files)
    }

    #[cfg(desktop)]
    fn extend(&self, new_files: Vec<String>) {
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .extend(new_files);
    }
}

fn has_supported_extension(path: &str) -> bool {
    Path::new(path)
        .extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| {
            SUPPORTED_EXTENSIONS
                .iter()
                .any(|supported| extension.eq_ignore_ascii_case(supported))
        })
}

fn supported_file_args<I>(argv: I) -> Vec<String>
where
    I: IntoIterator<Item = String>,
{
    argv.into_iter()
        .skip(1)
        .filter(|argument| has_supported_extension(argument))
        .collect()
}

#[tauri::command]
fn take_pending_files(pending: tauri::State<'_, PendingFiles>) -> Vec<String> {
    pending.take()
}

#[cfg(desktop)]
fn handle_secondary_instance(app: &tauri::AppHandle, argv: Vec<String>) {
    use tauri::Emitter;

    let files = supported_file_args(argv);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();

        if !files.is_empty() {
            if let Err(error) = window.emit("open-files", files) {
                eprintln!("向主窗口发送文件路径失败: {error}");
            }
        }
    } else if !files.is_empty() {
        // A second launch can race with initial window creation; keep those paths
        // available to the same take_pending_files command instead of dropping them.
        if let Some(pending) = app.try_state::<PendingFiles>() {
            pending.extend(files);
        }
    }
}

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
    let pending_files = supported_file_args(
        std::env::args_os().map(|argument| argument.to_string_lossy().into_owned()),
    );

    let mut builder = tauri::Builder::default()
        .manage(PendingFiles::new(pending_files))
        .invoke_handler(tauri::generate_handler![take_pending_files]);

    #[cfg(desktop)]
    {
        // The single-instance plugin must be registered before all other plugins.
        builder = builder.plugin(tauri_plugin_single_instance::init(
            |app, argv, _cwd| handle_secondary_instance(app, argv),
        ));
    }

    let app = builder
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
        .build(tauri::generate_context!())
        .expect("播放器启动失败");

    app.run(|app_handle, event| {
        if matches!(event, RunEvent::Exit) {
            if let Some(process) = app_handle.try_state::<ServerProcess>() {
                process.kill();
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn strings(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| (*value).to_string()).collect()
    }

    #[test]
    fn filters_argv_and_preserves_multiple_file_order() {
        let argv = strings(&[
            r"C:\Program Files\播放器\player.exe",
            r"C:\Music\first song.MP3",
            r"D:\Video\clip.Mp4",
            r"D:\Music\encoded.kgm",
            "--unknown-option",
            r"D:\Music\archive.mp3.backup",
            "/tmp/second.opus",
        ]);

        assert_eq!(
            supported_file_args(argv),
            strings(&[
                r"C:\Music\first song.MP3",
                r"D:\Video\clip.Mp4",
                "/tmp/second.opus",
            ])
        );
    }

    #[test]
    fn accepts_every_associated_extension_case_insensitively() {
        let argv = std::iter::once("player.exe".to_string())
            .chain(
                SUPPORTED_EXTENSIONS
                    .iter()
                    .map(|extension| format!(r"C:\Media\sample.{extension}")),
            )
            .collect::<Vec<_>>();

        assert_eq!(supported_file_args(argv.clone()), argv[1..].to_vec());
    }

    #[test]
    fn supported_extensions_match_the_file_association_contract() {
        assert_eq!(
            SUPPORTED_EXTENSIONS,
            ["mp3", "wav", "ogg", "flac", "m4a", "aac", "opus", "mp4"]
        );
        assert!(!SUPPORTED_EXTENSIONS.contains(&"kgm"));
    }

    #[test]
    fn skips_executable_even_when_it_has_a_supported_suffix() {
        assert_eq!(
            supported_file_args(strings(&["renamed-player.mp3", "song.wav"])),
            strings(&["song.wav"])
        );
        assert!(supported_file_args(strings(&["player.exe"])).is_empty());
        assert!(supported_file_args(strings(&["player.exe", "sound.kgm"])).is_empty());
    }

    #[test]
    fn pending_files_are_returned_once_and_cleared() {
        let pending = PendingFiles::new(strings(&["one.mp3", "two.flac"]));

        assert_eq!(pending.take(), strings(&["one.mp3", "two.flac"]));
        assert!(pending.take().is_empty());
    }
}
