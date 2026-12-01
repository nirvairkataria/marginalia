//! Tauri commands for the native handwriting recogniser (see engine.rs).

pub mod engine;

use std::path::PathBuf;
use std::sync::Mutex;
use engine::Engine;

type R<T> = Result<T, String>;
fn e<E: std::fmt::Display>(err: E) -> String {
    err.to_string()
}

pub struct HwState {
    pub engine: Mutex<Option<Engine>>,
}

pub fn model_dir<Rt: tauri::Runtime>(app: &tauri::AppHandle<Rt>) -> R<PathBuf> {
    use tauri::Manager;
    let dir = app.path().app_data_dir().map_err(e)?.join("hwmath").join("texteller3-int8");
    std::fs::create_dir_all(&dir).map_err(e)?;
    Ok(dir)
}

const FILES: [&str; 2] = ["encoder_model_int8.onnx", "decoder_model_merged_int8.onnx"];

#[tauri::command]
pub fn hwmath_native_status<Rt: tauri::Runtime>(app: tauri::AppHandle<Rt>) -> R<serde_json::Value> {
    let dir = model_dir(&app)?;
    let present = FILES.iter().all(|f| dir.join(f).is_file());
    Ok(serde_json::json!({ "available": true, "files": present }))
}

/// Save a model file in pieces (raw request body): headers x-file (name), x-offset (0 starts
/// the file afresh) and x-last ("1" on the final piece, which moves the finished file into place).
#[tauri::command]
pub fn hwmath_save_file<Rt: tauri::Runtime>(app: tauri::AppHandle<Rt>, request: tauri::ipc::Request<'_>) -> R<()> {
    use std::io::Write;
    let header = |k: &str| request.headers().get(k).and_then(|v| v.to_str().ok()).map(|v| v.to_string());
    let name = header("x-file").ok_or("missing file name")?;
    if !FILES.contains(&name.as_str()) {
        return Err(format!("unexpected file {name}"));
    }
    let offset: u64 = header("x-offset").and_then(|v| v.parse().ok()).unwrap_or(0);
    let last = header("x-last").as_deref() == Some("1");
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected raw bytes".into());
    };
    let dir = model_dir(&app)?;
    let tmp = dir.join(format!("{name}.part"));
    let mut f = if offset == 0 {
        std::fs::File::create(&tmp).map_err(e)?
    } else {
        let f = std::fs::OpenOptions::new().append(true).open(&tmp).map_err(e)?;
        if f.metadata().map_err(e)?.len() != offset {
            return Err("download out of step; start again".into());
        }
        f
    };
    f.write_all(bytes).map_err(e)?;
    drop(f);
    if last {
        std::fs::rename(&tmp, dir.join(&name)).map_err(e)?;
    }
    Ok(())
}

#[tauri::command]
pub fn hwmath_remove<Rt: tauri::Runtime>(app: tauri::AppHandle<Rt>, state: tauri::State<'_, HwState>) -> R<()> {
    *state.engine.lock().map_err(e)? = None;
    let dir = model_dir(&app)?;
    for f in FILES {
        let _ = std::fs::remove_file(dir.join(f));
    }
    Ok(())
}

/// Recognise: raw body = 448 x 448 little-endian f32 pixels (normalised).
/// Header x-mode: "greedy" (one reading) or "beam" (x-k readings, best first).
#[tauri::command]
pub async fn hwmath_recognize<Rt: tauri::Runtime>(app: tauri::AppHandle<Rt>, request: tauri::ipc::Request<'_>) -> R<serde_json::Value> {
    let mode = request.headers().get("x-mode").and_then(|v| v.to_str().ok()).unwrap_or("greedy").to_string();
    let k: usize = request.headers().get("x-k").and_then(|v| v.to_str().ok()).and_then(|v| v.parse().ok()).unwrap_or(3);
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected raw pixel bytes".into());
    };
    let pixels: Vec<f32> = bytes.chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect();
    let dir = model_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        let state = app.state::<HwState>();
        let mut guard = state.engine.lock().map_err(e)?;
        if guard.is_none() {
            *guard = Some(Engine::load(&dir)?);
        }
        let engine = guard.as_mut().unwrap();
        let t0 = std::time::Instant::now();
        let readings: Vec<(Vec<i64>, f32)> = if mode == "beam" { engine.beam(pixels, k)? } else { vec![(engine.greedy(pixels)?, 0.0)] };
        Ok(serde_json::json!({
            "readings": readings.into_iter().map(|(t, s)| serde_json::json!({ "ids": t, "score": s })).collect::<Vec<_>>(),
            "ms": t0.elapsed().as_millis() as u64,
            "threads": engine.threads,
        }))
    })
    .await
    .map_err(e)?
}
