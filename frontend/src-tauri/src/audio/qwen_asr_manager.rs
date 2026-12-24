//! Built-in lifecycle manager for the local Qwen3-ASR service.
//!
//! Materializes the embedded Python FastAPI server into `{app_data_dir}/qwen_asr_server/`,
//! manages Python virtual environment setup, CUDA/qwen-asr dependency installation,
//! model downloading (ModelScope / HuggingFace), and start/stop lifecycle with
//! automatic cleanup on app exit.

use super::qwen_asr_client::{
    check_qwen_asr_health, is_loopback_endpoint, normalize_endpoint, request_qwen_asr_shutdown,
    QwenAsrHealth, DEFAULT_QWEN_ASR_ENDPOINT,
};
use anyhow::{anyhow, Result};
use log::{error, info};
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{LazyLock, Mutex};
use tauri::{AppHandle, Emitter, Manager, Runtime};

const EMBEDDED_SERVER_PY: &str = include_str!("../../../../services/qwen_asr_server/server.py");
const EMBEDDED_REQUIREMENTS_TXT: &str =
    include_str!("../../../../services/qwen_asr_server/requirements.txt");

pub const DEFAULT_QWEN_ASR_MODEL: &str = "Qwen/Qwen3-ASR-1.7B";
const DEPS_MARKER_FILE: &str = ".deps_installed_v1";
const MAX_LOG_LINES: usize = 60;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QwenAsrManagerStatus {
    pub python_available: bool,
    pub python_version: Option<String>,
    pub venv_ready: bool,
    pub model_id: String,
    pub model_downloaded: bool,
    pub model_size_mb: u64,
    pub managed_running: bool,
    pub endpoint: String,
    pub install_dir: String,
    pub busy_action: Option<String>, // "installing_env" | "downloading_model" | "starting"
    pub status_message: String,
    pub last_error: Option<String>,
    pub recent_logs: Vec<String>,
    pub health: Option<QwenAsrHealth>,
}

struct QwenAsrRuntimeState {
    child: Option<Child>,
    busy_action: Option<String>,
    status_message: String,
    last_error: Option<String>,
    recent_logs: VecDeque<String>,
    active_endpoint: String,
    active_model: String,
    cached_python: Option<(String, Vec<String>, String)>,
}

impl Default for QwenAsrRuntimeState {
    fn default() -> Self {
        Self {
            child: None,
            busy_action: None,
            status_message: String::new(),
            last_error: None,
            recent_logs: VecDeque::with_capacity(MAX_LOG_LINES),
            active_endpoint: DEFAULT_QWEN_ASR_ENDPOINT.to_string(),
            active_model: DEFAULT_QWEN_ASR_MODEL.to_string(),
            cached_python: None,
        }
    }
}

impl QwenAsrRuntimeState {
    fn push_log_locked(&mut self, line: impl Into<String>) {
        let text = line.into();
        let trimmed = text.trim();
        if trimmed.is_empty() {
            return;
        }
        if self.recent_logs.len() >= MAX_LOG_LINES {
            self.recent_logs.pop_front();
        }
        self.recent_logs.push_back(trimmed.to_string());
    }
}

static QWEN_ASR_RUNTIME: LazyLock<Mutex<QwenAsrRuntimeState>> =
    LazyLock::new(|| Mutex::new(QwenAsrRuntimeState::default()));

/// Return the currently configured/active Qwen3-ASR HTTP endpoint from runtime state.
pub fn active_qwen_asr_endpoint() -> String {
    if let Ok(state) = QWEN_ASR_RUNTIME.lock() {
        let ep = state.active_endpoint.trim();
        if !ep.is_empty() {
            return normalize_endpoint(Some(ep));
        }
    }
    DEFAULT_QWEN_ASR_ENDPOINT.to_string()
}

/// Return the currently configured/active Qwen3-ASR model ID from runtime state.
pub fn active_qwen_asr_model() -> String {
    if let Ok(state) = QWEN_ASR_RUNTIME.lock() {
        let model = state.active_model.trim();
        if !model.is_empty() {
            return model.to_string();
        }
    }
    DEFAULT_QWEN_ASR_MODEL.to_string()
}

