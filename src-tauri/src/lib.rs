#[cfg(any(desktop, target_os = "android"))]
mod hwmath;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    .plugin(tauri_plugin_fs::init())
    // Folders picked outside the home folder (e.g. another drive) stay accessible after restart
    .plugin(tauri_plugin_persisted_scope::init())
    .plugin(tauri_plugin_dialog::init())
    .plugin(tauri_plugin_opener::init())
    .manage(hwstate())
    .invoke_handler(handlers())
    .setup(|app| {
      // Updates: checks the "latest" release on GitHub for a newer, signed build.
      #[cfg(desktop)]
      {
        app.handle().plugin(tauri_plugin_updater::Builder::new().build())?;
        app.handle().plugin(tauri_plugin_process::init())?;
      }
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }
      Ok(())
    })
    .run(tauri::generate_context!())
    .expect("error while building tauri application");
}

// Handwriting to maths, run natively (desktop and Android apps).
#[cfg(any(desktop, target_os = "android"))]
fn hwstate() -> hwmath::HwState {
  hwmath::HwState { engine: std::sync::Mutex::new(None) }
}
#[cfg(not(any(desktop, target_os = "android")))]
fn hwstate() {}

#[cfg(any(desktop, target_os = "android"))]
fn handlers<R: tauri::Runtime>() -> impl Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static {
  tauri::generate_handler![hwmath::hwmath_native_status, hwmath::hwmath_save_file, hwmath::hwmath_remove, hwmath::hwmath_recognize]
}
#[cfg(not(any(desktop, target_os = "android")))]
fn handlers<R: tauri::Runtime>() -> impl Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static {
  tauri::generate_handler![]
}