fn push_log(line: impl Into<String>) {
    if let Ok(mut state) = QWEN_ASR_RUNTIME.lock() {
        state.push_log_locked(line);
    }
}

fn emit_manager_update<R: Runtime>(app: &AppHandle<R>) {
    let payload = if let Ok(state) = QWEN_ASR_RUNTIME.lock() {
        serde_json::json!({
            "busy_action": state.busy_action,
            "status_message": state.status_message,
            "last_error": state.last_error,
            "recent_logs": state.recent_logs.iter().cloned().collect::<Vec<_>>(),
            "managed_running": state.child.is_some(),
        })
    } else {
        return;
    };
    let _ = app.emit("qwen-asr-manager-update", payload);
}

#[allow(unused_variables)]
fn configure_hidden_command(cmd: &mut Command) {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
}

fn get_server_root_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf> {
    let base = app
        .path()
        .app_data_dir()
        .map_err(|e| anyhow!("无法获取应用数据目录: {}", e))?;
    Ok(base.join("qwen_asr_server"))
}

fn get_venv_python_path(root: &Path) -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        root.join(".venv").join("Scripts").join("python.exe")
    }
    #[cfg(not(target_os = "windows"))]
    {
        root.join(".venv").join("bin").join("python")
    }
}

fn get_models_cache_dir(root: &Path) -> PathBuf {
    root.join("models")
}

fn materialize_server_files(root: &Path) -> Result<()> {
    std::fs::create_dir_all(root)?;
    std::fs::create_dir_all(get_models_cache_dir(root))?;
    std::fs::write(root.join("server.py"), EMBEDDED_SERVER_PY)?;
    std::fs::write(root.join("requirements.txt"), EMBEDDED_REQUIREMENTS_TXT)?;
    Ok(())
}

/// Detect a usable system Python 3 executable and return (program, extra_args, version_string).
fn detect_system_python() -> Option<(String, Vec<String>, String)> {
    #[cfg(target_os = "windows")]
    let candidates: &[(&str, &[&str])] = &[
        ("py", &["-3"]),
        ("python", &[]),
        ("python3", &[]),
    ];
    #[cfg(not(target_os = "windows"))]
    let candidates: &[(&str, &[&str])] = &[
        ("python3", &[]),
        ("python", &[]),
    ];

    for (prog, prefix) in candidates {
        let mut cmd = Command::new(prog);
        configure_hidden_command(&mut cmd);
        for arg in *prefix {
            cmd.arg(arg);
        }
        cmd.arg("--version");
        if let Ok(output) = cmd.output() {
            if output.status.success() {
                let ver = String::from_utf8_lossy(&output.stdout).trim().to_string();
                let ver = if ver.is_empty() {
                    String::from_utf8_lossy(&output.stderr).trim().to_string()
                } else {
                    ver
                };
                if ver.contains("Python 3.") {
                    return Some((
                        (*prog).to_string(),
                        prefix.iter().map(|s| (*s).to_string()).collect(),
                        ver,
                    ));
                }
            }
        }
    }
    None
}

/// Parse (host, port) from an HTTP endpoint such as `http://127.0.0.1:8765`.
pub fn parse_host_port(endpoint: &str) -> (String, u16) {
    let cleaned = endpoint
        .trim()
        .trim_start_matches("http://")
        .trim_start_matches("https://")
        .split('/')
        .next()
        .unwrap_or("127.0.0.1:8765");

    if let Some((host, port_str)) = cleaned.rsplit_once(':') {
        if let Ok(port) = port_str.parse::<u16>() {
            let h = if host.is_empty() { "127.0.0.1" } else { host };
            return (h.to_string(), port);
        }
    }
    ("127.0.0.1".to_string(), 8765)
}

/// Check if downloaded model weights exist inside `models_dir` for `model_id` and compute total MB.
fn inspect_model_cache(models_dir: &Path, model_id: &str) -> (bool, u64) {
    if !models_dir.exists() {
        return (false, 0);
    }
    let short_name = model_id
        .rsplit('/')
        .next()
        .unwrap_or(model_id)
        .to_lowercase();

    let mut total_bytes: u64 = 0;
    let mut found_weights = false;

    fn walk(
        dir: &Path,
        short_name: &str,
        in_matching_branch: bool,
        total_bytes: &mut u64,
        found_weights: &mut bool,
    ) {
        let entries = match std::fs::read_dir(dir) {
            Ok(e) => e,
            Err(_) => return,
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let name_lower = entry.file_name().to_string_lossy().to_lowercase();
            let matches_branch = in_matching_branch || name_lower.contains(short_name);
            if path.is_dir() {
                walk(&path, short_name, matches_branch, total_bytes, found_weights);
            } else if matches_branch {
                if let Ok(meta) = entry.metadata() {
                    *total_bytes = total_bytes.saturating_add(meta.len());
                }
                if name_lower.ends_with(".safetensors") || name_lower.ends_with(".bin") {
                    *found_weights = true;
                }
            }
        }
    }

    walk(
        models_dir,
        &short_name,
        false,
        &mut total_bytes,
        &mut found_weights,
    );
    (found_weights, total_bytes / (1024 * 1024))
}

fn get_or_detect_system_python() -> Option<(String, Vec<String>, String)> {
    if let Ok(state) = QWEN_ASR_RUNTIME.lock() {
        if let Some(cached) = state.cached_python.clone() {
            return Some(cached);
        }
    }
    let detected = detect_system_python();
    if let Some(ref info) = detected {
        if let Ok(mut state) = QWEN_ASR_RUNTIME.lock() {
            state.cached_python = Some(info.clone());
        }
    }
    detected
}

fn check_managed_child_alive() -> bool {
    if let Ok(mut state) = QWEN_ASR_RUNTIME.lock() {
        if let Some(child) = state.child.as_mut() {
            match child.try_wait() {
                Ok(None) => return true,
                Ok(Some(status)) => {
                    info!("Managed Qwen3-ASR process exited with status: {}", status);
                    state.child = None;
                    if !status.success() {
                        let msg = format!(
                            "本地 Qwen3-ASR 服务进程已异常退出（退出码：{:?}），请展开日志查看详情。",
                            status.code()
                        );
                        state.status_message = "本地 Qwen3-ASR 服务启动失败".to_string();
                        if state.last_error.is_none() {
                            state.last_error = Some(msg.clone());
                        }
                        state.push_log_locked(msg);
                    }
                    return false;
                }
                Err(_) => {
                    state.child = None;
                    return false;
                }
            }
        }
    }
    false
}

/// Synchronously terminate the managed Qwen3-ASR child process (safe to call on app exit).
pub fn stop_managed_server_sync() {
    let child_opt = if let Ok(mut state) = QWEN_ASR_RUNTIME.lock() {
        state.child.take()
    } else {
        None
    };

    if let Some(mut child) = child_opt {
        let pid = child.id();
        info!("Stopping managed Qwen3-ASR server (pid={})...", pid);
        #[cfg(target_os = "windows")]
        {
            let mut kill_cmd = Command::new("taskkill");
            configure_hidden_command(&mut kill_cmd);
            let _ = kill_cmd
                .args(["/PID", &pid.to_string(), "/T", "/F"])
                .output();
        }
        let _ = child.kill();
        let _ = child.wait();
        if let Ok(mut state) = QWEN_ASR_RUNTIME.lock() {
            state.status_message = "本地 Qwen3-ASR 服务已停止".to_string();
        }
    }
}

fn run_logged_command<R: Runtime>(
    app: &AppHandle<R>,
    cmd: &mut Command,
    step_label: &str,
) -> Result<()> {
    configure_hidden_command(cmd);
    cmd.stdout(Stdio::piped()).stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| anyhow!("无法启动「{}」进程: {}", step_label, e))?;

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    let app_out = app.clone();
    let t_out = std::thread::spawn(move || {
        if let Some(out) = stdout {
            let reader = BufReader::new(out);
            for line in reader.lines().map_while(Result::ok) {
                push_log(&line);
                emit_manager_update(&app_out);
            }
        }
    });

    let app_err = app.clone();
    let t_err = std::thread::spawn(move || {
        if let Some(err) = stderr {
            let reader = BufReader::new(err);
            for line in reader.lines().map_while(Result::ok) {
                push_log(&line);
                emit_manager_update(&app_err);
            }
        }
    });

    let status = child
        .wait()
        .map_err(|e| anyhow!("等待「{}」完成失败: {}", step_label, e))?;
    let _ = t_out.join();
    let _ = t_err.join();

    if !status.success() {
        return Err(anyhow!("「{}」执行失败（退出码：{:?}）", step_label, status.code()));
    }
    Ok(())
}

fn has_nvidia_gpu() -> bool {
    let mut cmd = Command::new("nvidia-smi");
    configure_hidden_command(&mut cmd);
    cmd.arg("-L")
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

#[tauri::command]
pub async fn get_qwen_asr_manager_status_command<R: Runtime>(
    app: AppHandle<R>,
    endpoint: Option<String>,
    model_id: Option<String>,
) -> Result<QwenAsrManagerStatus, String> {
    let root = get_server_root_dir(&app).map_err(|e| e.to_string())?;
    let target_endpoint = normalize_endpoint(endpoint.as_deref());
    let target_model = model_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(DEFAULT_QWEN_ASR_MODEL)
        .to_string();

    let root_for_fs = root.clone();
    let model_for_fs = target_model.clone();
    let (py_info, venv_ready, model_downloaded, model_size_mb) =
        tokio::task::spawn_blocking(move || {
            let py_info = get_or_detect_system_python();
            let venv_python = get_venv_python_path(&root_for_fs);
            let venv_ready = venv_python.exists() && root_for_fs.join(DEPS_MARKER_FILE).exists();
            let (model_downloaded, model_size_mb) =
                inspect_model_cache(&get_models_cache_dir(&root_for_fs), &model_for_fs);
            (py_info, venv_ready, model_downloaded, model_size_mb)
        })
        .await
        .map_err(|e| format!("检测本地 Qwen3-ASR 状态失败: {}", e))?;

    let managed_running = check_managed_child_alive();
    let health = check_qwen_asr_health(Some(&target_endpoint)).await.ok();

    let (busy_action, status_message, last_error, recent_logs) =
        if let Ok(mut state) = QWEN_ASR_RUNTIME.lock() {
            if state.busy_action.is_none() {
                if let Some(ref h) = health {
                    if h.ready {
                        state.status_message =
                            format!("本地 Qwen3-ASR 服务已就绪（{} · {}）", h.model, h.device);
                        state.last_error = None;
                    } else if let Some(ref err) = h.error {
                        state.status_message = "本地 Qwen3-ASR 模型加载失败".to_string();
                        state.last_error = Some(err.clone());
                    }
                }
            }
            (
                state.busy_action.clone(),
                state.status_message.clone(),
                state.last_error.clone(),
                state.recent_logs.iter().cloned().collect(),
            )
        } else {
            (None, String::new(), None, Vec::new())
        };

    Ok(QwenAsrManagerStatus {
        python_available: py_info.is_some(),
        python_version: py_info.map(|(_, _, v)| v),
        venv_ready,
        model_id: target_model,
        model_downloaded,
        model_size_mb,
        managed_running,
        endpoint: target_endpoint,
        install_dir: root.to_string_lossy().to_string(),
        busy_action,
        status_message,
        last_error,
        recent_logs,
        health,
    })
}

#[tauri::command]
pub async fn setup_and_download_qwen_asr_command<R: Runtime>(
    app: AppHandle<R>,
    model_id: Option<String>,
    source: Option<String>,
) -> Result<(), String> {
    let target_model = model_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(DEFAULT_QWEN_ASR_MODEL)
        .to_string();
    let download_source = source
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("modelscope")
        .to_string();

    {
        let mut state = QWEN_ASR_RUNTIME
            .lock()
            .map_err(|_| "无法锁定 Qwen3-ASR 管理器状态".to_string())?;
        if state.busy_action.is_some() {
            return Err("已有安装或下载任务正在进行中，请稍候。".to_string());
        }
        state.busy_action = Some("installing_env".to_string());
        state.status_message = "正在准备内置 Qwen3-ASR 环境…".to_string();
        state.last_error = None;
        state.recent_logs.clear();
        state.active_model = target_model.clone();
    }
    emit_manager_update(&app);

    let app_clone = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let result: Result<()> = (|| {
            let root = get_server_root_dir(&app_clone)?;
            materialize_server_files(&root)?;
            push_log(format!("已释放内置服务脚本至: {}", root.display()));

            let (py_prog, py_prefix, py_ver) = get_or_detect_system_python().ok_or_else(|| {
                anyhow!("未检测到系统 Python 3（建议安装 Python 3.10–3.12 并勾选 Add to PATH）。")
            })?;
            push_log(format!("检测到系统 Python: {}", py_ver));

            let venv_dir = root.join(".venv");
            let venv_python = get_venv_python_path(&root);
            if !venv_python.exists() {
                if let Ok(mut s) = QWEN_ASR_RUNTIME.lock() {
                    s.status_message = "正在创建独立 Python 虚拟环境…".to_string();
                }
                emit_manager_update(&app_clone);

                let mut cmd = Command::new(&py_prog);
                for a in &py_prefix {
                    cmd.arg(a);
                }
                cmd.args(["-m", "venv"]).arg(&venv_dir);
                run_logged_command(&app_clone, &mut cmd, "创建 Python 虚拟环境")?;
            }

            let marker = root.join(DEPS_MARKER_FILE);
            if !marker.exists() {
                if let Ok(mut s) = QWEN_ASR_RUNTIME.lock() {
                    s.status_message = "正在安装 PyTorch 与 qwen-asr 依赖（首次耗时较长）…".to_string();
                }
                emit_manager_update(&app_clone);

                // Upgrade pip quietly
                let mut pip_up = Command::new(&venv_python);
                pip_up.args(["-m", "pip", "install", "--upgrade", "pip"]);
                let _ = run_logged_command(&app_clone, &mut pip_up, "升级 pip");

                // Install PyTorch (CUDA 12.8 on NVIDIA GPU for RTX 50/40 series)
                let use_cuda = has_nvidia_gpu();
                let mut torch_cmd = Command::new(&venv_python);
                if use_cuda {
                    push_log("检测到 NVIDIA GPU，正在安装 CUDA 12.8 版 PyTorch…");
                    torch_cmd.args([
                        "-m",
                        "pip",
                        "install",
                        "torch",
                        "torchvision",
                        "torchaudio",
                        "--index-url",
                        "https://download.pytorch.org/whl/cu128",
                    ]);
                } else {
                    push_log("未检测到 NVIDIA GPU，正在安装标准 PyTorch…");
                    torch_cmd.args(["-m", "pip", "install", "torch", "torchvision", "torchaudio"]);
                }
                run_logged_command(&app_clone, &mut torch_cmd, "安装 PyTorch")?;

                // Install qwen-asr + FastAPI + modelscope
                let mut req_cmd = Command::new(&venv_python);
                req_cmd
                    .args(["-m", "pip", "install", "-r"])
                    .arg(root.join("requirements.txt"));
                run_logged_command(&app_clone, &mut req_cmd, "安装 qwen-asr 与服务依赖")?;

                std::fs::write(&marker, "ok")?;
            }

            // Download model weights
            if let Ok(mut s) = QWEN_ASR_RUNTIME.lock() {
                s.busy_action = Some("downloading_model".to_string());
                s.status_message = format!("正在下载模型 {}（{}）…", target_model, download_source);
            }
            emit_manager_update(&app_clone);

            let models_dir = get_models_cache_dir(&root);
            let mut dl_cmd = Command::new(&venv_python);
            dl_cmd
                .arg(root.join("server.py"))
                .arg("--download-only")
                .args(["--model", &target_model])
                .args(["--source", &download_source])
                .arg("--cache-dir")
                .arg(&models_dir)
                .env("PYTHONIOENCODING", "utf-8")
                .env("PYTHONUNBUFFERED", "1")
                .env("MODELSCOPE_CACHE", &models_dir)
                .env("HF_HOME", &models_dir);
            run_logged_command(&app_clone, &mut dl_cmd, "下载 Qwen3-ASR 模型")?;

            Ok(())
        })();

        if let Ok(mut state) = QWEN_ASR_RUNTIME.lock() {
            state.busy_action = None;
            match result {
                Ok(()) => {
                    state.status_message = format!("模型 {} 已下载就绪，可立即启动服务。", target_model);
                    state.last_error = None;
                }
                Err(e) => {
                    error!("Qwen3-ASR setup/download failed: {}", e);
                    state.status_message = "环境初始化或模型下载失败".to_string();
                    state.last_error = Some(e.to_string());
                    state.push_log_locked(format!("错误: {}", e));
                }
            }
        }
        emit_manager_update(&app_clone);
    });

    Ok(())
}

#[tauri::command]
pub async fn start_qwen_asr_server_command<R: Runtime>(
    app: AppHandle<R>,
    endpoint: Option<String>,
    model_id: Option<String>,
    source: Option<String>,
) -> Result<QwenAsrManagerStatus, String> {
    let root = get_server_root_dir(&app).map_err(|e| e.to_string())?;
    materialize_server_files(&root).map_err(|e| e.to_string())?;

    let target_endpoint = normalize_endpoint(endpoint.as_deref());
    let target_model = model_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(DEFAULT_QWEN_ASR_MODEL)
        .to_string();
    let download_source = source
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("modelscope")
        .to_string();

    // If an instance is already healthy at the target endpoint, just return status
    if let Ok(health) = check_qwen_asr_health(Some(&target_endpoint)).await {
        if health.ready || health.loading {
            return get_qwen_asr_manager_status_command(
                app,
                Some(target_endpoint),
                Some(target_model),
            )
            .await;
        }
    }

    let venv_python = get_venv_python_path(&root);
    if !venv_python.exists() || !root.join(DEPS_MARKER_FILE).exists() {
        return Err("尚未初始化 Qwen3-ASR 本地环境，请先点击「初始化环境并下载模型」。".to_string());
    }

    // Stop any previous managed child (and any orphaned local server on this port) first
    stop_managed_server_sync();
    let (host, port) = parse_host_port(&target_endpoint);
    if is_loopback_endpoint(&target_endpoint) {
        let _ = tokio::task::spawn_blocking(move || terminate_orphaned_qwen_server_processes(port))
            .await;
    }
    let models_dir = get_models_cache_dir(&root);

    let mut cmd = Command::new(&venv_python);
    configure_hidden_command(&mut cmd);
    cmd.arg(root.join("server.py"))
        .args(["--model", &target_model])
        .args(["--source", &download_source])
        .arg("--cache-dir")
        .arg(&models_dir)
        .args(["--host", &host])
        .args(["--port", &port.to_string()])
        .env("PYTHONIOENCODING", "utf-8")
        .env("PYTHONUNBUFFERED", "1")
        .env("MODELSCOPE_CACHE", &models_dir)
        .env("HF_HOME", &models_dir)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("启动本地 Qwen3-ASR 服务失败：{}", e))?;

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    {
        let mut state = QWEN_ASR_RUNTIME
            .lock()
            .map_err(|_| "无法锁定 Qwen3-ASR 管理器状态".to_string())?;
        state.child = Some(child);
        state.active_endpoint = target_endpoint.clone();
        state.active_model = target_model.clone();
        state.last_error = None;
        state.status_message = format!("正在启动本地 Qwen3-ASR 服务并加载 {}…", target_model);
        state.push_log_locked(format!(
            "已启动本地 Qwen3-ASR 服务 ({}:{}, 模型: {})",
            host, port, target_model
        ));
    }
    emit_manager_update(&app);

    let app_out = app.clone();
    std::thread::spawn(move || {
        if let Some(out) = stdout {
            let reader = BufReader::new(out);
            for line in reader.lines().map_while(Result::ok) {
                push_log(&line);
                emit_manager_update(&app_out);
            }
        }
    });

    let app_err = app.clone();
    std::thread::spawn(move || {
        if let Some(err) = stderr {
            let reader = BufReader::new(err);
            for line in reader.lines().map_while(Result::ok) {
                push_log(&line);
                emit_manager_update(&app_err);
            }
        }
        // When stderr closes, check if the child exited and notify the frontend.
        let _ = check_managed_child_alive();
        emit_manager_update(&app_err);
    });

    // Brief grace period so uvicorn binds its socket before returning status
    tokio::time::sleep(std::time::Duration::from_millis(600)).await;
    get_qwen_asr_manager_status_command(app, Some(target_endpoint), Some(target_model)).await
}

/// Find and terminate any orphaned local Meetily `qwen_asr_server/server.py` processes
/// listening on `port` (for example, left over from a previous app session).
fn terminate_orphaned_qwen_server_processes(port: u16) -> usize {
    use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};

    let mut sys = System::new();
    sys.refresh_processes_specifics(
        ProcessesToUpdate::All,
        true,
        ProcessRefreshKind::new().with_cmd(UpdateKind::Always),
    );

    let port_str = port.to_string();
    let mut pids_to_kill: Vec<u32> = Vec::new();

    for (pid, proc_info) in sys.processes() {
        let cmd_joined = proc_info
            .cmd()
            .iter()
            .map(|s| s.to_string_lossy())
            .collect::<Vec<_>>()
            .join(" ");
        let lower = cmd_joined.to_lowercase();
        let is_qwen_server = lower.contains("qwen_asr_server") && lower.contains("server.py");
        let matches_port = cmd_joined.contains(&format!("--port {}", port_str))
            || cmd_joined.contains(&format!("--port={}", port_str))
            || (port == 8765 && !lower.contains("--port"));
        if is_qwen_server && matches_port {
            pids_to_kill.push(pid.as_u32());
        }
    }

    let mut killed = 0usize;
    for pid in pids_to_kill {
        info!(
            "Terminating orphaned Qwen3-ASR server process (pid={}) on port {}",
            pid, port
        );
        #[cfg(target_os = "windows")]
        {
            let mut kill_cmd = Command::new("taskkill");
            configure_hidden_command(&mut kill_cmd);
            if kill_cmd
                .args(["/PID", &pid.to_string(), "/T", "/F"])
                .output()
                .map(|o| o.status.success())
                .unwrap_or(false)
            {
                killed += 1;
            }
        }
        #[cfg(not(target_os = "windows"))]
        {
            if let Some(p) = sys.process(sysinfo::Pid::from_u32(pid)) {
                if p.kill() {
                    killed += 1;
                }
            }
        }
    }
    killed
}

#[tauri::command]
pub async fn stop_qwen_asr_server_command<R: Runtime>(
    app: AppHandle<R>,
    endpoint: Option<String>,
) -> Result<(), String> {
    let fallback_endpoint = if let Ok(state) = QWEN_ASR_RUNTIME.lock() {
        state.active_endpoint.clone()
    } else {
        DEFAULT_QWEN_ASR_ENDPOINT.to_string()
    };
    let target_endpoint = match endpoint.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(ep) => normalize_endpoint(Some(ep)),
        None => normalize_endpoint(Some(&fallback_endpoint)),
    };

    // 1. Stop any child process tracked by this app session
    tokio::task::spawn_blocking(stop_managed_server_sync)
        .await
        .map_err(|e| format!("停止本地 Qwen3-ASR 服务失败：{}", e))?;

    // 2. If a loopback server is still responding (e.g. orphaned process from a previous session),
    // try graceful /shutdown first, then terminate matching orphaned qwen_asr_server processes.
    if is_loopback_endpoint(&target_endpoint)
        && check_qwen_asr_health(Some(&target_endpoint)).await.is_ok()
    {
        let _ = request_qwen_asr_shutdown(Some(&target_endpoint)).await;
        tokio::time::sleep(std::time::Duration::from_millis(350)).await;

        if check_qwen_asr_health(Some(&target_endpoint)).await.is_ok() {
            let (_, port) = parse_host_port(&target_endpoint);
            let _ = tokio::task::spawn_blocking(move || {
                terminate_orphaned_qwen_server_processes(port)
            })
            .await;
        }
    }

    // 3. Wait briefly for the socket to release and confirm the server is actually down
    let mut still_running = false;
    if is_loopback_endpoint(&target_endpoint) {
        still_running = true;
        for _ in 0..12 {
            if check_qwen_asr_health(Some(&target_endpoint)).await.is_err() {
                still_running = false;
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(150)).await;
        }
    }

    if still_running {
        let msg = format!(
            "未能停止 {} 上的 Qwen3-ASR 服务（可能是外部手动启动的进程），请手动关闭后再试。",
            target_endpoint
        );
        if let Ok(mut state) = QWEN_ASR_RUNTIME.lock() {
            state.last_error = Some(msg.clone());
            state.push_log_locked(msg.clone());
        }
        emit_manager_update(&app);
        return Err(msg);
    }

    if let Ok(mut state) = QWEN_ASR_RUNTIME.lock() {
        state.status_message = "本地 Qwen3-ASR 服务已停止".to_string();
        state.last_error = None;
        state.push_log_locked("已停止本地 Qwen3-ASR 服务");
    }
    emit_manager_update(&app);
    Ok(())
}

#[tauri::command]
pub async fn delete_qwen_asr_model_command<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    stop_managed_server_sync();
    let root = get_server_root_dir(&app).map_err(|e| e.to_string())?;
    let models_dir = get_models_cache_dir(&root);
    if models_dir.exists() {
        std::fs::remove_dir_all(&models_dir)
            .map_err(|e| format!("删除本地模型缓存失败：{}", e))?;
        std::fs::create_dir_all(&models_dir)
            .map_err(|e| format!("重建模型缓存目录失败：{}", e))?;
    }
    if let Ok(mut state) = QWEN_ASR_RUNTIME.lock() {
        state.status_message = "已清理本地 Qwen3-ASR 模型缓存".to_string();
        state.last_error = None;
    }
    emit_manager_update(&app);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_host_port() {
        assert_eq!(
            parse_host_port("http://127.0.0.1:8765"),
            ("127.0.0.1".to_string(), 8765)
        );
        assert_eq!(
            parse_host_port("http://localhost:9001/"),
            ("localhost".to_string(), 9001)
        );
        assert_eq!(
            parse_host_port("invalid"),
            ("127.0.0.1".to_string(), 8765)
        );
    }

    #[test]
    fn test_inspect_model_cache_detects_weights() {
        let dir = std::env::temp_dir().join("meetily_qwen_asr_cache_test");
        let _ = std::fs::remove_dir_all(&dir);
        let model_dir = dir.join("Qwen").join("Qwen3-ASR-1.7B");
        std::fs::create_dir_all(&model_dir).unwrap();
        std::fs::write(model_dir.join("model.safetensors"), vec![0u8; 2 * 1024 * 1024]).unwrap();

        let (found, size_mb) = inspect_model_cache(&dir, "Qwen/Qwen3-ASR-1.7B");
        assert!(found);
        assert_eq!(size_mb, 2);

        let (found_other, _) = inspect_model_cache(&dir, "Qwen/Qwen3-ASR-0.6B");
        assert!(!found_other);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_push_log_locked_does_not_deadlock_and_caps_buffer() {
        let mut state = QWEN_ASR_RUNTIME.lock().unwrap();
        state.recent_logs.clear();
        for i in 0..(MAX_LOG_LINES + 5) {
            state.push_log_locked(format!("line-{}", i));
        }
        assert_eq!(state.recent_logs.len(), MAX_LOG_LINES);
        assert_eq!(
            state.recent_logs.front().map(String::as_str),
            Some("line-5")
        );
        assert_eq!(
            state.recent_logs.back().map(String::as_str),
            Some("line-64")
        );
        state.recent_logs.clear();
    }
}
