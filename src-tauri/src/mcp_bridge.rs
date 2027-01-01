use crate::browser_bridge::{constant_time_eq, generate_bridge_token};
use crate::note_agent;
use crate::desktop_tools::{
  classify_tool_risk, desktop_tool_schemas, detect_sensitive_file_path_with_app_dir,
  summarize_tool_call, DesktopToolRisk,
};
use crate::session_manager::SessionManager;
use crate::storage::{
  default_local_mcp_port, AccountRecord, AuthState, ComputerUseApprovalMode, GroupReplyStatus,
  LocalMcpServerConfig, LocalMcpStatus, McpAuditLogEntry, McpDiscoveredToolInfo, McpServerConfig,
  McpTransportKind, PendingMcpWriteConfirmation,
};
use base64::Engine as _;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet, VecDeque};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU16, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{oneshot, watch};

const MCP_DISCOVER_TIMEOUT: Duration = Duration::from_secs(25);
#[cfg(desktop)]
const MCP_HTTP_DISCOVER_TIMEOUT: Duration = Duration::from_secs(20);
// 写操作确认超时与客户端调用超时对齐：确认超时 <= 客户端调用超时，并预留写操作执行时间
const MCP_WRITE_CONFIRM_TIMEOUT_SECS: u64 = 60;
#[cfg(desktop)]
const MCP_CALL_TIMEOUT: Duration = Duration::from_secs(120);
const MCP_MAX_PENDING_CONFIRMATIONS: usize = 8;
const MCP_MAX_CONCURRENT_WRITES: usize = 8;
const MCP_CONFIRM_REJECT_WINDOW_SECS: u64 = 60;
const MCP_CONFIRM_REJECT_COOLDOWN_SECS: u64 = 30;
const MCP_CONFIRM_REJECT_LIMIT: usize = 3;
const MCP_AUDIT_LOG_MAX: usize = 60;

static CONFIGURED_LOCAL_MCP_PORT: AtomicU16 = AtomicU16::new(0);
static ACTIVE_LOCAL_MCP_PORT: AtomicU16 = AtomicU16::new(0);

pub fn is_local_mcp_loopback_url(raw_url: &str, local_port: u16) -> bool {
  if local_port == 0 {
    return false;
  }
  let Ok(parsed) = url::Url::parse(raw_url.trim()) else {
    return false;
  };
  if !matches!(parsed.scheme(), "http" | "https") {
    return false;
  }
  if parsed.port_or_known_default() != Some(local_port) {
    return false;
  }
  match parsed.host() {
    Some(url::Host::Domain(host)) => {
      let lower = host.trim_end_matches('.').to_ascii_lowercase();
      lower == "localhost" || lower.ends_with(".localhost")
    }
    Some(url::Host::Ipv4(ip)) => ip.is_loopback() || ip.is_unspecified(),
    Some(url::Host::Ipv6(ip)) => {
      ip.is_loopback()
        || ip.is_unspecified()
        || ip
          .to_ipv4_mapped()
          .is_some_and(|v4| v4.is_loopback() || v4.is_unspecified())
    }
    None => false,
  }
}

pub fn is_self_local_mcp_url(raw_url: &str) -> bool {
  let active = ACTIVE_LOCAL_MCP_PORT.load(Ordering::Relaxed);
  if active != 0 && is_local_mcp_loopback_url(raw_url, active) {
    return true;
  }
  let configured = CONFIGURED_LOCAL_MCP_PORT.load(Ordering::Relaxed);
  if configured != 0 && is_local_mcp_loopback_url(raw_url, configured) {
    return true;
  }
  false
}

pub fn is_mcp_confirmation_rejected_or_timed_out(err: &str) -> bool {
  let trimmed = err.trim();
  if trimmed.is_empty() {
    return false;
  }
  if trimmed.contains("用户已拒绝")
    || trimmed.contains("人工确认超时")
    || trimmed.contains("确认已取消")
    || trimmed.contains("确认已自动取消")
    || trimmed.contains("防循环熔断")
    || trimmed.contains("递归或重入")
    || trimmed.contains("相同的 MCP 写操作确认请求已在等待处理中")
    || trimmed.contains("待处理的 MCP 写操作确认队列已达上限")
  {
    return true;
  }
  let lower = trimmed.to_ascii_lowercase();
  lower.contains("confirmation timeout")
    || lower.contains("confirmation denied")
    || lower.contains("user denied")
    || lower.contains("user rejected")
    || lower.contains("denied by user")
    || lower.contains("rejected by user")
}

#[derive(Debug, Clone)]
pub struct DiscoveredMcpBinding {
  pub server: McpServerConfig,
  pub remote_name: String,
}

pub fn sanitize_mcp_input_schema(raw: Value) -> Value {
  let mut obj = match raw {
    Value::Object(map) => map,
    _ => serde_json::Map::new(),
  };
  obj.remove("$schema");
  if !obj.get("type").and_then(|v| v.as_str()).is_some_and(|s| !s.trim().is_empty()) {
    obj.insert("type".to_string(), json!("object"));
  }
  if !obj.get("properties").is_some_and(|v| v.is_object()) {
    obj.insert("properties".to_string(), json!({}));
  }
  Value::Object(obj)
}

fn sanitize_ident_segment(raw: &str) -> String {
  let mut out = String::with_capacity(raw.len());
  for ch in raw.chars() {
    if ch.is_ascii_alphanumeric() || ch == '_' || ch == '-' {
      out.push(ch);
    } else {
      out.push('_');
    }
  }
  let trimmed = out.trim_matches('_');
  if trimmed.is_empty() {
    "item".to_string()
  } else {
    trimmed.to_string()
  }
}

pub fn build_namespaced_tool_name(
  server_id: &str,
  tool_name: &str,
  used: &mut HashMap<String, DiscoveredMcpBinding>,
) -> String {
  let sid: String = sanitize_ident_segment(server_id).chars().take(18).collect();
  let tname: String = sanitize_ident_segment(tool_name).chars().take(34).collect();
  let base = format!("mcp__{sid}__{tname}");
  if !used.contains_key(&base) {
    return base;
  }
  for idx in 2..=99 {
    let cand = format!("{base}_{idx}");
    if cand.len() <= 64 && !used.contains_key(&cand) {
      return cand;
    }
  }
  format!("mcp_{}", used.len() + 1)
}

fn parse_sse_or_json_rpc(raw_body: &str, expected_id: u64) -> Result<Value, String> {
  let trimmed = raw_body.trim();
  if trimmed.is_empty() {
    return Err("MCP HTTP 响应为空".to_string());
  }
  if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
    return Ok(val);
  }
  let mut candidate: Option<Value> = None;
  for line in trimmed.lines() {
    let l = line.trim();
    if let Some(data) = l.strip_prefix("data:") {
      let json_str = data.trim();
      if json_str.is_empty() || json_str == "[DONE]" {
        continue;
      }
      if let Ok(val) = serde_json::from_str::<Value>(json_str) {
        if val.get("id").and_then(|v| v.as_u64()) == Some(expected_id) {
          return Ok(val);
        }
        candidate = Some(val);
      }
    }
  }
  candidate.ok_or_else(|| "无法解析 MCP HTTP 响应 JSON".to_string())
}

fn extract_jsonrpc_result(resp: Value) -> Result<Value, String> {
  if let Some(err) = resp.get("error") {
    let msg = err
      .get("message")
      .and_then(|v| v.as_str())
      .unwrap_or("MCP server error");
    let code = err.get("code").and_then(|v| v.as_i64()).unwrap_or(-1);
    return Err(format!("MCP 错误 ({code}): {msg}"));
  }
  Ok(resp.get("result").cloned().unwrap_or(Value::Null))
}

fn parse_mcp_call_result(result: &Value) -> Result<String, String> {
  let is_error = result
    .get("isError")
    .and_then(|v| v.as_bool())
    .unwrap_or(false);
  let text = if let Some(arr) = result.get("content").and_then(|v| v.as_array()) {
    let parts: Vec<String> = arr
      .iter()
      .filter_map(|item| {
        let kind = item.get("type").and_then(|v| v.as_str()).unwrap_or("text");
        if kind == "text" {
          item.get("text").and_then(|v| v.as_str()).map(ToString::to_string)
        } else {
          Some(item.to_string())
        }
      })
      .collect();
    if !parts.is_empty() {
      parts.join("\n")
    } else {
      serde_json::to_string_pretty(result).unwrap_or_else(|_| result.to_string())
    }
  } else {
    serde_json::to_string_pretty(result).unwrap_or_else(|_| result.to_string())
  };
  if is_error {
    let trimmed = text.trim();
    Err(if trimmed.is_empty() {
      "MCP 工具执行返回错误（isError=true）".to_string()
    } else {
      trimmed.to_string()
    })
  } else {
    Ok(text)
  }
}

struct StdioMcpSession {
  child: std::process::Child,
  stdin: Option<std::process::ChildStdin>,
  line_rx: std::sync::mpsc::Receiver<Result<String, String>>,
  next_id: u64,
  cancelled: Arc<AtomicBool>,
}

impl StdioMcpSession {
  fn write_msg(stdin: &mut std::process::ChildStdin, val: &Value) -> Result<(), String> {
    let s = serde_json::to_string(val).map_err(|e| e.to_string())?;
    stdin.write_all(s.as_bytes()).map_err(|e| e.to_string())?;
    stdin.write_all(b"\n").map_err(|e| e.to_string())?;
    stdin.flush().map_err(|e| e.to_string())
  }

  fn wait_for_id(
    line_rx: &std::sync::mpsc::Receiver<Result<String, String>>,
    cancelled: &AtomicBool,
    target_id: u64,
    method: &str,
    timeout: Duration,
  ) -> Result<Value, String> {
    let deadline = std::time::Instant::now() + timeout;
    loop {
      if cancelled.load(Ordering::Relaxed) {
        return Err("MCP 操作已取消".to_string());
      }
      let now = std::time::Instant::now();
      if now >= deadline {
        return Err(format!("等待 MCP 响应超时（method={method}）"));
      }
      let slice = deadline
        .saturating_duration_since(now)
        .min(Duration::from_millis(200));
      match line_rx.recv_timeout(slice) {
        Ok(Ok(line)) => {
          let t = line.trim();
          if t.is_empty() {
            continue;
          }
          if let Ok(val) = serde_json::from_str::<Value>(t) {
            if val.get("id").and_then(|v| v.as_u64()) == Some(target_id) {
              return Ok(val);
            }
          }
        }
        Ok(Err(e)) => return Err(format!("读取 MCP 输出失败: {e}")),
        Err(std::sync::mpsc::RecvTimeoutError::Timeout) => continue,
        Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
          return Err(format!("MCP 进程已退出（method={method}）"));
        }
      }
    }
  }

  fn open(
    cfg: &McpServerConfig,
    timeout: Duration,
    cancelled: Arc<AtomicBool>,
  ) -> Result<Self, String> {
    let cmd = cfg.command.trim();
    if cmd.is_empty() {
      return Err("Stdio MCP 命令不能为空".to_string());
    }
    let mut command = Command::new(cmd);
    command
      .args(&cfg.args)
      .stdin(Stdio::piped())
      .stdout(Stdio::piped())
      .stderr(Stdio::null());
    #[cfg(windows)]
    {
      use std::os::windows::process::CommandExt;
      command.creation_flags(0x08000000);
    }
    let mut child = command
      .spawn()
      .map_err(|e| format!("启动 MCP 进程「{cmd}」失败: {e}"))?;

    let mut stdin = child
      .stdin
      .take()
      .ok_or_else(|| "无法打开 MCP 标准输入".to_string())?;
    let stdout = child
      .stdout
      .take()
      .ok_or_else(|| "无法打开 MCP 标准输出".to_string())?;

    let (line_tx, line_rx) = std::sync::mpsc::channel::<Result<String, String>>();
    std::thread::spawn(move || {
      let mut reader = BufReader::new(stdout);
      let mut line = String::new();
      loop {
        line.clear();
        match reader.read_line(&mut line) {
          Ok(0) => break,
          Ok(_) => {
            if line_tx.send(Ok(line.clone())).is_err() {
              break;
            }
          }
          Err(e) => {
            let _ = line_tx.send(Err(e.to_string()));
            break;
          }
        }
      }
    });

    let init_req = json!({
      "jsonrpc": "2.0",
      "id": 1,
      "method": "initialize",
      "params": {
        "protocolVersion": "2024-11-05",
        "capabilities": {},
        "clientInfo": { "name": "diehao", "version": env!("CARGO_PKG_VERSION") }
      }
    });
    let notify_init = json!({
      "jsonrpc": "2.0",
      "method": "notifications/initialized"
    });

    let init_res = (|| {
      Self::write_msg(&mut stdin, &init_req)
        .map_err(|e| format!("写入 MCP initialize 失败: {e}"))?;
      let init_resp = Self::wait_for_id(&line_rx, &cancelled, 1, "initialize", timeout)?;
      let _ = extract_jsonrpc_result(init_resp)?;
      Self::write_msg(&mut stdin, &notify_init)
        .map_err(|e| format!("发送 MCP initialized 失败: {e}"))?;
      Ok::<(), String>(())
    })();

    if let Err(err) = init_res {
      drop(stdin);
      let _ = child.kill();
      let _ = child.wait();
      return Err(err);
    }

    Ok(Self {
      child,
      stdin: Some(stdin),
      line_rx,
      next_id: 2,
      cancelled,
    })
  }

  fn request(&mut self, method: &str, params: Value, timeout: Duration) -> Result<Value, String> {
    let req_id = self.next_id;
    self.next_id = self.next_id.saturating_add(1);
    let req = json!({
      "jsonrpc": "2.0",
      "id": req_id,
      "method": method,
      "params": params,
    });
    let stdin = self
      .stdin
      .as_mut()
      .ok_or_else(|| "MCP 标准输入已关闭".to_string())?;
    Self::write_msg(stdin, &req).map_err(|e| format!("发送 MCP {method} 失败: {e}"))?;
    let resp = Self::wait_for_id(&self.line_rx, &self.cancelled, req_id, method, timeout)?;
    extract_jsonrpc_result(resp)
  }
}

impl Drop for StdioMcpSession {
  fn drop(&mut self) {
    self.cancelled.store(true, Ordering::Relaxed);
    drop(self.stdin.take());
    let _ = self.child.kill();
    let _ = self.child.wait();
  }
}

fn stdio_jsonrpc_exchange(
  cfg: &McpServerConfig,
  method: &str,
  params: Value,
  timeout: Duration,
) -> Result<Value, String> {
  let cancelled = Arc::new(AtomicBool::new(false));
  let mut session = StdioMcpSession::open(cfg, timeout, cancelled)?;
  session.request(method, params, timeout)
}

async fn http_initialize_session(
  client: &reqwest::Client,
  cfg: &McpServerConfig,
  url: &str,
) -> Result<Option<String>, String> {
  let build_req = |rpc_body: Value, session_id: Option<&str>| {
    let mut req = client
      .post(url)
      .header(reqwest::header::CONTENT_TYPE, "application/json")
      .header(reqwest::header::ACCEPT, "application/json, text/event-stream");
    if !cfg.bearer_token.trim().is_empty() {
      req = req.bearer_auth(cfg.bearer_token.trim());
    }
    if let Some(sid) = session_id {
      if !sid.is_empty() {
        req = req.header("Mcp-Session-Id", sid);
      }
    }
    req.json(&rpc_body)
  };

  let init_resp = build_req(
    json!({
      "jsonrpc": "2.0",
      "id": 1,
      "method": "initialize",
      "params": {
        "protocolVersion": "2024-11-05",
        "capabilities": {},
        "clientInfo": { "name": "diehao", "version": env!("CARGO_PKG_VERSION") }
      }
    }),
    None,
  )
  .send()
  .await
  .map_err(|e| format!("初始化 MCP HTTP 会话失败: {e}"))?;
  let init_status = init_resp.status();
  let session_id = init_resp
    .headers()
    .get("mcp-session-id")
    .and_then(|v| v.to_str().ok())
    .map(|s| s.trim().to_string())
    .filter(|s| !s.is_empty());
  if !init_status.is_success() {
    let err_body = init_resp.text().await.unwrap_or_default();
    return Err(format!("MCP HTTP initialize {init_status}: {err_body}"));
  }
  let _ = build_req(
    json!({
      "jsonrpc": "2.0",
      "method": "notifications/initialized",
      "params": {}
    }),
    session_id.as_deref(),
  )
  .send()
  .await;
  Ok(session_id)
}

async fn http_send_rpc(
  client: &reqwest::Client,
  cfg: &McpServerConfig,
  url: &str,
  session_id: Option<&str>,
  method: &str,
  params: Value,
) -> Result<Value, (u16, String)> {
  let mut req = client
    .post(url)
    .header(reqwest::header::CONTENT_TYPE, "application/json")
    .header(reqwest::header::ACCEPT, "application/json, text/event-stream");
  if !cfg.bearer_token.trim().is_empty() {
    req = req.bearer_auth(cfg.bearer_token.trim());
  }
  if let Some(sid) = session_id {
    if !sid.is_empty() {
      req = req.header("Mcp-Session-Id", sid);
    }
  }
  let resp = req
    .json(&json!({
      "jsonrpc": "2.0",
      "id": 2,
      "method": method,
      "params": params
    }))
    .send()
    .await
    .map_err(|e| (0u16, format!("请求 MCP HTTP 服务失败: {e}")))?;

  let status = resp.status();
  let text = resp
    .text()
    .await
    .map_err(|e| (0u16, format!("读取 MCP HTTP 响应失败: {e}")))?;
  if !status.is_success() {
    return Err((status.as_u16(), format!("MCP HTTP {status}: {text}")));
  }
  let parsed = parse_sse_or_json_rpc(&text, 2).map_err(|e| (0u16, e))?;
  extract_jsonrpc_result(parsed).map_err(|e| (0u16, e))
}

async fn http_jsonrpc_exchange(
  cfg: &McpServerConfig,
  method: &str,
  params: Value,
  timeout: Duration,
) -> Result<Value, String> {
  let url = cfg.url.trim();
  if url.is_empty() {
    return Err("HTTP MCP URL 不能为空".to_string());
  }
  if is_self_local_mcp_url(url) {
    return Err(
      "不能将叠号本地 MCP 服务回环接入外部 MCP 扩展（会引发自环递归确认循环）".to_string(),
    );
  }
  let client = crate::platform::new_reqwest_client_builder()
    .connect_timeout(Duration::from_secs(8))
    .timeout(timeout)
    .build()
    .map_err(|e| format!("初始化 HTTP MCP 客户端失败: {e}"))?;

  let session_id = http_initialize_session(&client, cfg, url).await?;
  http_send_rpc(&client, cfg, url, session_id.as_deref(), method, params)
    .await
    .map_err(|(_, msg)| msg)
}

async fn mcp_jsonrpc_call(
  cfg: &McpServerConfig,
  method: &str,
  params: Value,
  timeout: Duration,
) -> Result<Value, String> {
  match cfg.transport {
    McpTransportKind::Stdio => {
      let cfg_owned = cfg.clone();
      let m_owned = method.to_string();
      tokio::task::spawn_blocking(move || {
        stdio_jsonrpc_exchange(&cfg_owned, &m_owned, params, timeout)
      })
      .await
      .map_err(|e| format!("Stdio MCP 执行异常: {e}"))?
    }
    McpTransportKind::Http => http_jsonrpc_exchange(cfg, method, params, timeout).await,
  }
}

fn extract_raw_tools(result: &Value) -> Vec<(String, String, Value)> {
  result
    .get("tools")
    .and_then(|v| v.as_array())
    .cloned()
    .unwrap_or_default()
    .into_iter()
    .filter_map(|t| {
      let name = t.get("name").and_then(|v| v.as_str())?.trim().to_string();
      if name.is_empty() {
        return None;
      }
      let desc = t
        .get("description")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
      let schema = sanitize_mcp_input_schema(
        t.get("inputSchema")
          .cloned()
          .unwrap_or_else(|| json!({ "type": "object", "properties": {} })),
      );
      Some((name, desc, schema))
    })
    .collect()
}

pub async fn list_server_tools(cfg: &McpServerConfig) -> Result<Vec<McpDiscoveredToolInfo>, String> {
  let result = mcp_jsonrpc_call(cfg, "tools/list", json!({}), MCP_DISCOVER_TIMEOUT).await?;
  Ok(
    extract_raw_tools(&result)
      .into_iter()
      .map(|(name, description, _)| McpDiscoveredToolInfo { name, description })
      .collect(),
  )
}

#[cfg(desktop)]
pub struct McpClientPool {
  stdio_sessions: tokio::sync::Mutex<HashMap<String, Arc<tokio::sync::Mutex<StdioMcpSession>>>>,
  stdio_cancel_flags: StdMutex<Vec<Arc<AtomicBool>>>,
  http_sessions: tokio::sync::Mutex<HashMap<String, String>>,
}

#[cfg(desktop)]
impl Drop for McpClientPool {
  fn drop(&mut self) {
    if let Ok(flags) = self.stdio_cancel_flags.lock() {
      for flag in flags.iter() {
        flag.store(true, Ordering::Relaxed);
      }
    }
  }
}

#[cfg(desktop)]
impl McpClientPool {
  pub fn new() -> Self {
    Self {
      stdio_sessions: tokio::sync::Mutex::new(HashMap::new()),
      stdio_cancel_flags: StdMutex::new(Vec::new()),
      http_sessions: tokio::sync::Mutex::new(HashMap::new()),
    }
  }

  fn track_cancel_flag(&self, flag: Arc<AtomicBool>) {
    if let Ok(mut flags) = self.stdio_cancel_flags.lock() {
      flags.push(flag);
    }
  }

  async fn open_and_store_stdio_session(
    &self,
    cfg: &McpServerConfig,
  ) -> Result<Arc<tokio::sync::Mutex<StdioMcpSession>>, String> {
    let cancel_flag = Arc::new(AtomicBool::new(false));
    self.track_cancel_flag(Arc::clone(&cancel_flag));
    let cfg_owned = cfg.clone();
    let session = tokio::task::spawn_blocking(move || {
      StdioMcpSession::open(&cfg_owned, MCP_DISCOVER_TIMEOUT, cancel_flag)
    })
    .await
    .map_err(|e| format!("启动 MCP「{}」异常: {e}", cfg.name))??;
    let arc = Arc::new(tokio::sync::Mutex::new(session));
    self
      .stdio_sessions
      .lock()
      .await
      .insert(cfg.id.clone(), Arc::clone(&arc));
    Ok(arc)
  }

  async fn discover_single_server(
    &self,
    srv: &McpServerConfig,
  ) -> Result<Vec<(String, String, Value)>, String> {
    match srv.transport {
      McpTransportKind::Stdio => {
        let session_arc = self.open_and_store_stdio_session(srv).await?;
        let mut guard = session_arc.lock_owned().await;
        let res = tokio::task::spawn_blocking(move || {
          guard.request("tools/list", json!({}), MCP_DISCOVER_TIMEOUT)
        })
        .await
        .map_err(|e| format!("读取 MCP「{}」工具列表异常: {e}", srv.name))?;
        match res {
          Ok(val) => Ok(extract_raw_tools(&val)),
          Err(err) => {
            self.stdio_sessions.lock().await.remove(&srv.id);
            Err(err)
          }
        }
      }
      McpTransportKind::Http => {
        let url = srv.url.trim();
        if url.is_empty() {
          return Err("HTTP MCP URL 不能为空".to_string());
        }
        if is_self_local_mcp_url(url) {
          return Err("已阻止连接叠号本地 MCP 回环地址（防止自环递归确认循环）".to_string());
        }
        let client = crate::platform::new_reqwest_client_builder()
          .connect_timeout(Duration::from_secs(8))
          .timeout(MCP_HTTP_DISCOVER_TIMEOUT)
          .build()
          .map_err(|e| format!("初始化 HTTP MCP 客户端失败: {e}"))?;
        let session_id = http_initialize_session(&client, srv, url).await?;
        if let Some(ref sid) = session_id {
          self.http_sessions.lock().await.insert(srv.id.clone(), sid.clone());
        }
        let val = http_send_rpc(
          &client,
          srv,
          url,
          session_id.as_deref(),
          "tools/list",
          json!({}),
        )
        .await
        .map_err(|(_, msg)| msg)?;
        Ok(extract_raw_tools(&val))
      }
    }
  }

  pub async fn discover_enabled_tools(
    &self,
    servers: &[McpServerConfig],
  ) -> (Vec<Value>, HashMap<String, DiscoveredMcpBinding>, Vec<String>) {
    let enabled: Vec<McpServerConfig> = servers.iter().filter(|s| s.enabled).cloned().collect();
    if enabled.is_empty() {
      return (Vec::new(), HashMap::new(), Vec::new());
    }
    let futs = enabled.into_iter().map(|srv| async move {
      let res = self.discover_single_server(&srv).await;
      (srv, res)
    });
    let results = futures_util::future::join_all(futs).await;
    let mut schemas = Vec::new();
    let mut map: HashMap<String, DiscoveredMcpBinding> = HashMap::new();
    let mut warnings = Vec::new();
    for (srv, res) in results {
      let tools = match res {
        Ok(t) => t,
        Err(err) => {
          warnings.push(format!("{}：{}", srv.name, err));
          continue;
        }
      };
      for (remote_name, description, input_schema) in tools {
        let exposed_name = build_namespaced_tool_name(&srv.id, &remote_name, &mut map);
        let safe_desc = if description.trim().is_empty() {
          format!("[MCP:{}] {}", srv.name, remote_name)
        } else {
          format!("[MCP:{}] {}", srv.name, description.trim())
        };
        let binding = DiscoveredMcpBinding {
          server: srv.clone(),
          remote_name,
        };
        schemas.push(json!({
          "type": "function",
          "function": {
            "name": exposed_name,
            "description": safe_desc,
            "parameters": input_schema,
          }
        }));
        map.insert(exposed_name, binding);
      }
    }
    (schemas, map, warnings)
  }

  pub async fn call_tool(
    &self,
    binding: &DiscoveredMcpBinding,
    arguments: Value,
  ) -> Result<String, String> {
    let params = json!({
      "name": binding.remote_name,
      "arguments": arguments,
    });
    let result = match binding.server.transport {
      McpTransportKind::Stdio => {
        let existing = self
          .stdio_sessions
          .lock()
          .await
          .get(&binding.server.id)
          .cloned();
        let session_arc = match existing {
          Some(s) => s,
          None => self.open_and_store_stdio_session(&binding.server).await?,
        };
        let mut guard = session_arc.lock_owned().await;
        let res = tokio::task::spawn_blocking(move || {
          guard.request("tools/call", params, MCP_CALL_TIMEOUT)
        })
        .await
        .map_err(|e| format!("Stdio MCP 执行异常: {e}"))?;
        if res.is_err() {
          self.stdio_sessions.lock().await.remove(&binding.server.id);
        }
        res?
      }
      McpTransportKind::Http => {
        let url = binding.server.url.trim();
        if url.is_empty() {
          return Err("HTTP MCP URL 不能为空".to_string());
        }
        if is_self_local_mcp_url(url) {
          return Err("禁止通过外部 MCP 客户端调用叠号本地 MCP 回环地址（已阻止自环递归）".to_string());
        }
        let client = crate::platform::new_reqwest_client_builder()
          .connect_timeout(Duration::from_secs(8))
          .timeout(MCP_CALL_TIMEOUT)
          .build()
          .map_err(|e| format!("初始化 HTTP MCP 客户端失败: {e}"))?;
        let mut sid = self.http_sessions.lock().await.get(&binding.server.id).cloned();
        if sid.is_none() {
          sid = http_initialize_session(&client, &binding.server, url).await?;
          if let Some(ref s) = sid {
            self
              .http_sessions
              .lock()
              .await
              .insert(binding.server.id.clone(), s.clone());
          }
        }
        match http_send_rpc(
          &client,
          &binding.server,
          url,
          sid.as_deref(),
          "tools/call",
          params.clone(),
        )
        .await
        {
          Ok(val) => val,
          // 仅在携带 Mcp-Session-Id 且服务端返回 404（会话过期）时重建会话重放，避免 400 或无会话时重复触发非幂等写操作
          Err((code, msg)) if code == 404 && sid.is_some() => {
            let new_sid = http_initialize_session(&client, &binding.server, url).await?;
            if let Some(ref s) = new_sid {
              self
                .http_sessions
                .lock()
                .await
                .insert(binding.server.id.clone(), s.clone());
            } else {
              self.http_sessions.lock().await.remove(&binding.server.id);
            }
            http_send_rpc(
              &client,
              &binding.server,
              url,
              new_sid.as_deref(),
              "tools/call",
              params,
            )
            .await
            .map_err(|(_, e)| if e.is_empty() { msg } else { e })?
          }
          Err((_, msg)) => return Err(msg),
        }
      }
    };
    parse_mcp_call_result(&result)
  }
}

pub fn build_openai_tool_schemas_with_mcp(
  base_schemas: &[Value],
  mcp_schemas: &[Value],
) -> Vec<Value> {
  let studio_schemas: Vec<Value> = diehao_studio_tools_to_mcp_list()
    .into_iter()
    .map(|t| {
      json!({
        "type": "function",
        "function": {
          "name": t["name"],
          "description": t["description"],
          "parameters": t["inputSchema"],
        }
      })
    })
    .collect();
  let mut combined = Vec::with_capacity(base_schemas.len() + mcp_schemas.len() + studio_schemas.len());
  combined.extend_from_slice(base_schemas);
  combined.extend_from_slice(mcp_schemas);
  combined.extend(studio_schemas);
  combined
}

pub const LOCAL_MCP_ALLOWED_DESKTOP_TOOLS: &[&str] = &[
  "desktop_ui_tree",
  "desktop_screenshot",
  "desktop_mouse",
  "desktop_keyboard",
  "desktop_clipboard",
  "desktop_open",
  "desktop_file",
  "desktop_shell",
  "desktop_browser",
];

pub fn is_local_mcp_desktop_tool(name: &str) -> bool {
  LOCAL_MCP_ALLOWED_DESKTOP_TOOLS.contains(&name)
}

pub fn desktop_tools_to_mcp_list() -> Vec<Value> {
  desktop_tool_schemas()
    .into_iter()
    .filter_map(|item| {
      let fn_obj = item.get("function")?;
      let name = fn_obj.get("name")?.as_str()?;
      if !is_local_mcp_desktop_tool(name) {
        return None;
      }
      let description = fn_obj.get("description").and_then(|v| v.as_str()).unwrap_or("");
      let input_schema = fn_obj
        .get("parameters")
        .cloned()
        .unwrap_or_else(|| json!({ "type": "object", "properties": {} }));
      Some(json!({
        "name": name,
        "description": description,
        "inputSchema": input_schema,
      }))
    })
    .collect()
}

#[derive(Debug, Clone)]
struct LocalMcpTaskRecord {
  task_id: String,
  kind: String,
  provider_id: String,
  account_uuid: String,
  account_alias: String,
  group_id: String,
  user_msg_id: String,
  assistant_msg_id: String,
  created_at_ms: u64,
}

type LocalMcpTaskMap = Arc<tokio::sync::Mutex<HashMap<String, LocalMcpTaskRecord>>>;

pub fn is_studio_mcp_tool(name: &str) -> bool {
  #[cfg(has_local_extensions)]
  {
    matches!(
      name,
      "diehao_studio_list_projects"
        | "diehao_studio_create_workflow"
        | "diehao_studio_run_workflow"
        | "diehao_studio_get_status"
    )
  }
  #[cfg(not(has_local_extensions))]
  {
    let _ = name;
    false
  }
}

pub fn diehao_studio_tools_to_mcp_list() -> Vec<Value> {
  #[cfg(not(has_local_extensions))]
  {
    Vec::new()
  }
  #[cfg(has_local_extensions)]
  {
    vec![
    json!({
      "name": "diehao_studio_list_projects",
      "description": "列出叠号创意工作台（Studio）的无限画布项目与能力池。",
      "inputSchema": { "type": "object", "properties": {} }
    }),
    json!({
      "name": "diehao_studio_create_workflow",
      "description": "在叠号创意工作台（无限画布）自动创建多节点工作流并自动排版连线，可选自动运行。节点类型支持 text/asset/ai_write/ai_image/pick_image/ai_video/export。",
      "inputSchema": {
        "type": "object",
        "properties": {
          "name": { "type": "string", "description": "工作流项目名称。" },
          "nodes": {
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "key": { "type": "string" },
                "kind": { "type": "string" },
                "title": { "type": "string" },
                "prompt": { "type": "string" },
                "image_path": { "type": "string", "description": "可选，本地参考图绝对路径。" },
                "duration_secs": { "type": "number", "description": "可选，视频时长（1~600 秒）。" },
                "aspect_ratio": { "type": "string", "description": "可选，如 16:9 / 9:16 / 1:1。" },
                "candidate_count": { "type": "number" },
                "provider_id": { "type": "string" },
                "account_uuid": { "type": "string" },
                "pool_id": { "type": "string" }
              },
              "required": ["kind"]
            }
          },
          "edges": {
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "from": { "type": "string" },
                "to": { "type": "string" },
                "from_port": { "type": "string" },
                "to_port": { "type": "string" }
              },
              "required": ["from", "to"]
            }
          },
          "auto_run": { "type": "boolean", "description": "可选，创建后是否立即启动运行。" }
        },
        "required": ["nodes"]
      }
    }),
    json!({
      "name": "diehao_studio_run_workflow",
      "description": "启动指定的创意工作台画布项目运行。",
      "inputSchema": {
        "type": "object",
        "properties": {
          "project_id": { "type": "string" },
          "target_node_id": { "type": "string" },
          "scope": { "type": "string", "description": "full_canvas / single_node / downstream" }
        },
        "required": ["project_id"]
      }
    }),
    json!({
      "name": "diehao_studio_get_status",
      "description": "查询指定创意工作台画布项目的节点状态与已完成产物的本地文件路径。",
      "inputSchema": {
        "type": "object",
        "properties": {
          "project_id": { "type": "string" }
        },
        "required": ["project_id"]
      }
    }),
  ]
  }
}

pub fn diehao_tools_to_mcp_list() -> Vec<Value> {
  let mut list = vec![
    json!({
      "name": "diehao_list_accounts",
      "description": "查询叠号中已登录的 AI 账号列表、在线状态、剩余额度与支持能力（严格脱敏，不包含 Cookie、Token 或代理凭证）。",
      "inputSchema": {
        "type": "object",
        "properties": {
          "provider_id": { "type": "string", "description": "可选，按平台筛选（如 muse、hark、cue、xiaodou、dot、external）。" },
          "only_online": { "type": "boolean", "description": "可选，为 true 时仅返回在线（未登出）账号。" }
        }
      }
    }),
    json!({
      "name": "diehao_ask_account",
      "description": "调用叠号中的指定 AI 账号（或按平台自动优选在线且额度充足的账号）发送消息并等待回复。支持传入本地附件路径（参考图/文档）。",
      "inputSchema": {
        "type": "object",
        "properties": {
          "prompt": { "type": "string", "description": "要发送给 AI 账号的提示词或任务描述。" },
          "account_uuid": { "type": "string", "description": "可选，精确指定账号 UUID。" },
          "alias": { "type": "string", "description": "可选，按账号别名/昵称匹配。" },
          "provider_id": { "type": "string", "description": "可选，指定平台（如 muse、hark、cue、xiaodou、dot、external）。未指定账号时自动选最优在线账号。" },
          "attachment_paths": {
            "type": "array",
            "items": { "type": "string" },
            "description": "可选，本地附件文件绝对路径列表（最多 6 个，单文件不超过 50MB）。"
          },
          "wait_timeout_secs": { "type": "number", "description": "可选，同步等待回复的超时秒数（默认 90，范围 5~600）。" }
        },
        "required": ["prompt"]
      }
    }),
    json!({
      "name": "diehao_start_task",
      "description": "异步提交耗时任务（如生图、图生视频）到叠号指定账号，立即返回 task_id，后续可用 diehao_get_task 轮询进度与本地成片路径。",
      "inputSchema": {
        "type": "object",
        "properties": {
          "prompt": { "type": "string", "description": "任务提示词。" },
          "account_uuid": { "type": "string", "description": "可选，精确指定账号 UUID。" },
          "alias": { "type": "string", "description": "可选，按账号别名匹配。" },
          "provider_id": { "type": "string", "description": "可选，指定平台，自动选最优在线账号。" },
          "attachment_paths": {
            "type": "array",
            "items": { "type": "string" },
            "description": "可选，本地附件文件绝对路径列表（最多 6 个）。"
          }
        },
        "required": ["prompt"]
      }
    }),
    json!({
      "name": "diehao_get_task",
      "description": "根据 task_id 查询通过 diehao_start_task / diehao_ask_account / diehao_send_group 提交的任务状态、文本回复与已缓存媒体的绝对路径。",
      "inputSchema": {
        "type": "object",
        "properties": {
          "task_id": { "type": "string", "description": "任务 ID。" }
        },
        "required": ["task_id"]
      }
    }),
    json!({
      "name": "diehao_list_groups",
      "description": "列出叠号中的多 Agent 群聊及其脱敏成员信息。",
      "inputSchema": {
        "type": "object",
        "properties": {}
      }
    }),
    json!({
      "name": "diehao_send_group",
      "description": "向叠号多 Agent 群聊发送消息并触发群内成员协作回复。wait_timeout_secs=0 时立即异步返回 task_id。",
      "inputSchema": {
        "type": "object",
        "properties": {
          "content": { "type": "string", "description": "发送给群聊的消息内容。" },
          "group_id": { "type": "string", "description": "可选，群聊 ID。" },
          "group_name": { "type": "string", "description": "可选，按群聊名称匹配。" },
          "attachment_paths": {
            "type": "array",
            "items": { "type": "string" },
            "description": "可选，本地附件文件绝对路径列表（最多 6 个）。"
          },
          "wait_timeout_secs": { "type": "number", "description": "可选，等待群聊回复的超时秒数（默认 90，范围 0~600；0 表示异步返回 task_id）。" }
        },
        "required": ["content"]
      }
    }),
    json!({
      "name": "diehao_list_notes",
      "description": "搜索或列出叠号笔记本中允许 AI 读取的公开笔记条目（受「允许 AI 读写笔记本」开关与可见范围控制，仅返回对当前通道可见的笔记）。",
      "inputSchema": {
        "type": "object",
        "properties": {
          "query": { "type": "string", "description": "可选，关键词过滤（匹配标题、内容、标签）。" },
          "limit": { "type": "number", "description": "可选，返回数量上限（默认 20，最大 100）。" }
        }
      }
    }),
    json!({
      "name": "diehao_upsert_note",
      "description": "新建或更新叠号笔记本中的一条笔记（可用于跨 Agent 共享记忆与上下文）。",
      "inputSchema": {
        "type": "object",
        "properties": {
          "id": { "type": "string", "description": "可选，指定要更新的笔记 ID；为空则新建。" },
          "title": { "type": "string", "description": "笔记标题。" },
          "content": { "type": "string", "description": "笔记正文（支持 Markdown）。" },
          "tags": {
            "type": "array",
            "items": { "type": "string" },
            "description": "可选，标签列表。"
          },
          "pinned": { "type": "boolean", "description": "可选，是否置顶。" }
        },
        "required": ["title", "content"]
      }
    }),
  ];
  list.extend(diehao_studio_tools_to_mcp_list());
  list
}

pub fn rainbow_core_mcp_tools_to_mcp_list() -> Vec<Value> {
  vec![
    json!({
      "name": "list_accounts",
      "description": "列出 Rainbow 本地已管理的 AI 账号、平台、在线状态、分组、热池状态与脱敏额度摘要（不包含 Cookie、Token 或代理凭证）。",
      "annotations": { "readOnlyHint": true, "destructiveHint": false },
      "inputSchema": {
        "type": "object",
        "properties": {
          "provider_id": { "type": "string", "description": "可选，按平台筛选（如 muse、hark、cue、xiaodou、dot、gemini、api、cli、external）。" },
          "only_online": { "type": "boolean", "description": "可选，为 true 时仅返回未登出账号。" }
        }
      }
    }),
    json!({
      "name": "get_quota",
      "description": "查询指定账号或全部账号的额度详情（已用/剩余百分比、套餐配额明细与视频冷却状态，严格脱敏）。",
      "annotations": { "readOnlyHint": true, "destructiveHint": false },
      "inputSchema": {
        "type": "object",
        "properties": {
          "account_uuid": { "type": "string", "description": "可选，精确指定账号 UUID。" },
          "alias": { "type": "string", "description": "可选，按账号别名匹配。" },
          "provider_id": { "type": "string", "description": "可选，按平台筛选。" },
          "only_low_or_limited": { "type": "boolean", "description": "可选，为 true 时仅返回低额（剩余 <=15% / 已用 >=85%）或已限额/冷却账号。" }
        }
      }
    }),
    json!({
      "name": "account_health",
      "description": "诊断账号健康度：登录态、Cookie 有效期状态、页面错误、热池/活跃状态、限额冷却及可选代理健康测速（不包含敏感凭证）。",
      "annotations": { "readOnlyHint": true, "destructiveHint": false },
      "inputSchema": {
        "type": "object",
        "properties": {
          "account_uuid": { "type": "string", "description": "可选，精确指定账号 UUID。" },
          "alias": { "type": "string", "description": "可选，按账号别名匹配。" },
          "provider_id": { "type": "string", "description": "可选，按平台筛选。" },
          "only_issues": { "type": "boolean", "description": "可选，为 true 时仅返回存在告警、错误或离线的账号。" },
          "check_proxy": { "type": "boolean", "description": "可选，为 true 时主动探测匹配平台账号的代理连通性与延迟。" }
        }
      }
    }),
    json!({
      "name": "open_account",
      "description": "【写操作·需确认】在 Rainbow 桌面客户端中切换并打开指定账号（含自定义站点与外部 API/CLI 成员）会话窗口。",
      "annotations": { "readOnlyHint": false, "destructiveHint": false },
      "inputSchema": {
        "type": "object",
        "properties": {
          "account_uuid": { "type": "string", "description": "可选，精确指定账号或外部成员 UUID。" },
          "alias": { "type": "string", "description": "可选，按账号别名或外部成员名称匹配。" },
          "provider_id": { "type": "string", "description": "可选，按平台匹配（如 muse、hark、cue、xiaodou、dot、gemini、api、cli、external 或自定义站点 ID）。" },
          "focus_window": { "type": "boolean", "description": "可选，是否将 Rainbow 主窗口前置聚焦（默认 true）。" }
        }
      }
    }),
    json!({
      "name": "send_message",
      "description": "【写操作·需确认】向指定 AI 账号（或自动优选账号）发送消息并等待回复；wait_timeout_secs=0 可异步返回 task_id。",
      "annotations": { "readOnlyHint": false, "destructiveHint": false },
      "inputSchema": {
        "type": "object",
        "properties": {
          "content": { "type": "string", "description": "要发送的消息正文（与 prompt 二选一必填）。" },
          "prompt": { "type": "string", "description": "可选别名，同 content。" },
          "account_uuid": { "type": "string", "description": "可选，精确指定账号 UUID。" },
          "alias": { "type": "string", "description": "可选，按账号别名匹配。" },
          "provider_id": { "type": "string", "description": "可选，指定平台（如 muse、hark、cue、xiaodou、dot、gemini、external）。" },
          "attachment_paths": {
            "type": "array",
            "items": { "type": "string" },
            "description": "可选，本地附件文件绝对路径列表（最多 6 个，单文件不超过 50MB）。"
          },
          "wait_timeout_secs": { "type": "number", "description": "可选，同步等待回复的超时秒数（默认 90，0 表示异步返回 task_id，最大 600）。" }
        }
      }
    }),
    json!({
      "name": "broadcast",
      "description": "【高影响写操作·需确认】向多个已登录协议账号及外部 API/CLI 成员一键群发同一条消息，返回每个账号的提交状态与 task_id。",
      "annotations": { "readOnlyHint": false, "destructiveHint": true },
      "inputSchema": {
        "type": "object",
        "properties": {
          "content": { "type": "string", "description": "群发消息正文（与 prompt 二选一必填）。" },
          "prompt": { "type": "string", "description": "可选别名，同 content。" },
          "targets": {
            "type": "array",
            "items": { "type": "string" },
            "description": "可选，目标账号列表（支持 account_uuid、provider_id:uuid 或账号/外部成员别名）；留空时默认全部符合条件的已登录协议账号与外部 API/CLI 成员。"
          },
          "provider_id": { "type": "string", "description": "可选，按平台限定群发范围（支持 api、cli、external）。" },
          "only_online": { "type": "boolean", "description": "可选，仅群发已登录认证（Authenticated）协议账号（默认 true）。" },
          "attachment_paths": {
            "type": "array",
            "items": { "type": "string" },
            "description": "可选，本地附件文件绝对路径列表（最多 6 个）。"
          }
        }
      }
    }),
  ]
}

pub fn is_rainbow_core_mcp_tool(name: &str) -> bool {
  matches!(
    name,
    "list_accounts"
      | "get_quota"
      | "account_health"
      | "open_account"
      | "send_message"
      | "broadcast"
  )
}

pub fn is_known_diehao_mcp_tool(name: &str) -> bool {
  matches!(
    name,
    "diehao_list_accounts"
      | "diehao_ask_account"
      | "diehao_start_task"
      | "diehao_get_task"
      | "diehao_list_groups"
      | "diehao_send_group"
      | "diehao_list_notes"
      | "diehao_upsert_note"
  ) || is_studio_mcp_tool(name)
}

pub fn is_mcp_write_tool(name: &str) -> bool {
  matches!(
    name,
    "open_account"
      | "send_message"
      | "broadcast"
      | "diehao_ask_account"
      | "diehao_start_task"
      | "diehao_send_group"
      | "diehao_upsert_note"
  ) || (is_studio_mcp_tool(name)
    && matches!(name, "diehao_studio_create_workflow" | "diehao_studio_run_workflow"))
}

fn now_epoch_ms() -> u64 {
  SystemTime::now()
    .duration_since(UNIX_EPOCH)
    .map(|d| d.as_millis() as u64)
    .unwrap_or(0)
}

fn account_capabilities_for_provider(pid: &str) -> Vec<&'static str> {
  match pid {
    "muse" => vec!["text", "image_gen", "video_gen", "attachment"],
    "hark" => vec!["text", "image_gen", "attachment"],
    "cue" => vec!["text", "attachment"],
    "xiaodou" => vec!["text", "image_gen", "attachment"],
    "dot" => vec!["text", "image_gen", "attachment"],
    "gemini" => vec!["text", "image_gen", "attachment"],
    "external" => vec!["text", "attachment"],
    _ => vec!["text"],
  }
}

fn supports_direct_chat_provider(pid: &str) -> bool {
  matches!(
    pid,
    "muse" | "hark" | "cue" | "xiaodou" | "dot" | "gemini" | "external"
  )
}

fn clip_preview_text(raw: &str, max_chars: usize) -> String {
  let flat = raw.split_whitespace().collect::<Vec<_>>().join(" ");
  if flat.chars().count() > max_chars {
    format!("{}…", flat.chars().take(max_chars).collect::<String>())
  } else {
    flat
  }
}

fn account_matches_filters(
  acc: &AccountRecord,
  account_uuid: Option<&str>,
  alias: Option<&str>,
  provider_id: Option<&str>,
) -> bool {
  if let Some(uid) = account_uuid.map(str::trim).filter(|s| !s.is_empty()) {
    if !acc.uuid.eq_ignore_ascii_case(uid) {
      return false;
    }
  }
  if let Some(pid) = provider_id.map(str::trim).filter(|s| !s.is_empty()) {
    if !acc.provider_id.as_str().eq_ignore_ascii_case(pid) {
      return false;
    }
  }
  if let Some(name) = alias.map(str::trim).filter(|s| !s.is_empty()) {
    let lower = name.to_lowercase();
    if !acc.alias.to_lowercase().contains(&lower) {
      return false;
    }
  }
  true
}

struct McpQuotaMetrics {
  eval: crate::session_manager::AccountQuotaEval,
  video_cooldown_active: bool,
  used_pct: Option<u8>,
  remaining_pct: Option<u8>,
  quota_status: &'static str,
}

fn derive_mcp_quota_metrics(acc: &AccountRecord, now_ms: u64) -> McpQuotaMetrics {
  let eval = crate::session_manager::evaluate_account_quota(acc);
  let video_cooldown_active = acc
    .video_quota_cooldown_until_ms
    .is_some_and(|until| until > now_ms);
  let has_quota_info = acc.quota_detail.is_some()
    || acc.quota_percent.is_some()
    || acc
      .quota_text
      .as_deref()
      .is_some_and(|s| !s.trim().is_empty());

  let detail_has_numeric = acc.quota_detail.as_ref().is_some_and(|d| {
    let extra_is_cap = d.extra_label.as_deref().is_some_and(|lbl| {
      let lower = lbl.to_ascii_lowercase();
      lbl.contains('月')
        || lbl.contains('周')
        || lower.contains("monthly")
        || lower.contains("weekly")
    });
    if extra_is_cap {
      d.plan_used_percent.is_some() || d.extra_used_percent.is_some()
    } else {
      let plan_depleted_like = d.plan_used_percent.is_some_and(|p| p >= 100)
        || d.plan_value.contains("用尽")
        || d.plan_value.contains("耗尽")
        || d.plan_value.contains("已限额")
        || d.plan_value.contains("DEPLETED");
      if plan_depleted_like {
        d.extra_used_percent.is_some()
      } else {
        d.plan_used_percent.is_some()
      }
    }
  });

  // AccountRecord.quota_percent 全仓权威语义为「剩余百分比」（100=满额，0=用尽）
  let used_pct = if eval.depleted {
    Some(100)
  } else if detail_has_numeric {
    Some(eval.effective_used_pct.min(100))
  } else {
    acc
      .quota_percent
      .map(|rem| 100u8.saturating_sub(rem.min(100)))
  };
  let remaining_pct = used_pct.map(|u| 100u8.saturating_sub(u.min(100)));

  let quota_status = if video_cooldown_active || eval.depleted {
    "limited"
  } else if !eval.sticky_ok {
    "low"
  } else if has_quota_info {
    "healthy"
  } else {
    "unknown"
  };

  McpQuotaMetrics {
    eval,
    video_cooldown_active,
    used_pct,
    remaining_pct,
    quota_status,
  }
}

pub fn build_account_quota_json(acc: &AccountRecord, provider_name: &str, now_ms: u64) -> Value {
  let auth_state = match acc.auth_state {
    AuthState::Authenticated => "logged_in",
    AuthState::LoggedOut => "logged_out",
    AuthState::Unknown => "unknown",
  };
  let metrics = derive_mcp_quota_metrics(acc, now_ms);
  let quota_detail = acc
    .quota_detail
    .as_ref()
    .map(|d| serde_json::to_value(d).unwrap_or(Value::Null));
  json!({
    "provider_id": acc.provider_id.as_str(),
    "provider_name": provider_name,
    "account_uuid": acc.uuid,
    "alias": acc.alias,
    "group_name": acc.group_name,
    "auth_state": auth_state,
    "quota_status": metrics.quota_status,
    "quota_text": acc.quota_text.clone().unwrap_or_default(),
    "quota_used_percent": metrics.used_pct,
    "quota_remaining_percent": metrics.remaining_pct,
    "quota_detail": quota_detail,
    "video_quota_cooldown_until_ms": acc.video_quota_cooldown_until_ms,
    "video_cooldown_active": metrics.video_cooldown_active,
  })
}

pub fn build_account_health_json(
  acc: &AccountRecord,
  provider_name: &str,
  now_ms: u64,
  is_active: bool,
  is_warm: bool,
  account_error: Option<&crate::session_manager::AccountPageError>,
  proxy_pool_name: Option<&str>,
  proxy_health: Option<&crate::session_manager::AccountProxyHealthResult>,
) -> Value {
  let auth_state = match acc.auth_state {
    AuthState::Authenticated => "logged_in",
    AuthState::LoggedOut => "logged_out",
    AuthState::Unknown => "unknown",
  };
  let metrics = derive_mcp_quota_metrics(acc, now_ms);
  let cookie_status = if acc.cookie_session_only {
    "session_only"
  } else if let Some(exp) = acc.cookie_expires_at_ms {
    if exp <= now_ms {
      "expired"
    } else if exp.saturating_sub(now_ms) <= 3 * 24 * 3600 * 1000 {
      "expiring_soon"
    } else {
      "valid"
    }
  } else {
    "unknown"
  };

  let normalized_err = account_error.and_then(|err| {
    crate::session_manager::SessionManager::normalize_account_error(err.kind, &err.message)
  });
  let (error_kind, page_error, proxy_error) = match normalized_err.as_ref() {
    Some((crate::session_manager::AccountErrorKind::ProxyError, msg)) => {
      (Some(crate::session_manager::AccountErrorKind::ProxyError), None, Some(msg.as_str()))
    }
    Some((crate::session_manager::AccountErrorKind::PageError, msg)) => {
      (Some(crate::session_manager::AccountErrorKind::PageError), Some(msg.as_str()), None)
    }
    None => (None, None, None),
  };

  let proxy_unhealthy = proxy_health
    .is_some_and(|ph| ph.configured && (!ph.ok || ph.status.as_deref() == Some("error")));
  let proxy_degraded = !proxy_unhealthy
    && proxy_health.is_some_and(|ph| ph.configured && ph.status.as_deref() == Some("degraded"));

  let mut issues: Vec<&'static str> = Vec::new();
  if acc.auth_state == AuthState::LoggedOut {
    issues.push("logged_out");
  }
  if proxy_error.is_some() {
    issues.push("proxy_error");
  } else if page_error.is_some() {
    issues.push("page_error");
  }
  if cookie_status == "expired" {
    issues.push("cookie_expired");
  } else if cookie_status == "expiring_soon" {
    issues.push("cookie_expiring_soon");
  }
  if metrics.quota_status == "limited" {
    issues.push("quota_limited");
  } else if metrics.quota_status == "low" {
    issues.push("quota_low");
  }
  if proxy_unhealthy {
    issues.push("proxy_unhealthy");
  } else if proxy_degraded {
    issues.push("proxy_degraded");
  }

  let health_status = if acc.auth_state == AuthState::LoggedOut {
    "offline"
  } else if page_error.is_some()
    || proxy_error.is_some()
    || cookie_status == "expired"
    || proxy_unhealthy
  {
    "error"
  } else if !issues.is_empty() {
    "warning"
  } else {
    "healthy"
  };

  let proxy_configured = acc
    .proxy_url
    .as_deref()
    .is_some_and(|s| !s.trim().is_empty())
    || acc.proxy_pool_id.as_deref().is_some_and(|s| !s.trim().is_empty());

  let proxy_health_val = proxy_health.map(|ph| {
    json!({
      "configured": ph.configured,
      "ok": ph.ok,
      "status": ph.status,
      "latency_ms": ph.latency_ms,
      "message": ph.message,
      "route_label": ph.route_label,
    })
  });

  json!({
    "provider_id": acc.provider_id.as_str(),
    "provider_name": provider_name,
    "account_uuid": acc.uuid,
    "alias": acc.alias,
    "group_name": acc.group_name,
    "health_status": health_status,
    "issues": issues,
    "auth_state": auth_state,
    "auth_updated_at_ms": acc.auth_updated_at_ms,
    "cookie_status": cookie_status,
    "cookie_expires_at_ms": acc.cookie_expires_at_ms,
    "is_active": is_active,
    "is_warm": is_warm,
    "lightweight_chat": acc.lightweight_chat,
    "quota_used_percent": metrics.used_pct,
    "quota_remaining_percent": metrics.remaining_pct,
    "video_cooldown_active": metrics.video_cooldown_active,
    "error_kind": error_kind,
    "page_error": page_error,
    "proxy_error": proxy_error,
    "proxy_configured": proxy_configured,
    "proxy_pool_name": proxy_pool_name,
    "proxy_health": proxy_health_val,
  })
}

fn sanitize_account_for_mcp(acc: &AccountRecord, provider_name: &str) -> Value {
  let pid = acc.provider_id.as_str();
  let auth_state = match acc.auth_state {
    AuthState::Authenticated => "logged_in",
    AuthState::LoggedOut => "logged_out",
    AuthState::Unknown => "unknown",
  };
  let quota_summary = acc
    .quota_text
    .clone()
    .unwrap_or_default();
  let metrics = derive_mcp_quota_metrics(acc, now_epoch_ms());
  let quota_detail = acc.quota_detail.as_ref().map(|d| serde_json::to_value(d).unwrap_or(Value::Null));
  json!({
    "provider_id": pid,
    "provider_name": provider_name,
    "account_uuid": acc.uuid,
    "alias": acc.alias,
    "group_name": acc.group_name,
    "auth_state": auth_state,
    "quota_summary": quota_summary,
    "quota_percent": metrics.remaining_pct.or(acc.quota_percent),
    "quota_remaining_percent": metrics.remaining_pct,
    "quota_used_percent": metrics.used_pct,
    "quota_detail": quota_detail,
    "supports_direct_chat": supports_direct_chat_provider(pid),
    "capabilities": account_capabilities_for_provider(pid),
  })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum McpAccountResolveMode {
  /// 用于 open_account：允许任意平台（含非直聊自定义站点）、任意登录态与外部 API/CLI 成员。
  Open,
  /// 用于 send_message / diehao_ask_account / diehao_start_task：仅允许支持直聊且已认证的协议账号或外部 API/CLI 成员。
  SendMessage,
}

enum ResolvedMcpTarget<'a> {
  Protocol(&'a AccountRecord),
  External(&'a crate::storage::ExternalAgentRecord),
}

fn protocol_matches_provider_filter(acc: &AccountRecord, pf: Option<&str>) -> bool {
  pf.map(|p| acc.provider_id.as_str().eq_ignore_ascii_case(p))
    .unwrap_or(true)
}

fn external_matches_provider_filter(
  ext: &crate::storage::ExternalAgentRecord,
  pf: Option<&str>,
) -> bool {
  match pf {
    None => true,
    Some(p) => {
      p.eq_ignore_ascii_case("external")
        || ext.account_key().provider_id.as_str().eq_ignore_ascii_case(p)
    }
  }
}

fn is_external_provider_filter(pf: Option<&str>) -> bool {
  pf.is_some_and(|p| {
    p.eq_ignore_ascii_case("api")
      || p.eq_ignore_ascii_case("cli")
      || p.eq_ignore_ascii_case("external")
  })
}

fn check_protocol_account_mode_eligibility(
  acc: &AccountRecord,
  mode: McpAccountResolveMode,
) -> Result<(), String> {
  let ak = crate::storage::AccountKey {
    provider_id: acc.provider_id.clone(),
    uuid: acc.uuid.clone(),
  };
  if crate::storage::is_local_brain_channel_key(&ak) {
    return Err("不能递归调用内置大脑自身".to_string());
  }
  match mode {
    McpAccountResolveMode::Open => Ok(()),
    McpAccountResolveMode::SendMessage => {
      if !supports_direct_chat_provider(acc.provider_id.as_str()) {
        return Err(format!(
          "账号「{}」所属平台（{}）暂不支持协议直聊",
          acc.alias,
          acc.provider_id.as_str()
        ));
      }
      if acc.auth_state != AuthState::Authenticated {
        return Err(format!(
          "账号「{}」当前未完成登录授权，请先在叠号中登录",
          acc.alias
        ));
      }
      Ok(())
    }
  }
}

fn pick_best_protocol_candidate<'a>(
  mut list: Vec<&'a AccountRecord>,
  now_ms: u64,
) -> Option<&'a AccountRecord> {
  if list.is_empty() {
    return None;
  }
  list.sort_by_key(|a| {
    let m = derive_mcp_quota_metrics(a, now_ms);
    let auth_rank = match a.auth_state {
      AuthState::Authenticated => 0u8,
      AuthState::Unknown => 1u8,
      AuthState::LoggedOut => 2u8,
    };
    let depleted_rank = if m.eval.depleted { 1u8 } else { 0u8 };
    let cooldown_rank = if m.video_cooldown_active { 1u8 } else { 0u8 };
    (auth_rank, depleted_rank, cooldown_rank, m.eval.tier, m.eval.effective_used_pct)
  });
  Some(list[0])
}

fn resolve_mcp_target_account_at<'a>(
  accounts: &'a [AccountRecord],
  externals: &'a [crate::storage::ExternalAgentRecord],
  account_uuid: Option<&str>,
  alias: Option<&str>,
  provider_id: Option<&str>,
  mode: McpAccountResolveMode,
  now_ms: u64,
) -> Result<ResolvedMcpTarget<'a>, String> {
  let uid_opt = account_uuid.map(str::trim).filter(|s| !s.is_empty());
  let alias_opt = alias.map(str::trim).filter(|s| !s.is_empty());
  let pf = provider_id.map(str::trim).filter(|s| !s.is_empty());

  if uid_opt.is_some_and(|u| u.eq_ignore_ascii_case(crate::storage::local_brain_channel_uuid())) {
    return Err("不能递归调用内置大脑自身".to_string());
  }

  let ext_eligible = |ext: &&crate::storage::ExternalAgentRecord| -> bool {
    !crate::storage::is_local_brain_channel_key(&ext.account_key())
      && external_matches_provider_filter(ext, pf)
  };

  // 1. 显式 UUID 查找：忽略大小写且严格尊重 provider_id
  if let Some(uid) = uid_opt {
    if let Some(acc) = accounts
      .iter()
      .find(|a| protocol_matches_provider_filter(a, pf) && a.uuid.eq_ignore_ascii_case(uid))
    {
      check_protocol_account_mode_eligibility(acc, mode)?;
      return Ok(ResolvedMcpTarget::Protocol(acc));
    }
    if let Some(ext) = externals
      .iter()
      .filter(ext_eligible)
      .find(|e| e.id.eq_ignore_ascii_case(uid))
    {
      return Ok(ResolvedMcpTarget::External(ext));
    }
    return Err(match pf {
      Some(p) => format!("在平台「{p}」中未找到 UUID 为「{uid}」的账号"),
      None => format!("未找到 UUID 为「{uid}」的账号"),
    });
  }

  // 2. 显式 alias 查找：精确匹配优先于子串匹配（跨协议账号与外部成员统一排序），且全程严格尊重 provider_id
  if let Some(name) = alias_opt {
    let lower = name.to_lowercase();
    let exact_proto_all: Vec<&AccountRecord> = accounts
      .iter()
      .filter(|a| protocol_matches_provider_filter(a, pf) && a.alias.to_lowercase() == lower)
      .collect();
    let exact_proto_ok: Vec<&AccountRecord> = exact_proto_all
      .iter()
      .copied()
      .filter(|a| check_protocol_account_mode_eligibility(a, mode).is_ok())
      .collect();
    if let Some(best) = pick_best_protocol_candidate(exact_proto_ok, now_ms) {
      return Ok(ResolvedMcpTarget::Protocol(best));
    }
    if let Some(ext) = externals
      .iter()
      .filter(ext_eligible)
      .find(|e| e.name.to_lowercase() == lower)
    {
      return Ok(ResolvedMcpTarget::External(ext));
    }
    if let Some(ineligible_exact) = exact_proto_all.first() {
      check_protocol_account_mode_eligibility(ineligible_exact, mode)?;
    }

    let sub_proto_all: Vec<&AccountRecord> = accounts
      .iter()
      .filter(|a| protocol_matches_provider_filter(a, pf) && a.alias.to_lowercase().contains(&lower))
      .collect();
    let sub_proto_ok: Vec<&AccountRecord> = sub_proto_all
      .iter()
      .copied()
      .filter(|a| check_protocol_account_mode_eligibility(a, mode).is_ok())
      .collect();
    if let Some(best) = pick_best_protocol_candidate(sub_proto_ok, now_ms) {
      return Ok(ResolvedMcpTarget::Protocol(best));
    }
    if let Some(ext) = externals
      .iter()
      .filter(ext_eligible)
      .find(|e| e.name.to_lowercase().contains(&lower))
    {
      return Ok(ResolvedMcpTarget::External(ext));
    }
    if let Some(ineligible_sub) = sub_proto_all.first() {
      check_protocol_account_mode_eligibility(ineligible_sub, mode)?;
    }
    return Err(match pf {
      Some(p) => format!("在平台「{p}」中未找到别名匹配「{name}」的账号"),
      None => format!("未找到别名匹配「{name}」的账号"),
    });
  }

  // 3. 自动优选（未指定 UUID 与 alias）
  if is_external_provider_filter(pf) {
    return externals
      .iter()
      .filter(ext_eligible)
      .next()
      .map(ResolvedMcpTarget::External)
      .ok_or_else(|| "未找到可用的外部 API / CLI 成员".to_string());
  }

  match mode {
    McpAccountResolveMode::SendMessage => {
      let candidates: Vec<&AccountRecord> = accounts
        .iter()
        .filter(|a| protocol_matches_provider_filter(a, pf))
        .filter(|a| check_protocol_account_mode_eligibility(a, mode).is_ok())
        .filter(|a| !derive_mcp_quota_metrics(a, now_ms).eval.depleted)
        .collect();
      if let Some(best) = pick_best_protocol_candidate(candidates, now_ms) {
        return Ok(ResolvedMcpTarget::Protocol(best));
      }
      if pf.is_none() {
        if let Some(ext) = externals.iter().filter(ext_eligible).next() {
          return Ok(ResolvedMcpTarget::External(ext));
        }
      }
      Err("未找到可用且已登录、额度未耗尽的在线账号，请先在叠号中登录或检查账号额度".to_string())
    }
    McpAccountResolveMode::Open => {
      let candidates: Vec<&AccountRecord> = accounts
        .iter()
        .filter(|a| protocol_matches_provider_filter(a, pf))
        .filter(|a| check_protocol_account_mode_eligibility(a, mode).is_ok())
        .collect();
      if let Some(best) = pick_best_protocol_candidate(candidates, now_ms) {
        return Ok(ResolvedMcpTarget::Protocol(best));
      }
      if pf.is_none() {
        if let Some(ext) = externals.iter().filter(ext_eligible).next() {
          return Ok(ResolvedMcpTarget::External(ext));
        }
      }
      Err("未找到可打开的账号".to_string())
    }
  }
}

#[cfg(test)]
fn resolve_target_account_at<'a>(
  accounts: &'a [AccountRecord],
  account_uuid: Option<&str>,
  alias: Option<&str>,
  provider_id: Option<&str>,
  now_ms: u64,
) -> Result<&'a AccountRecord, String> {
  match resolve_mcp_target_account_at(
    accounts,
    &[],
    account_uuid,
    alias,
    provider_id,
    McpAccountResolveMode::SendMessage,
    now_ms,
  )? {
    ResolvedMcpTarget::Protocol(acc) => Ok(acc),
    ResolvedMcpTarget::External(_) => Err("未找到匹配的协议账号".to_string()),
  }
}

pub(crate) fn filter_mcp_notes_for_caller<'a>(
  notes: &'a [crate::storage::NoteRecord],
  ai_note_access_enabled: bool,
  trusted_caller_account_id: Option<&str>,
  query: Option<&str>,
  limit: usize,
) -> Result<Vec<&'a crate::storage::NoteRecord>, String> {
  if !ai_note_access_enabled {
    return Err("未开启「允许 AI 读写笔记本」，请先在叠号设置中启用".to_string());
  }
  let q = query
    .map(|s| s.trim().to_lowercase())
    .filter(|s| !s.is_empty());
  let max_items = limit.clamp(1, 100);
  Ok(
    notes
      .iter()
      .filter(|n| note_agent::can_account_read_note(n, trusted_caller_account_id))
      .filter(|n| {
        if let Some(ref kw) = q {
          n.title.to_lowercase().contains(kw)
            || n.content.to_lowercase().contains(kw)
            || n.tags.iter().any(|t| t.to_lowercase().contains(kw))
        } else {
          true
        }
      })
      .take(max_items)
      .collect(),
  )
}

pub(crate) fn validate_mcp_note_upsert_access(
  notes: &[crate::storage::NoteRecord],
  ai_note_access_enabled: bool,
  raw_id: Option<&str>,
  trusted_caller_account_id: Option<&str>,
) -> Result<Option<crate::storage::NoteRecord>, String> {
  if !ai_note_access_enabled {
    return Err("未开启「允许 AI 读写笔记本」，已拒绝写入笔记".to_string());
  }
  let Some(clean_id) = raw_id.map(str::trim).filter(|s| !s.is_empty()) else {
    return Ok(None);
  };
  if let Some(existing) = notes.iter().find(|n| n.id.eq_ignore_ascii_case(clean_id)) {
    if !note_agent::can_account_read_note(existing, trusted_caller_account_id) {
      return Err("无权修改该笔记（受可见范围保护）".to_string());
    }
    return Ok(Some(existing.clone()));
  }
  Ok(None)
}

fn collect_mcp_broadcast_targets(
  accounts: &[AccountRecord],
  externals: &[crate::storage::ExternalAgentRecord],
  providers: &[crate::providers::ProviderInfo],
  provider_filter: Option<&str>,
  only_online: bool,
  target_filters: &[String],
) -> Vec<(String, String, String, String)> {
  let pf = provider_filter.map(str::trim).filter(|s| !s.is_empty());
  let mut resolved: Vec<(String, String, String, String)> = Vec::new();
  let mut seen: HashSet<(String, String)> = HashSet::new();

  for acc in accounts {
    let pid = acc.provider_id.as_str();
    if !supports_direct_chat_provider(pid) {
      continue;
    }
    let ak = crate::storage::AccountKey {
      provider_id: acc.provider_id.clone(),
      uuid: acc.uuid.clone(),
    };
    if crate::storage::is_local_brain_channel_key(&ak) {
      continue;
    }
    if only_online && acc.auth_state != AuthState::Authenticated {
      continue;
    }
    if !protocol_matches_provider_filter(acc, pf) {
      continue;
    }
    if !target_filters.is_empty() {
      let full_key = format!("{pid}:{}", acc.uuid);
      let matched = target_filters.iter().any(|tf| {
        tf.eq_ignore_ascii_case(&acc.uuid)
          || tf.eq_ignore_ascii_case(&full_key)
          || tf.eq_ignore_ascii_case(&acc.alias)
      });
      if !matched {
        continue;
      }
    }
    let key_pair = (pid.to_string(), acc.uuid.to_ascii_lowercase());
    if seen.insert(key_pair) {
      let pname = providers
        .iter()
        .find(|p| p.id == acc.provider_id)
        .map(|p| p.name.clone())
        .unwrap_or_else(|| pid.to_string());
      resolved.push((pid.to_string(), acc.uuid.clone(), acc.alias.clone(), pname));
    }
  }

  for ext in externals {
    let ek = ext.account_key();
    if crate::storage::is_local_brain_channel_key(&ek) {
      continue;
    }
    if !external_matches_provider_filter(ext, pf) {
      continue;
    }
    let pid = ek.provider_id.as_str();
    if !target_filters.is_empty() {
      let full_key = format!("{pid}:{}", ext.id);
      let matched = target_filters.iter().any(|tf| {
        tf.eq_ignore_ascii_case(&ext.id)
          || tf.eq_ignore_ascii_case(&full_key)
          || tf.eq_ignore_ascii_case(&ext.name)
      });
      if !matched {
        continue;
      }
    }
    let key_pair = (pid.to_string(), ext.id.to_ascii_lowercase());
    if seen.insert(key_pair) {
      let pname = if ext.kind == crate::storage::ExternalAgentKind::OpenaiApi {
        "API".to_string()
      } else {
        "CLI".to_string()
      };
      resolved.push((pid.to_string(), ext.id.clone(), ext.name.clone(), pname));
    }
  }

  resolved
}

const MCP_MAX_ATTACHMENT_BYTES: u64 = 50 * 1024 * 1024;
const MCP_MAX_ATTACHMENT_COUNT: usize = 6;

#[derive(Debug, Clone)]
struct ValidatedMcpAttachmentPath {
  canonical_path: PathBuf,
  file_name: String,
  size_bytes: u64,
}

fn expand_mcp_local_path(raw: &str) -> PathBuf {
  let trimmed = raw.trim();
  if trimmed == "~" || trimmed.starts_with("~/") || trimmed.starts_with("~\\") {
    if let Some(home) = std::env::var_os("HOME")
      .or_else(|| std::env::var_os("USERPROFILE"))
      .map(PathBuf::from)
    {
      let rest = trimmed.trim_start_matches('~').trim_start_matches(['/', '\\']);
      return if rest.is_empty() { home } else { home.join(rest) };
    }
  }
  PathBuf::from(trimmed)
}

fn validate_local_attachment_paths_for_mcp(
  args: &Value,
  app_data_dir: Option<&Path>,
) -> Result<Vec<ValidatedMcpAttachmentPath>, String> {
  let Some(arr) = args.get("attachment_paths").and_then(|v| v.as_array()) else {
    return Ok(Vec::new());
  };
  if arr.is_empty() {
    return Ok(Vec::new());
  }
  if arr.len() > MCP_MAX_ATTACHMENT_COUNT {
    return Err(format!("单次最多附加 {MCP_MAX_ATTACHMENT_COUNT} 个文件"));
  }
  let mut out = Vec::with_capacity(arr.len());
  for item in arr {
    let raw_path = item
      .as_str()
      .map(str::trim)
      .filter(|s| !s.is_empty())
      .ok_or_else(|| "attachment_paths 中包含空路径".to_string())?;
    let expanded = expand_mcp_local_path(raw_path);
    let canonical = std::fs::canonicalize(&expanded)
      .map_err(|_| format!("附件文件不存在或无法访问: {raw_path}"))?;
    if let Some(reason) = detect_sensitive_file_path_with_app_dir(&canonical, app_data_dir) {
      return Err(format!(
        "安全策略拒绝附加敏感文件（{reason}）：{}",
        canonical.display()
      ));
    }
    let meta = std::fs::metadata(&canonical).map_err(|e| format!("读取附件元数据失败: {e}"))?;
    if !meta.is_file() {
      return Err(format!("附件文件不存在或不是普通文件: {raw_path}"));
    }
    if meta.len() > MCP_MAX_ATTACHMENT_BYTES {
      return Err(format!("附件超过 50MB 上限: {raw_path}"));
    }
    let file_name = canonical
      .file_name()
      .and_then(|s| s.to_str())
      .unwrap_or("attachment")
      .to_string();
    out.push(ValidatedMcpAttachmentPath {
      canonical_path: canonical,
      file_name,
      size_bytes: meta.len(),
    });
  }
  Ok(out)
}

async fn read_validated_mcp_attachments(
  validated: Vec<ValidatedMcpAttachmentPath>,
  app_data_dir: Option<PathBuf>,
) -> Result<Option<Vec<crate::protocol_client::DirectUploadAttachment>>, String> {
  if validated.is_empty() {
    return Ok(None);
  }
  tokio::task::spawn_blocking(move || {
    use std::io::Read as _;
    let mut out = Vec::with_capacity(validated.len());
    for item in validated {
      let canonical = std::fs::canonicalize(&item.canonical_path)
        .map_err(|e| format!("读取附件失败: {e}"))?;
      if let Some(reason) =
        detect_sensitive_file_path_with_app_dir(&canonical, app_data_dir.as_deref())
      {
        return Err(format!(
          "安全策略拒绝附加敏感文件（{reason}）：{}",
          canonical.display()
        ));
      }
      let meta = std::fs::metadata(&canonical).map_err(|e| format!("读取附件元数据失败: {e}"))?;
      if !meta.is_file() {
        return Err(format!("附件不是普通文件: {}", canonical.display()));
      }
      if meta.len() > MCP_MAX_ATTACHMENT_BYTES {
        return Err(format!("附件超过 50MB 上限: {}", canonical.display()));
      }
      let file = std::fs::File::open(&canonical).map_err(|e| format!("读取附件失败: {e}"))?;
      let mut bytes = Vec::with_capacity((item.size_bytes.min(MCP_MAX_ATTACHMENT_BYTES)) as usize);
      file
        .take(MCP_MAX_ATTACHMENT_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("读取附件失败: {e}"))?;
      if (bytes.len() as u64) > MCP_MAX_ATTACHMENT_BYTES {
        return Err(format!("附件超过 50MB 上限: {}", canonical.display()));
      }
      let mime_type = SessionManager::mime_from_cache_filename(&item.file_name).to_string();
      let data_base64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
      out.push(crate::protocol_client::DirectUploadAttachment {
        name: item.file_name,
        mime_type,
        data_base64,
        size: bytes.len(),
        local_path: None,
        extracted_text: None,
      });
    }
    Ok(Some(out))
  })
  .await
  .map_err(|e| format!("异步读取附件任务异常: {e}"))?
}

fn is_reply_in_flight(status: GroupReplyStatus) -> bool {
  matches!(
    status,
    GroupReplyStatus::Queued | GroupReplyStatus::Sending | GroupReplyStatus::Streaming
  )
}

fn status_to_str(status: GroupReplyStatus) -> &'static str {
  match status {
    GroupReplyStatus::Queued => "queued",
    GroupReplyStatus::Sending => "sending",
    GroupReplyStatus::Streaming => "streaming",
    GroupReplyStatus::WaitingApproval => "waiting_approval",
    GroupReplyStatus::Done => "done",
    GroupReplyStatus::NeedsAuth => "needs_auth",
    GroupReplyStatus::Error => "error",
  }
}

fn media_items_to_mcp_json(
  app: &AppHandle,
  media: &[crate::storage::GroupMediaAttachment],
) -> Vec<Value> {
  let cache_dir = app
    .path()
    .app_data_dir()
    .ok()
    .map(|d| d.join("media_cache"));
  media
    .iter()
    .map(|m| {
      let local_abs = m.local_path.as_deref().and_then(|lp| {
        let p = cache_dir.as_ref()?.join(lp);
        p.exists().then(|| p.to_string_lossy().into_owned())
      });
      json!({
        "kind": m.kind,
        "name": m.name,
        "mime_type": m.mime_type,
        "url": m.url,
        "local_path": local_abs,
        "size_bytes": m.size_bytes,
      })
    })
    .collect()
}

async fn store_mcp_task(tasks: &LocalMcpTaskMap, rec: LocalMcpTaskRecord) {
  let mut guard = tasks.lock().await;
  guard.insert(rec.task_id.clone(), rec);
  if guard.len() > 100 {
    let mut entries: Vec<(String, u64)> = guard
      .iter()
      .map(|(k, v)| (k.clone(), v.created_at_ms))
      .collect();
    entries.sort_by_key(|(_, ts)| *ts);
    let drop_n = entries.len().saturating_sub(100);
    for (k, _) in entries.into_iter().take(drop_n) {
      guard.remove(&k);
    }
  }
}

fn collect_group_task_replies<'a>(
  messages: &'a [crate::storage::GroupChatMessage],
  user_msg_id: &str,
) -> Vec<&'a crate::storage::GroupChatMessage> {
  let mut included: std::collections::HashSet<&str> = std::collections::HashSet::new();
  for m in messages {
    if m.role == "user" {
      continue;
    }
    if m.reply_to_id.as_deref() == Some(user_msg_id)
      || m
        .task
        .as_ref()
        .is_some_and(|t| t.user_msg_id == user_msg_id)
    {
      included.insert(m.id.as_str());
    }
  }
  loop {
    let mut added = false;
    for m in messages {
      if m.role != "user"
        && !included.contains(m.id.as_str())
        && m
          .reply_to_id
          .as_deref()
          .is_some_and(|rid| included.contains(rid))
      {
        included.insert(m.id.as_str());
        added = true;
      }
    }
    if !added {
      break;
    }
  }
  messages
    .iter()
    .filter(|m| included.contains(m.id.as_str()))
    .collect()
}

fn evaluate_group_task_done(
  replies: &[&crate::storage::GroupChatMessage],
  pipeline_active: bool,
) -> bool {
  if pipeline_active || replies.is_empty() {
    return false;
  }
  if replies.iter().any(|m| is_reply_in_flight(m.status)) {
    return false;
  }
  true
}

fn should_block_group_send_for_caller(
  members: &[crate::storage::AccountKey],
  exclude_key: Option<&crate::storage::AccountKey>,
) -> bool {
  let Some(ex) = exclude_key else {
    return false;
  };
  let ex_base = crate::storage::base_account_key(ex);
  members.iter().any(|m| {
    crate::storage::is_local_brain_channel_key(m)
      || m == ex
      || crate::storage::base_account_key(m) == ex_base
  })
}

async fn snapshot_task_result(
  app: &AppHandle,
  mgr: &SessionManager,
  rec: &LocalMcpTaskRecord,
) -> Value {
  let snap = mgr.get_snapshot().await;
  if rec.kind == "direct" {
    let msg_opt = snap
      .cue_direct_chats
      .iter()
      .find(|c| {
        c.provider_id
          .as_ref()
          .map(|p| p.as_str())
          .unwrap_or("cue")
          == rec.provider_id
          && c.account_uuid == rec.account_uuid
      })
      .and_then(|c| c.messages.iter().find(|m| m.id == rec.assistant_msg_id));
    if let Some(m) = msg_opt {
      let done = !is_reply_in_flight(m.status);
      return json!({
        "task_id": rec.task_id,
        "kind": "direct",
        "done": done,
        "status": status_to_str(m.status),
        "account": {
          "provider_id": rec.provider_id,
          "account_uuid": rec.account_uuid,
          "alias": rec.account_alias,
        },
        "content": m.content,
        "media": media_items_to_mcp_json(app, &m.media),
        "error": m.error,
      });
    }
    return json!({
      "task_id": rec.task_id,
      "kind": "direct",
      "done": false,
      "status": "pending",
      "account": {
        "provider_id": rec.provider_id,
        "account_uuid": rec.account_uuid,
        "alias": rec.account_alias,
      },
      "content": "",
      "media": [],
      "error": Value::Null,
    });
  }

  let group_opt = snap.group_chats.iter().find(|g| g.id == rec.group_id);
  if let Some(g) = group_opt {
    let replies = collect_group_task_replies(&g.messages, &rec.user_msg_id);
    let pipeline_active = mgr.is_group_task_pipeline_active(&rec.group_id, &rec.user_msg_id);
    let done = evaluate_group_task_done(&replies, pipeline_active);
    let items: Vec<Value> = replies
      .iter()
      .map(|m| {
        json!({
          "message_id": m.id,
          "sender_name": m.sender_name,
          "provider_id": m.sender.as_ref().map(|s| s.provider_id.as_str()),
          "account_uuid": m.sender.as_ref().map(|s| s.uuid.as_str()),
          "stage_label": m.stage_label,
          "hop_depth": m.hop_depth,
          "status": status_to_str(m.status),
          "content": m.content,
          "media": media_items_to_mcp_json(app, &m.media),
          "error": m.error,
        })
      })
      .collect();
    return json!({
      "task_id": rec.task_id,
      "kind": "group",
      "group_id": g.id,
      "group_name": g.name,
      "done": done,
      "pipeline_active": pipeline_active,
      "replies": items,
    });
  }
  json!({
    "task_id": rec.task_id,
    "kind": "group",
    "done": true,
    "error": "未找到对应群聊",
  })
}

async fn execute_diehao_mcp_tool(
  app: &AppHandle,
  mgr: &Arc<SessionManager>,
  tasks: &LocalMcpTaskMap,
  tool_name: &str,
  args: &Value,
) -> Result<Value, String> {
  execute_diehao_mcp_tool_with_exclude(app, mgr, tasks, tool_name, args, None).await
}

async fn execute_diehao_mcp_tool_with_exclude(
  app: &AppHandle,
  mgr: &Arc<SessionManager>,
  tasks: &LocalMcpTaskMap,
  tool_name: &str,
  args: &Value,
  exclude_key: Option<&crate::storage::AccountKey>,
) -> Result<Value, String> {
  match tool_name {
    "diehao_list_accounts" => {
      let snap = mgr.get_snapshot().await;
      let provider_filter = args
        .get("provider_id")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
      let only_online = args
        .get("only_online")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
      let mut items: Vec<Value> = snap
        .accounts
        .iter()
        .filter(|a| {
          exclude_key
            .map(|ex| !(ex.provider_id == a.provider_id && ex.uuid == a.uuid))
            .unwrap_or(true)
        })
        .filter(|a| {
          provider_filter
            .map(|p| a.provider_id.as_str().eq_ignore_ascii_case(p))
            .unwrap_or(true)
        })
        .filter(|a| !only_online || a.auth_state != AuthState::LoggedOut)
        .map(|a| {
          let pname = snap
            .providers
            .iter()
            .find(|p| p.id == a.provider_id)
            .map(|p| p.name.as_str())
            .unwrap_or_else(|| a.provider_id.as_str());
          sanitize_account_for_mcp(a, pname)
        })
        .collect();
      let include_ext = provider_filter
        .map(|p| {
          p.eq_ignore_ascii_case("api")
            || p.eq_ignore_ascii_case("cli")
            || p.eq_ignore_ascii_case("external")
        })
        .unwrap_or(true);
      if include_ext {
        for ext in &snap.external_agents {
          let ext_key = ext.account_key();
          if crate::storage::is_local_brain_channel_key(&ext_key) {
            continue;
          }
          if exclude_key.is_some_and(|ex| *ex == ext_key) {
            continue;
          }
          let pid = ext_key.provider_id.as_str();
          if let Some(pf) = provider_filter {
            if !pf.eq_ignore_ascii_case("external") && !pid.eq_ignore_ascii_case(pf) {
              continue;
            }
          }
          let pname = if ext.kind == crate::storage::ExternalAgentKind::OpenaiApi {
            "API"
          } else {
            "CLI"
          };
          items.push(json!({
            "provider_id": pid,
            "provider_name": pname,
            "account_uuid": ext.id,
            "alias": ext.name,
            "auth_state": "logged_in",
            "quota_summary": "",
            "quota_percent": Value::Null,
            "quota_detail": Value::Null,
            "supports_direct_chat": true,
            "capabilities": vec!["text", "attachment"],
          }));
        }
      }
      Ok(json!({ "count": items.len(), "accounts": items }))
    }
    "diehao_ask_account" | "diehao_start_task" => {
      let prompt = args
        .get("prompt")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "缺少必填参数 prompt".to_string())?;
      let snap_before = mgr.get_snapshot().await;
      let uid_arg = args.get("account_uuid").and_then(|v| v.as_str());
      let alias_arg = args.get("alias").and_then(|v| v.as_str());
      let pid_arg = args.get("provider_id").and_then(|v| v.as_str());
      if uid_arg
        .map(str::trim)
        .is_some_and(|u| u == crate::storage::local_brain_channel_uuid())
      {
        return Err("不能递归调用内置大脑自身".to_string());
      }
      let (pid, target_uuid, target_alias) = match resolve_mcp_target_account_at(
        &snap_before.accounts,
        &snap_before.external_agents,
        uid_arg,
        alias_arg,
        pid_arg,
        McpAccountResolveMode::SendMessage,
        now_epoch_ms(),
      )? {
        ResolvedMcpTarget::External(ext) => {
          let ek = ext.account_key();
          (ek.provider_id.as_str().to_string(), ext.id.clone(), ext.name.clone())
        }
        ResolvedMcpTarget::Protocol(acc) => (
          acc.provider_id.as_str().to_string(),
          acc.uuid.clone(),
          acc.alias.clone(),
        ),
      };
      if exclude_key.is_some_and(|ex| ex.provider_id.as_str() == pid && ex.uuid == target_uuid) {
        return Err("不能递归调用当前正在执行内置大脑的账号".to_string());
      }
      let app_data_dir = app.path().app_data_dir().ok();
      let validated_atts =
        validate_local_attachment_paths_for_mcp(args, app_data_dir.as_deref())?;
      let attachments = read_validated_mcp_attachments(validated_atts, app_data_dir).await?;
      let prev_ids: std::collections::HashSet<String> = snap_before
        .cue_direct_chats
        .iter()
        .find(|c| {
          c.provider_id
            .as_ref()
            .map(|p| p.as_str())
            .unwrap_or("cue")
            == pid
            && c.account_uuid == target_uuid
        })
        .map(|c| c.messages.iter().map(|m| m.id.clone()).collect())
        .unwrap_or_default();
      let snap_after = Box::pin(mgr.send_direct_message(app, &pid, &target_uuid, prompt, attachments))
        .await?;
      let assistant_msg_id = snap_after
        .cue_direct_chats
        .iter()
        .find(|c| {
          c.provider_id
            .as_ref()
            .map(|p| p.as_str())
            .unwrap_or("cue")
            == pid
            && c.account_uuid == target_uuid
        })
        .and_then(|c| {
          c.messages
            .iter()
            .rev()
            .find(|m| m.role != "user" && !prev_ids.contains(&m.id))
            .or_else(|| c.messages.iter().rev().find(|m| m.role != "user"))
            .map(|m| m.id.clone())
        })
        .ok_or_else(|| "消息已提交但未找到回复消息记录".to_string())?;
      let task_id = format!("mcp_{}", uuid::Uuid::new_v4().simple());
      let rec = LocalMcpTaskRecord {
        task_id: task_id.clone(),
        kind: "direct".to_string(),
        provider_id: pid,
        account_uuid: target_uuid,
        account_alias: target_alias,
        group_id: String::new(),
        user_msg_id: String::new(),
        assistant_msg_id,
        created_at_ms: now_epoch_ms(),
      };
      store_mcp_task(tasks, rec.clone()).await;

      if tool_name == "diehao_start_task" {
        return Ok(json!({
          "task_id": task_id,
          "status": "submitted",
          "account": {
            "provider_id": rec.provider_id,
            "account_uuid": rec.account_uuid,
            "alias": rec.account_alias,
          }
        }));
      }

      let wait_secs = args
        .get("wait_timeout_secs")
        .and_then(|v| v.as_u64())
        .unwrap_or(90)
        .clamp(5, 600);
      let deadline = tokio::time::Instant::now() + Duration::from_secs(wait_secs);
      loop {
        let cur = snapshot_task_result(app, mgr, &rec).await;
        if cur.get("done").and_then(|v| v.as_bool()).unwrap_or(false)
          || tokio::time::Instant::now() >= deadline
        {
          return Ok(cur);
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
      }
    }
    "diehao_get_task" => {
      let task_id = args
        .get("task_id")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "缺少必填参数 task_id".to_string())?;
      let rec = tasks
        .lock()
        .await
        .get(task_id)
        .cloned()
        .ok_or_else(|| format!("未找到任务「{task_id}」"))?;
      Ok(snapshot_task_result(app, mgr, &rec).await)
    }
    "diehao_list_groups" => {
      let snap = mgr.get_snapshot().await;
      let groups: Vec<Value> = snap
        .group_chats
        .iter()
        .map(|g| {
          let members: Vec<Value> = g
            .members
            .iter()
            .map(|mk| {
              let alias = snap
                .accounts
                .iter()
                .find(|a| a.provider_id == mk.provider_id && a.uuid == mk.uuid)
                .map(|a| a.alias.clone())
                .or_else(|| {
                  snap
                    .external_agents
                    .iter()
                    .find(|e| e.account_key() == *mk)
                    .map(|e| e.name.clone())
                })
                .unwrap_or_else(|| mk.uuid.clone());
              json!({
                "provider_id": mk.provider_id.as_str(),
                "account_uuid": mk.uuid,
                "alias": alias,
              })
            })
            .collect();
          json!({
            "group_id": g.id,
            "name": g.name,
            "member_count": members.len(),
            "members": members,
          })
        })
        .collect();
      Ok(json!({ "count": groups.len(), "groups": groups }))
    }
    "diehao_send_group" => {
      let content = args
        .get("content")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "缺少必填参数 content".to_string())?;
      let snap = mgr.get_snapshot().await;
      let gid_arg = args
        .get("group_id")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
      let gname_arg = args
        .get("group_name")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
      let group = if let Some(gid) = gid_arg {
        snap
          .group_chats
          .iter()
          .find(|g| g.id == gid)
          .ok_or_else(|| format!("未找到群聊 ID「{gid}」"))?
      } else if let Some(gname) = gname_arg {
        let lower = gname.to_lowercase();
        snap
          .group_chats
          .iter()
          .find(|g| g.name.to_lowercase() == lower)
          .or_else(|| snap.group_chats.iter().find(|g| g.name.to_lowercase().contains(&lower)))
          .ok_or_else(|| format!("未找到名称匹配「{gname}」的群聊"))?
      } else {
        return Err("请至少提供 group_id 或 group_name".to_string());
      };
      if should_block_group_send_for_caller(&group.members, exclude_key) {
        return Err("不能向包含当前内置大脑或执行账号的群聊递归发送消息".to_string());
      }
      let group_id = group.id.clone();
      let group_name = group.name.clone();
      let app_data_dir = app.path().app_data_dir().ok();
      let validated_atts =
        validate_local_attachment_paths_for_mcp(args, app_data_dir.as_deref())?;
      let attachments = read_validated_mcp_attachments(validated_atts, app_data_dir).await?;
      let (_snap_after, user_msg_id) = mgr
        .send_group_message_inner(
          app,
          group_id.clone(),
          content.to_string(),
          None,
          None,
          None,
          attachments,
          None,
          None,
          None,
        )
        .await?;
      let task_id = format!("mcp_{}", uuid::Uuid::new_v4().simple());
      let rec = LocalMcpTaskRecord {
        task_id: task_id.clone(),
        kind: "group".to_string(),
        provider_id: String::new(),
        account_uuid: String::new(),
        account_alias: String::new(),
        group_id: group_id.clone(),
        user_msg_id,
        assistant_msg_id: String::new(),
        created_at_ms: now_epoch_ms(),
      };
      store_mcp_task(tasks, rec.clone()).await;

      let wait_secs = args
        .get("wait_timeout_secs")
        .and_then(|v| v.as_u64())
        .unwrap_or(90)
        .min(600);
      if wait_secs == 0 {
        return Ok(json!({
          "task_id": task_id,
          "status": "submitted",
          "group_id": group_id,
          "group_name": group_name,
        }));
      }
      let deadline = tokio::time::Instant::now() + Duration::from_secs(wait_secs);
      let mut stable_done_ticks: u8 = 0;
      let mut last_sig: Option<(usize, usize)> = None;
      loop {
        let cur = snapshot_task_result(app, mgr, &rec).await;
        let is_done = cur.get("done").and_then(|v| v.as_bool()).unwrap_or(false);
        let pipeline_active = cur
          .get("pipeline_active")
          .and_then(|v| v.as_bool())
          .unwrap_or(false);
        let replies_arr = cur.get("replies").and_then(|v| v.as_array());
        let cur_sig = replies_arr.map(|arr| {
          let total_len: usize = arr
            .iter()
            .filter_map(|item| item.get("content").and_then(|c| c.as_str()))
            .map(str::len)
            .sum();
          (arr.len(), total_len)
        });
        if is_done && !pipeline_active {
          if last_sig == cur_sig {
            stable_done_ticks = stable_done_ticks.saturating_add(1);
          } else {
            stable_done_ticks = 1;
            last_sig = cur_sig;
          }
        } else {
          stable_done_ticks = 0;
          last_sig = cur_sig;
        }
        if stable_done_ticks >= 3 || tokio::time::Instant::now() >= deadline {
          return Ok(cur);
        }
        tokio::time::sleep(Duration::from_millis(400)).await;
      }
    }
    "diehao_list_notes" => {
      let snap = mgr.get_snapshot().await;
      // 本地 MCP 通道忽略客户端自报的 caller_account_id，防止伪造账号身份窃取 Selected 笔记；
      // 仅使用服务端可信 exclude_key（本地 HTTP MCP 时为 None，仅返回 NoteVisibility::All）。
      let trusted_caller = exclude_key.map(note_agent::format_caller_account_id);
      let q = args.get("query").and_then(|v| v.as_str());
      let limit = args
        .get("limit")
        .and_then(|v| v.as_u64())
        .unwrap_or(20)
        .clamp(1, 100) as usize;
      let filtered = filter_mcp_notes_for_caller(
        &snap.notes,
        snap.settings.ai_note_access_enabled,
        trusted_caller.as_deref(),
        q,
        limit,
      )?;
      let items: Vec<Value> = filtered
        .into_iter()
        .map(|n| {
          json!({
            "id": n.id,
            "title": n.title,
            "content": n.content,
            "tags": n.tags,
            "pinned": n.pinned,
            "source_label": n.source_label,
            "updated_at_ms": n.updated_at_ms,
          })
        })
        .collect();
      Ok(json!({ "count": items.len(), "notes": items }))
    }
    "diehao_upsert_note" => {
      let snap_before = mgr.get_snapshot().await;
      let trusted_caller = exclude_key.map(note_agent::format_caller_account_id);
      let id = args.get("id").and_then(|v| v.as_str());
      let existing_opt = validate_mcp_note_upsert_access(
        &snap_before.notes,
        snap_before.settings.ai_note_access_enabled,
        id,
        trusted_caller.as_deref(),
      )?;
      let canonical_id = existing_opt
        .as_ref()
        .map(|n| n.id.as_str())
        .or_else(|| id.map(str::trim).filter(|s| !s.is_empty()));
      let title = args
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
      let content = args
        .get("content")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
      let tags = args
        .get("tags")
        .and_then(|v| v.as_array())
        .map(|arr| {
          arr
            .iter()
            .filter_map(|x| x.as_str().map(ToString::to_string))
            .collect()
        })
        .unwrap_or_default();
      let pinned = args
        .get("pinned")
        .and_then(|v| v.as_bool())
        .unwrap_or_else(|| existing_opt.as_ref().is_some_and(|n| n.pinned));
      let (_snap, saved) = mgr
        .upsert_note_returning_record(
          app,
          canonical_id,
          &title,
          &content,
          tags,
          pinned,
          Some("本地 MCP"),
          None,
          None,
        )
        .await?;
      Ok(json!({
        "ok": true,
        "note": {
          "id": saved.id,
          "title": saved.title,
          "updated_at_ms": saved.updated_at_ms,
        }
      }))
    }
    "diehao_studio_list_projects"
    | "diehao_studio_create_workflow"
    | "diehao_studio_run_workflow"
    | "diehao_studio_get_status" => {
      if !is_studio_mcp_tool(tool_name) {
        return Err("当前版本未启用创意工作台扩展".to_string());
      }
      crate::extensions::execute_studio_mcp_tool(app, mgr, tool_name, args).await
    }
    other => Err(format!("未知的叠号 MCP 工具: {other}")),
  }
}

fn shared_brain_task_map() -> &'static LocalMcpTaskMap {
  static MAP: std::sync::OnceLock<LocalMcpTaskMap> = std::sync::OnceLock::new();
  MAP.get_or_init(|| Arc::new(tokio::sync::Mutex::new(HashMap::new())))
}

pub fn is_brain_orchestration_tool(name: &str) -> bool {
  matches!(
    name,
    "diehao_list_accounts"
      | "diehao_ask_account"
      | "diehao_start_task"
      | "diehao_get_task"
      | "diehao_list_groups"
      | "diehao_send_group"
  )
}

pub fn brain_orchestration_tool_schemas() -> Vec<Value> {
  diehao_tools_to_mcp_list()
    .into_iter()
    .filter_map(|item| {
      let name = item.get("name")?.as_str()?;
      if !is_brain_orchestration_tool(name) {
        return None;
      }
      let description = item
        .get("description")
        .and_then(|v| v.as_str())
        .unwrap_or("");
      let params = sanitize_mcp_input_schema(
        item.get("inputSchema").cloned().unwrap_or(Value::Null),
      );
      Some(json!({
        "type": "function",
        "function": {
          "name": name,
          "description": description,
          "parameters": params,
        }
      }))
    })
    .collect()
}

pub fn summarize_brain_orchestration_tool(name: &str, args: &Value) -> String {
  let clip = |s: &str, n: usize| -> String {
    let flat = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() > n {
      format!("{}…", flat.chars().take(n).collect::<String>())
    } else {
      flat
    }
  };
  let target_hint = || {
    args
      .get("alias")
      .and_then(|v| v.as_str())
      .filter(|s| !s.trim().is_empty())
      .or_else(|| {
        args
          .get("provider_id")
          .and_then(|v| v.as_str())
          .filter(|s| !s.trim().is_empty())
      })
      .or_else(|| {
        args
          .get("account_uuid")
          .and_then(|v| v.as_str())
          .filter(|s| !s.trim().is_empty())
      })
      .unwrap_or("自动优选账号")
  };
  match name {
    "diehao_list_accounts" => "查看可用 AI 账号列表".to_string(),
    "diehao_ask_account" => {
      let p = args.get("prompt").and_then(|v| v.as_str()).unwrap_or("");
      format!("调用「{}」：{}", target_hint(), clip(p, 40))
    }
    "diehao_start_task" => {
      let p = args.get("prompt").and_then(|v| v.as_str()).unwrap_or("");
      format!("异步派发给「{}」：{}", target_hint(), clip(p, 40))
    }
    "diehao_get_task" => {
      let tid = args.get("task_id").and_then(|v| v.as_str()).unwrap_or("");
      format!("查询任务进度：{}", clip(tid, 24))
    }
    "diehao_list_groups" => "查看群聊列表".to_string(),
    "diehao_send_group" => {
      let g = args
        .get("group_name")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .or_else(|| args.get("group_id").and_then(|v| v.as_str()))
        .unwrap_or("群聊");
      let c = args.get("content").and_then(|v| v.as_str()).unwrap_or("");
      format!("向群聊「{}」发送：{}", clip(g, 20), clip(c, 36))
    }
    "diehao_list_notes" => "查询叠号笔记本".to_string(),
    "diehao_upsert_note" => {
      let title = args.get("title").and_then(|v| v.as_str()).unwrap_or("");
      format!("写入叠号笔记：{}", clip(title, 36))
    }
    "diehao_studio_list_projects" => "列出创意工作台项目".to_string(),
    "diehao_studio_create_workflow" => {
      let n = args.get("name").and_then(|v| v.as_str()).unwrap_or("新工作流");
      format!("创建创意工作台工作流：{}", clip(n, 36))
    }
    "diehao_studio_run_workflow" => {
      let pid = args.get("project_id").and_then(|v| v.as_str()).unwrap_or("");
      format!("运行创意工作台项目：{}", clip(pid, 24))
    }
    "diehao_studio_get_status" => {
      let pid = args.get("project_id").and_then(|v| v.as_str()).unwrap_or("");
      format!("查询创意工作台状态：{}", clip(pid, 24))
    }
    _ => format!("调度工具：{name}"),
  }
}

pub async fn execute_brain_orchestration_tool(
  app: &AppHandle,
  mgr: &Arc<SessionManager>,
  tool_name: &str,
  args: &Value,
  exclude_key: Option<&crate::storage::AccountKey>,
) -> Result<String, String> {
  if !is_brain_orchestration_tool(tool_name) {
    return Err(format!("不允许的内置大脑调度工具: {tool_name}"));
  }
  let val = execute_diehao_mcp_tool_with_exclude(
    app,
    mgr,
    shared_brain_task_map(),
    tool_name,
    args,
    exclude_key,
  )
  .await?;
  let text = serde_json::to_string(&val).unwrap_or_else(|_| val.to_string());
  if text.chars().count() > 24_000 {
    let clipped: String = text.chars().take(24_000).collect();
    Ok(format!("{clipped}\n...(内容过长已截断)"))
  } else {
    Ok(text)
  }
}

fn push_brain_dispatch_value(val: &Value, out: &mut Vec<(String, Value)>) {
  if out.len() >= 4 {
    return;
  }
  let Some(obj) = val.as_object() else {
    return;
  };
  let name = obj
    .get("tool")
    .or_else(|| obj.get("name"))
    .and_then(|v| v.as_str())
    .map(str::trim)
    .unwrap_or("");
  if !is_brain_orchestration_tool(name) {
    return;
  }
  let args = obj
    .get("args")
    .or_else(|| obj.get("arguments"))
    .cloned()
    .filter(|v| v.is_object())
    .unwrap_or_else(|| json!({}));
  out.push((name.to_string(), args));
}

pub fn parse_brain_dispatch_blocks(text: &str) -> Vec<(String, Value)> {
  let mut out = Vec::new();
  let mut in_block = false;
  let mut buf = String::new();
  for line in text.lines() {
    let trimmed = line.trim();
    if !in_block {
      if let Some(rest) = trimmed.strip_prefix("```") {
        if rest.trim().eq_ignore_ascii_case("brain_dispatch") {
          in_block = true;
          buf.clear();
        }
      }
      continue;
    }
    if trimmed.starts_with("```") {
      in_block = false;
      if let Ok(parsed) = serde_json::from_str::<Value>(buf.trim()) {
        if let Some(arr) = parsed.as_array() {
          for item in arr {
            push_brain_dispatch_value(item, &mut out);
            if out.len() >= 4 {
              return out;
            }
          }
        } else {
          push_brain_dispatch_value(&parsed, &mut out);
        }
      }
      buf.clear();
      if out.len() >= 4 {
        return out;
      }
      continue;
    }
    buf.push_str(line);
    buf.push('\n');
  }
  out
}

pub fn strip_brain_dispatch_blocks_for_display(text: &str) -> String {
  let mut kept: Vec<&str> = Vec::new();
  let mut in_block = false;
  for line in text.lines() {
    let trimmed = line.trim();
    if !in_block {
      if let Some(rest) = trimmed.strip_prefix("```") {
        if rest.trim().eq_ignore_ascii_case("brain_dispatch") {
          in_block = true;
          continue;
        }
      }
      kept.push(line);
    } else if trimmed.starts_with("```") {
      in_block = false;
    }
  }
  let joined = kept.join("\n");
  let mut collapsed = String::with_capacity(joined.len());
  let mut blank_run = 0u32;
  for line in joined.lines() {
    if line.trim().is_empty() {
      blank_run += 1;
      if blank_run <= 1 {
        collapsed.push('\n');
      }
    } else {
      blank_run = 0;
      collapsed.push_str(line);
      collapsed.push('\n');
    }
  }
  collapsed.trim().to_string()
}

type PendingWriteConfirmMap =
  Arc<StdMutex<HashMap<String, (PendingMcpWriteConfirmation, oneshot::Sender<bool>)>>>;

struct PendingConfirmGuard {
  pending: PendingWriteConfirmMap,
  app: AppHandle,
  confirmation_id: String,
  active: bool,
}

impl Drop for PendingConfirmGuard {
  fn drop(&mut self) {
    if !self.active {
      return;
    }
    let removed = self
      .pending
      .lock()
      .ok()
      .and_then(|mut guard| guard.remove(&self.confirmation_id))
      .is_some();
    if removed {
      let mut list: Vec<PendingMcpWriteConfirmation> = self
        .pending
        .lock()
        .map(|g| g.values().map(|(item, _)| item.clone()).collect())
        .unwrap_or_default();
      list.sort_by_key(|item| item.created_at_ms);
      let emit_ok = self.app.emit("mcp-write-confirmations-changed", &list).is_ok();
      crate::observability::log_event(
        "INFO",
        "mcp.confirm",
        &format!(
          "guard_drop_removed id={} remaining={} emit_ok={emit_ok}",
          self.confirmation_id,
          list.len()
        ),
      );
    }
  }
}

struct WriteTargetGuard {
  targets: Arc<StdMutex<HashSet<String>>>,
  key: String,
}

impl Drop for WriteTargetGuard {
  fn drop(&mut self) {
    if let Ok(mut guard) = self.targets.lock() {
      guard.remove(&self.key);
    }
  }
}

struct AbortOnDrop(tauri::async_runtime::JoinHandle<()>);

impl Drop for AbortOnDrop {
  fn drop(&mut self) {
    self.0.abort();
  }
}

pub struct LocalMcpServerRuntime {
  config: StdMutex<LocalMcpServerConfig>,
  running: AtomicBool,
  last_error: StdMutex<Option<String>>,
  server_stop: StdMutex<Option<oneshot::Sender<()>>>,
  server_handle: tokio::sync::Mutex<Option<tauri::async_runtime::JoinHandle<()>>>,
  lifecycle_lock: tokio::sync::Mutex<()>,
  mcp_tasks: LocalMcpTaskMap,
  pending_confirmations: PendingWriteConfirmMap,
  recent_confirm_rejects: StdMutex<HashMap<String, VecDeque<Instant>>>,
  in_flight_write_targets: Arc<StdMutex<HashSet<String>>>,
  audit_log: Arc<StdMutex<VecDeque<McpAuditLogEntry>>>,
}

impl LocalMcpServerRuntime {
  pub fn new(mut initial_cfg: LocalMcpServerConfig) -> Arc<Self> {
    if initial_cfg.port < 1024 {
      initial_cfg.port = default_local_mcp_port();
    }
    initial_cfg.token = initial_cfg.token.trim().to_string();
    CONFIGURED_LOCAL_MCP_PORT.store(initial_cfg.port, Ordering::Relaxed);
    Arc::new(Self {
      config: StdMutex::new(initial_cfg),
      running: AtomicBool::new(false),
      last_error: StdMutex::new(None),
      server_stop: StdMutex::new(None),
      server_handle: tokio::sync::Mutex::new(None),
      lifecycle_lock: tokio::sync::Mutex::new(()),
      mcp_tasks: Arc::new(tokio::sync::Mutex::new(HashMap::new())),
      pending_confirmations: Arc::new(StdMutex::new(HashMap::new())),
      recent_confirm_rejects: StdMutex::new(HashMap::new()),
      in_flight_write_targets: Arc::new(StdMutex::new(HashSet::new())),
      audit_log: Arc::new(StdMutex::new(VecDeque::with_capacity(MCP_AUDIT_LOG_MAX))),
    })
  }

  pub fn current_token(&self) -> String {
    self
      .config
      .lock()
      .map(|g| g.token.trim().to_string())
      .unwrap_or_default()
  }

  pub fn status(&self) -> LocalMcpStatus {
    let cfg = self.config.lock().map(|g| g.clone()).unwrap_or_default();
    let port = if cfg.port >= 1024 { cfg.port } else { default_local_mcp_port() };
    let last_error = self.last_error.lock().ok().and_then(|g| g.clone());
    let pending_confirmations = self
      .pending_confirmations
      .lock()
      .map(|g| g.len())
      .unwrap_or(0);
    LocalMcpStatus {
      supported: true,
      enabled: cfg.enabled,
      running: self.running.load(Ordering::SeqCst),
      port,
      token: cfg.token,
      endpoint: format!("http://127.0.0.1:{port}/mcp"),
      require_write_confirmation: cfg.require_write_confirmation,
      pending_confirmations,
      last_error,
    }
  }

  pub fn require_write_confirmation(&self) -> bool {
    self
      .config
      .lock()
      .map(|g| g.require_write_confirmation)
      .unwrap_or(true)
  }

  pub fn list_pending_confirmations(&self) -> Vec<PendingMcpWriteConfirmation> {
    let mut list: Vec<PendingMcpWriteConfirmation> = self
      .pending_confirmations
      .lock()
      .map(|g| g.values().map(|(item, _)| item.clone()).collect())
      .unwrap_or_default();
    list.sort_by_key(|item| item.created_at_ms);
    list
  }

  pub fn list_audit_log(&self) -> Vec<McpAuditLogEntry> {
    self
      .audit_log
      .lock()
      .map(|g| g.iter().cloned().collect())
      .unwrap_or_default()
  }

  pub fn record_audit(&self, tool_name: &str, is_write: bool, outcome: &str, summary: String) {
    let entry = McpAuditLogEntry {
      id: format!("mcp_log_{}", uuid::Uuid::new_v4().simple()),
      timestamp_ms: now_epoch_ms(),
      tool_name: tool_name.to_string(),
      is_write,
      outcome: outcome.to_string(),
      summary,
    };
    if let Ok(mut guard) = self.audit_log.lock() {
      guard.push_front(entry);
      while guard.len() > MCP_AUDIT_LOG_MAX {
        guard.pop_back();
      }
    }
  }

  fn emit_pending_confirmations(&self, app: &AppHandle) -> bool {
    let list = self.list_pending_confirmations();
    match app.emit("mcp-write-confirmations-changed", &list) {
      Ok(()) => true,
      Err(err) => {
        crate::observability::log_event(
          "WARN",
          "mcp.confirm",
          &format!("emit_failed count={} err={err}", list.len()),
        );
        false
      }
    }
  }

  fn resolve_write_confirmation_inner(
    &self,
    confirmation_id: &str,
    approved: bool,
  ) -> (Result<Vec<PendingMcpWriteConfirmation>, String>, Vec<PendingMcpWriteConfirmation>) {
    let cid = confirmation_id.trim();
    if cid.is_empty() {
      crate::observability::log_event(
        "WARN",
        "mcp.confirm",
        &format!("resolve_invalid_empty_id approved={approved}"),
      );
      let remaining = self.list_pending_confirmations();
      return (Err("确认请求 ID 不能为空".to_string()), remaining);
    }
    let removed = match self.pending_confirmations.lock() {
      Ok(mut guard) => guard.remove(cid),
      Err(_) => {
        crate::observability::log_event(
          "ERROR",
          "mcp.confirm",
          &format!("resolve_lock_poisoned id={cid} approved={approved}"),
        );
        return (Err("确认队列状态异常".to_string()), Vec::new());
      }
    };
    let Some((item, tx)) = removed else {
      let remaining = self.list_pending_confirmations();
      crate::observability::log_event(
        "WARN",
        "mcp.confirm",
        &format!(
          "resolve_not_found id={cid} approved={approved} remaining={}",
          remaining.len()
        ),
      );
      return (
        Err("该 MCP 写操作确认请求已超时、已处理或不存在".to_string()),
        remaining,
      );
    };
    let delivered = tx.send(approved).is_ok();
    let remaining = self.list_pending_confirmations();
    crate::observability::log_event(
      if delivered { "INFO" } else { "WARN" },
      "mcp.confirm",
      &format!(
        "resolve_dispatched id={cid} tool={} approved={approved} delivered={delivered} remaining={}",
        item.tool_name,
        remaining.len()
      ),
    );
    if !delivered {
      return (
        Err("该 MCP 写操作确认请求已超时或客户端已断开".to_string()),
        remaining,
      );
    }
    (Ok(remaining.clone()), remaining)
  }

  pub fn resolve_write_confirmation(
    &self,
    app: &AppHandle,
    confirmation_id: &str,
    approved: bool,
  ) -> Result<Vec<PendingMcpWriteConfirmation>, String> {
    let (res, remaining) = self.resolve_write_confirmation_inner(confirmation_id, approved);
    if let Err(err) = app.emit("mcp-write-confirmations-changed", &remaining) {
      crate::observability::log_event(
        "WARN",
        "mcp.confirm",
        &format!(
          "resolve_emit_failed id={} count={} err={err}",
          confirmation_id.trim(),
          remaining.len()
        ),
      );
    }
    res
  }

  fn is_confirm_throttled(&self, key: &str) -> bool {
    let now = Instant::now();
    let window = Duration::from_secs(MCP_CONFIRM_REJECT_WINDOW_SECS);
    let cooldown = Duration::from_secs(MCP_CONFIRM_REJECT_COOLDOWN_SECS);
    let Ok(mut map) = self.recent_confirm_rejects.lock() else {
      return false;
    };
    let Some(q) = map.get_mut(key) else {
      return false;
    };
    while q.front().is_some_and(|t| now.duration_since(*t) > window) {
      q.pop_front();
    }
    if q.is_empty() {
      map.remove(key);
      return false;
    }
    q.len() >= MCP_CONFIRM_REJECT_LIMIT
      && q.back().is_some_and(|t| now.duration_since(*t) < cooldown)
  }

  fn record_confirm_reject(&self, key: &str) {
    let now = Instant::now();
    let window = Duration::from_secs(MCP_CONFIRM_REJECT_WINDOW_SECS);
    if let Ok(mut map) = self.recent_confirm_rejects.lock() {
      let q = map.entry(key.to_string()).or_default();
      while q.front().is_some_and(|t| now.duration_since(*t) > window) {
        q.pop_front();
      }
      q.push_back(now);
    }
  }

  fn clear_confirm_rejects(&self, key: &str) {
    if let Ok(mut map) = self.recent_confirm_rejects.lock() {
      map.remove(key);
    }
  }

  fn acquire_write_target_guard(&self, key: String) -> Result<WriteTargetGuard, String> {
    let mut guard = self
      .in_flight_write_targets
      .lock()
      .map_err(|_| "写操作并发状态异常".to_string())?;
    if guard.len() >= MCP_MAX_CONCURRENT_WRITES {
      return Err(format!(
        "本地 MCP 并发写操作已达上限（{MCP_MAX_CONCURRENT_WRITES}），请等待当前操作完成后再试"
      ));
    }
    if !guard.insert(key.clone()) {
      return Err("检测到对同一目标的递归或重入 MCP 写操作调用，已拦截防止死循环".to_string());
    }
    Ok(WriteTargetGuard {
      targets: Arc::clone(&self.in_flight_write_targets),
      key,
    })
  }

  pub async fn request_write_confirmation(
    &self,
    app: &AppHandle,
    tool_name: &str,
    risk_level: &str,
    title: String,
    summary: String,
    targets: Vec<String>,
    content_preview: Option<String>,
    mut client_disconnected: Option<watch::Receiver<bool>>,
  ) -> Result<(), String> {
    let require_confirm = self.require_write_confirmation();
    let targets_count = targets.len();
    crate::observability::log_event(
      "INFO",
      "mcp.confirm",
      &format!(
        "request_received tool={tool_name} risk={risk_level} targets={targets_count} require_confirm={require_confirm}"
      ),
    );
    if !require_confirm {
      self.record_audit(tool_name, true, "auto", summary);
      crate::observability::log_event(
        "INFO",
        "mcp.confirm",
        &format!("outcome tool={tool_name} result=auto_approved targets={targets_count}"),
      );
      return Ok(());
    }
    if client_disconnected.as_ref().is_some_and(|rx| *rx.borrow()) {
      self.record_audit(tool_name, true, "cancelled", format!("{summary}（客户端已断连）"));
      crate::observability::log_event(
        "WARN",
        "mcp.confirm",
        &format!("outcome tool={tool_name} result=client_disconnected_pre targets={targets_count}"),
      );
      return Err("MCP 客户端已断开连接，写操作确认已自动取消".to_string());
    }
    let throttle_key = format!("{tool_name}::{}", targets.join("|"));
    if self.is_confirm_throttled(&throttle_key) {
      self.record_audit(
        tool_name,
        true,
        "throttled",
        format!("{summary}（短时间多次拒绝或超时已限流）"),
      );
      crate::observability::log_event(
        "WARN",
        "mcp.confirm",
        &format!("outcome tool={tool_name} result=throttled targets={targets_count}"),
      );
      return Err(
        "该 MCP 写操作短时间内已被连续拒绝或超时多次，已触发防循环熔断，请稍后再试".to_string(),
      );
    }
    let confirmation_id = format!("mcp_cfm_{}", uuid::Uuid::new_v4().simple());
    let started_at = Instant::now();
    let created_at_ms = now_epoch_ms();
    let expires_at_ms = created_at_ms.saturating_add(MCP_WRITE_CONFIRM_TIMEOUT_SECS * 1000);
    let item = PendingMcpWriteConfirmation {
      confirmation_id: confirmation_id.clone(),
      tool_name: tool_name.to_string(),
      risk_level: risk_level.to_string(),
      title,
      summary: summary.clone(),
      targets: targets.clone(),
      content_preview: content_preview.clone(),
      created_at_ms,
      expires_at_ms,
    };
    let (tx, rx) = oneshot::channel::<bool>();
    let queue_len = {
      let mut guard = self
        .pending_confirmations
        .lock()
        .map_err(|_| "确认队列状态异常".to_string())?;
      if guard.values().any(|(existing, _)| {
        existing.tool_name == tool_name
          && existing.targets == targets
          && existing.content_preview == content_preview
      }) {
        crate::observability::log_event(
          "WARN",
          "mcp.confirm",
          &format!(
            "outcome tool={tool_name} result=duplicate_pending queue_len={}",
            guard.len()
          ),
        );
        return Err("相同的 MCP 写操作确认请求已在等待处理中，请先处理当前弹窗".to_string());
      }
      if guard.len() >= MCP_MAX_PENDING_CONFIRMATIONS {
        crate::observability::log_event(
          "WARN",
          "mcp.confirm",
          &format!(
            "outcome tool={tool_name} result=queue_full queue_len={}",
            guard.len()
          ),
        );
        return Err(format!(
          "待处理的 MCP 写操作确认队列已达上限（{MCP_MAX_PENDING_CONFIRMATIONS} 条），请先处理后再试"
        ));
      }
      guard.insert(confirmation_id.clone(), (item, tx));
      guard.len()
    };
    let mut pending_guard = PendingConfirmGuard {
      pending: Arc::clone(&self.pending_confirmations),
      app: app.clone(),
      confirmation_id: confirmation_id.clone(),
      active: true,
    };
    let emit_ok = self.emit_pending_confirmations(app);
    crate::observability::log_event(
      "INFO",
      "mcp.confirm",
      &format!(
        "request_queued id={confirmation_id} tool={tool_name} risk={risk_level} targets={targets_count} queue_len={queue_len} timeout_secs={MCP_WRITE_CONFIRM_TIMEOUT_SECS} emit_ok={emit_ok}"
      ),
    );

    let wait_res = tokio::select! {
      res = tokio::time::timeout(
        Duration::from_secs(MCP_WRITE_CONFIRM_TIMEOUT_SECS),
        rx,
      ) => Some(res),
      _ = async {
        if let Some(ref mut disc_rx) = client_disconnected {
          if *disc_rx.borrow() {
            return;
          }
          while disc_rx.changed().await.is_ok() {
            if *disc_rx.borrow() {
              return;
            }
          }
        }
        std::future::pending::<()>().await
      } => None,
    };

    let elapsed_ms = started_at.elapsed().as_millis();
    match wait_res {
      Some(Ok(Ok(true))) => {
        pending_guard.active = false;
        self.clear_confirm_rejects(&throttle_key);
        self.record_audit(tool_name, true, "allowed", summary);
        crate::observability::log_event(
          "INFO",
          "mcp.confirm",
          &format!(
            "outcome id={confirmation_id} tool={tool_name} result=allowed elapsed_ms={elapsed_ms}"
          ),
        );
        Ok(())
      }
      Some(Ok(Ok(false))) => {
        pending_guard.active = false;
        self.record_confirm_reject(&throttle_key);
        self.record_audit(tool_name, true, "denied", summary);
        crate::observability::log_event(
          "INFO",
          "mcp.confirm",
          &format!(
            "outcome id={confirmation_id} tool={tool_name} result=denied elapsed_ms={elapsed_ms}"
          ),
        );
        Err("用户已拒绝本次本地 MCP 写操作确认".to_string())
      }
      Some(Ok(Err(_))) => {
        drop(pending_guard);
        self.record_confirm_reject(&throttle_key);
        self.record_audit(tool_name, true, "denied", format!("{summary}（确认通道关闭）"));
        crate::observability::log_event(
          "WARN",
          "mcp.confirm",
          &format!(
            "outcome id={confirmation_id} tool={tool_name} result=channel_closed elapsed_ms={elapsed_ms}"
          ),
        );
        Err("本地 MCP 写操作确认已取消".to_string())
      }
      Some(Err(_)) => {
        drop(pending_guard);
        self.record_confirm_reject(&throttle_key);
        self.record_audit(tool_name, true, "timeout", summary);
        crate::observability::log_event(
          "WARN",
          "mcp.confirm",
          &format!(
            "outcome id={confirmation_id} tool={tool_name} result=timeout timeout_secs={MCP_WRITE_CONFIRM_TIMEOUT_SECS} elapsed_ms={elapsed_ms}"
          ),
        );
        Err(format!(
          "等待 Rainbow 客户端人工确认超时（{MCP_WRITE_CONFIRM_TIMEOUT_SECS} 秒），写操作已自动取消"
        ))
      }
      None => {
        drop(pending_guard);
        self.record_confirm_reject(&throttle_key);
        self.record_audit(tool_name, true, "cancelled", format!("{summary}（客户端已断连）"));
        crate::observability::log_event(
          "WARN",
          "mcp.confirm",
          &format!(
            "outcome id={confirmation_id} tool={tool_name} result=client_disconnected elapsed_ms={elapsed_ms}"
          ),
        );
        Err("MCP 客户端已断开连接，写操作确认已自动取消".to_string())
      }
    }
  }

  pub fn stop(&self) {
    if let Ok(mut stop_guard) = self.server_stop.lock() {
      if let Some(tx) = stop_guard.take() {
        let _ = tx.send(());
      }
    }
    let mut drained_count = 0usize;
    if let Ok(mut pending) = self.pending_confirmations.lock() {
      for (_, (_, tx)) in pending.drain() {
        drained_count += 1;
        let _ = tx.send(false);
      }
    }
    if drained_count > 0 {
      crate::observability::log_event(
        "WARN",
        "mcp.confirm",
        &format!("server_stop_drained count={drained_count}"),
      );
    }
    ACTIVE_LOCAL_MCP_PORT.store(0, Ordering::Relaxed);
    self.running.store(false, Ordering::SeqCst);
  }

  pub async fn sync_with_config(
    self: &Arc<Self>,
    app: tauri::AppHandle,
    mgr: Arc<SessionManager>,
    mut next_cfg: LocalMcpServerConfig,
  ) {
    let _guard = self.lifecycle_lock.lock().await;
    self.stop();
    self.emit_pending_confirmations(&app);
    if let Some(prev) = self.server_handle.lock().await.take() {
      let _ = tokio::time::timeout(Duration::from_millis(600), prev).await;
    }
    if next_cfg.port < 1024 {
      next_cfg.port = default_local_mcp_port();
    }
    next_cfg.token = next_cfg.token.trim().to_string();
    if next_cfg.enabled && next_cfg.token.is_empty() {
      next_cfg.token = generate_bridge_token();
    }
    CONFIGURED_LOCAL_MCP_PORT.store(next_cfg.port, Ordering::Relaxed);
    if let Ok(mut g) = self.config.lock() {
      *g = next_cfg.clone();
    }
    if let Ok(mut err_g) = self.last_error.lock() {
      *err_g = None;
    }
    if !next_cfg.enabled {
      return;
    }
    let bound_port = next_cfg.port;
    let bind_addr = format!("127.0.0.1:{bound_port}");
    let listener = match TcpListener::bind(&bind_addr).await {
      Ok(l) => l,
      Err(err) => {
        if let Ok(mut err_g) = self.last_error.lock() {
          *err_g = Some(format!("绑定本地 MCP 端口 {bind_addr} 失败: {err}"));
        }
        return;
      }
    };

    let (stop_tx, mut stop_rx) = oneshot::channel::<()>();
    if let Ok(mut sg) = self.server_stop.lock() {
      *sg = Some(stop_tx);
    }
    ACTIVE_LOCAL_MCP_PORT.store(bound_port, Ordering::Relaxed);
    self.running.store(true, Ordering::SeqCst);
    let rt = Arc::clone(self);
    let expected_token = next_cfg.token.clone();
    let tasks_ref = Arc::clone(&self.mcp_tasks);
    let handle = tauri::async_runtime::spawn(async move {
      loop {
        tokio::select! {
          _ = &mut stop_rx => break,
          accepted = listener.accept() => {
            match accepted {
              Ok((stream, _)) => {
                let app_conn = app.clone();
                let mgr_conn = Arc::clone(&mgr);
                let rt_conn = Arc::clone(&rt);
                let tok = expected_token.clone();
                let tasks_conn = Arc::clone(&tasks_ref);
                tauri::async_runtime::spawn(async move {
                  let _ = handle_local_mcp_http(stream, app_conn, mgr_conn, rt_conn, &tok, tasks_conn).await;
                });
              }
              Err(err) => {
                if let Ok(mut err_g) = rt.last_error.lock() {
                  *err_g = Some(format!("MCP 服务接收连接失败: {err}"));
                }
                break;
              }
            }
          }
        }
      }
      let _ = ACTIVE_LOCAL_MCP_PORT.compare_exchange(
        bound_port,
        0,
        Ordering::Relaxed,
        Ordering::Relaxed,
      );
      rt.running.store(false, Ordering::SeqCst);
    });
    *self.server_handle.lock().await = Some(handle);
  }
}

async fn wait_tcp_client_disconnect<R: AsyncRead + Unpin>(reader: &mut R) {
  let mut buf = [0u8; 64];
  loop {
    match reader.read(&mut buf).await {
      Ok(0) | Err(_) => return,
      Ok(_) => continue,
    }
  }
}

async fn write_http_response<W: AsyncWrite + Unpin>(
  stream: &mut W,
  status: &str,
  body: &str,
) -> Result<(), std::io::Error> {
  let bytes = body.as_bytes();
  let header = format!(
    "HTTP/1.1 {status}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
    bytes.len()
  );
  stream.write_all(header.as_bytes()).await?;
  stream.write_all(bytes).await?;
  stream.flush().await
}

async fn read_http_request<R: AsyncRead + Unpin>(
  stream: &mut R,
) -> Result<(String, HashMap<String, String>, Vec<u8>), String> {
  let mut buf = Vec::with_capacity(4096);
  let mut tmp = [0u8; 2048];
  let header_end = loop {
    if buf.len() > 262_144 {
      return Err("HTTP 请求头过大".to_string());
    }
    let n = tokio::time::timeout(Duration::from_secs(10), stream.read(&mut tmp))
      .await
      .map_err(|_| "读取 HTTP 请求超时".to_string())?
      .map_err(|e| e.to_string())?;
    if n == 0 {
      return Err("连接已关闭".to_string());
    }
    buf.extend_from_slice(&tmp[..n]);
    if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
      break pos;
    }
  };

  let head_str = String::from_utf8_lossy(&buf[..header_end]).to_string();
  let mut lines = head_str.lines();
  let req_line = lines.next().unwrap_or("").to_string();
  let mut headers = HashMap::new();
  for line in lines {
    if let Some((k, v)) = line.split_once(':') {
      headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
    }
  }
  let is_chunked = headers
    .get("transfer-encoding")
    .map(|v| {
      v.split(',')
        .any(|part| part.trim().eq_ignore_ascii_case("chunked"))
    })
    .unwrap_or(false);

  if is_chunked {
    let mut raw = buf[header_end + 4..].to_vec();
    let mut decoded = Vec::new();
    let mut pos = 0usize;
    loop {
      while raw[pos..].windows(2).position(|w| w == b"\r\n").is_none() {
        if raw.len() > 2 * 1024 * 1024 + 65_536 {
          return Err("请求体过大".to_string());
        }
        let n = tokio::time::timeout(Duration::from_secs(10), stream.read(&mut tmp))
          .await
          .map_err(|_| "读取 HTTP 请求体超时".to_string())?
          .map_err(|e| e.to_string())?;
        if n == 0 {
          return Err("分块请求体未完整结束".to_string());
        }
        raw.extend_from_slice(&tmp[..n]);
      }
      let line_rel = raw[pos..].windows(2).position(|w| w == b"\r\n").unwrap();
      let size_line = String::from_utf8_lossy(&raw[pos..pos + line_rel]);
      let size_hex = size_line.split(';').next().unwrap_or("").trim();
      let chunk_len = usize::from_str_radix(size_hex, 16)
        .map_err(|_| "无效的 chunked 长度".to_string())?;
      pos += line_rel + 2;
      if chunk_len == 0 {
        break;
      }
      if decoded.len().saturating_add(chunk_len) > 2 * 1024 * 1024 {
        return Err("请求体过大".to_string());
      }
      while raw.len() < pos + chunk_len + 2 {
        let n = tokio::time::timeout(Duration::from_secs(10), stream.read(&mut tmp))
          .await
          .map_err(|_| "读取 HTTP 请求体超时".to_string())?
          .map_err(|e| e.to_string())?;
        if n == 0 {
          return Err("分块请求体被提前关闭".to_string());
        }
        raw.extend_from_slice(&tmp[..n]);
      }
      decoded.extend_from_slice(&raw[pos..pos + chunk_len]);
      pos += chunk_len + 2;
    }
    return Ok((req_line, headers, decoded));
  }

  let content_len: usize = headers
    .get("content-length")
    .and_then(|v| v.parse().ok())
    .unwrap_or(0);
  if content_len > 2 * 1024 * 1024 {
    return Err("请求体过大".to_string());
  }
  let mut body = buf[header_end + 4..].to_vec();
  while body.len() < content_len {
    let n = tokio::time::timeout(Duration::from_secs(10), stream.read(&mut tmp))
      .await
      .map_err(|_| "读取 HTTP 请求体超时".to_string())?
      .map_err(|e| e.to_string())?;
    if n == 0 {
      break;
    }
    body.extend_from_slice(&tmp[..n]);
  }
  body.truncate(content_len);
  Ok((req_line, headers, body))
}

async fn execute_rainbow_core_mcp_tool(
  app: &AppHandle,
  mgr: &Arc<SessionManager>,
  runtime: &Arc<LocalMcpServerRuntime>,
  tasks: &LocalMcpTaskMap,
  tool_name: &str,
  args: &Value,
  client_disconnected: Option<watch::Receiver<bool>>,
) -> Result<Value, String> {
  match tool_name {
    "list_accounts" => {
      let snap = mgr.get_snapshot().await;
      let provider_filter = args
        .get("provider_id")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
      let only_online = args
        .get("only_online")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
      let warm_set: HashSet<(&str, &str)> = snap
        .warm_accounts
        .iter()
        .map(|k| (k.provider_id.as_str(), k.uuid.as_str()))
        .collect();
      let active_pair = snap
        .active_account
        .as_ref()
        .map(|k| (k.provider_id.as_str(), k.uuid.as_str()));
      let mut items: Vec<Value> = snap
        .accounts
        .iter()
        .filter(|a| {
          provider_filter
            .map(|p| a.provider_id.as_str().eq_ignore_ascii_case(p))
            .unwrap_or(true)
        })
        .filter(|a| !only_online || a.auth_state != AuthState::LoggedOut)
        .map(|a| {
          let pname = snap
            .providers
            .iter()
            .find(|p| p.id == a.provider_id)
            .map(|p| p.name.as_str())
            .unwrap_or_else(|| a.provider_id.as_str());
          let mut v = sanitize_account_for_mcp(a, pname);
          if let Some(obj) = v.as_object_mut() {
            let pair = (a.provider_id.as_str(), a.uuid.as_str());
            obj.insert("is_active".to_string(), json!(active_pair == Some(pair)));
            obj.insert("is_warm".to_string(), json!(warm_set.contains(&pair)));
          }
          v
        })
        .collect();
      let include_ext = provider_filter
        .map(|p| {
          p.eq_ignore_ascii_case("api")
            || p.eq_ignore_ascii_case("cli")
            || p.eq_ignore_ascii_case("external")
        })
        .unwrap_or(true);
      if include_ext {
        for ext in &snap.external_agents {
          let ext_key = ext.account_key();
          if crate::storage::is_local_brain_channel_key(&ext_key) {
            continue;
          }
          let pid = ext_key.provider_id.as_str();
          if let Some(pf) = provider_filter {
            if !pf.eq_ignore_ascii_case("external") && !pid.eq_ignore_ascii_case(pf) {
              continue;
            }
          }
          let pname = if ext.kind == crate::storage::ExternalAgentKind::OpenaiApi {
            "API"
          } else {
            "CLI"
          };
          items.push(json!({
            "provider_id": pid,
            "provider_name": pname,
            "account_uuid": ext.id,
            "alias": ext.name,
            "group_name": Value::Null,
            "auth_state": "logged_in",
            "quota_summary": "",
            "quota_percent": Value::Null,
            "quota_detail": Value::Null,
            "supports_direct_chat": true,
            "capabilities": vec!["text", "attachment"],
            "is_active": false,
            "is_warm": false,
          }));
        }
      }
      runtime.record_audit("list_accounts", false, "allowed", format!("返回 {} 个账号", items.len()));
      Ok(json!({ "count": items.len(), "accounts": items }))
    }
    "get_quota" => {
      let snap = mgr.get_snapshot().await;
      let uid_arg = args.get("account_uuid").and_then(|v| v.as_str());
      let alias_arg = args.get("alias").and_then(|v| v.as_str());
      let pid_arg = args.get("provider_id").and_then(|v| v.as_str());
      let only_low = args
        .get("only_low_or_limited")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
      let now_ms = now_epoch_ms();
      let mut healthy = 0usize;
      let mut low = 0usize;
      let mut limited = 0usize;
      let mut unknown = 0usize;
      let mut quotas: Vec<Value> = Vec::new();
      for acc in &snap.accounts {
        if !account_matches_filters(acc, uid_arg, alias_arg, pid_arg) {
          continue;
        }
        let pname = snap
          .providers
          .iter()
          .find(|p| p.id == acc.provider_id)
          .map(|p| p.name.as_str())
          .unwrap_or_else(|| acc.provider_id.as_str());
        let item = build_account_quota_json(acc, pname, now_ms);
        let status_str = item
          .get("quota_status")
          .and_then(|v| v.as_str())
          .unwrap_or("unknown");
        if only_low && status_str != "low" && status_str != "limited" {
          continue;
        }
        match status_str {
          "healthy" => healthy += 1,
          "low" => low += 1,
          "limited" => limited += 1,
          _ => unknown += 1,
        }
        quotas.push(item);
      }
      runtime.record_audit("get_quota", false, "allowed", format!("查询 {} 个账号额度", quotas.len()));
      Ok(json!({
        "checked_at_ms": now_ms,
        "count": quotas.len(),
        "summary": {
          "total": quotas.len(),
          "healthy": healthy,
          "low": low,
          "limited": limited,
          "unknown": unknown,
        },
        "quotas": quotas,
      }))
    }
    "account_health" => {
      let snap = mgr.get_snapshot().await;
      let uid_arg = args.get("account_uuid").and_then(|v| v.as_str());
      let alias_arg = args.get("alias").and_then(|v| v.as_str());
      let pid_arg = args.get("provider_id").and_then(|v| v.as_str());
      let only_issues = args
        .get("only_issues")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
      let check_proxy = args
        .get("check_proxy")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

      let matched: Vec<&AccountRecord> = snap
        .accounts
        .iter()
        .filter(|acc| account_matches_filters(acc, uid_arg, alias_arg, pid_arg))
        .collect();

      let mut proxy_health_map: HashMap<(String, String), crate::session_manager::AccountProxyHealthResult> =
        HashMap::new();
      if check_proxy {
        let mut distinct_providers: Vec<String> = Vec::new();
        for acc in &matched {
          let pid = acc.provider_id.as_str().to_string();
          if !distinct_providers.contains(&pid) {
            distinct_providers.push(pid);
          }
        }
        for pid in distinct_providers {
          if let Ok(results) = mgr.check_accounts_proxy_health(app, &pid).await {
            for r in results {
              proxy_health_map.insert((r.provider_id.as_str().to_string(), r.uuid.clone()), r);
            }
          }
        }
      }

      let now_ms = now_epoch_ms();
      let warm_set: HashSet<(&str, &str)> = snap
        .warm_accounts
        .iter()
        .map(|k| (k.provider_id.as_str(), k.uuid.as_str()))
        .collect();
      let active_pair = snap
        .active_account
        .as_ref()
        .map(|k| (k.provider_id.as_str(), k.uuid.as_str()));
      let error_map: HashMap<(&str, &str), &crate::session_manager::AccountPageError> = snap
        .account_errors
        .iter()
        .map(|e| ((e.provider_id.as_str(), e.uuid.as_str()), e))
        .collect();
      let pool_name_map: HashMap<&str, &str> = snap
        .proxy_pools
        .iter()
        .map(|p| (p.id.as_str(), p.name.as_str()))
        .collect();

      let mut healthy = 0usize;
      let mut warning = 0usize;
      let mut error_cnt = 0usize;
      let mut offline = 0usize;
      let mut rows: Vec<Value> = Vec::new();
      for acc in matched {
        let pname = snap
          .providers
          .iter()
          .find(|p| p.id == acc.provider_id)
          .map(|p| p.name.as_str())
          .unwrap_or_else(|| acc.provider_id.as_str());
        let pair = (acc.provider_id.as_str(), acc.uuid.as_str());
        let page_err = error_map.get(&pair).copied();
        let pool_name = acc
          .proxy_pool_id
          .as_deref()
          .and_then(|pid| pool_name_map.get(pid).copied());
        let proxy_health = proxy_health_map.get(&(acc.provider_id.as_str().to_string(), acc.uuid.clone()));
        let row = build_account_health_json(
          acc,
          pname,
          now_ms,
          active_pair == Some(pair),
          warm_set.contains(&pair),
          page_err,
          pool_name,
          proxy_health,
        );
        let st = row
          .get("health_status")
          .and_then(|v| v.as_str())
          .unwrap_or("healthy");
        if only_issues && st == "healthy" {
          continue;
        }
        match st {
          "healthy" => healthy += 1,
          "warning" => warning += 1,
          "error" => error_cnt += 1,
          _ => offline += 1,
        }
        rows.push(row);
      }
      runtime.record_audit("account_health", false, "allowed", format!("健康检查 {} 个账号", rows.len()));
      Ok(json!({
        "checked_at_ms": now_ms,
        "count": rows.len(),
        "summary": {
          "total": rows.len(),
          "healthy": healthy,
          "warning": warning,
          "error": error_cnt,
          "offline": offline,
        },
        "accounts": rows,
      }))
    }
    "open_account" => {
      let snap = mgr.get_snapshot().await;
      let uid_arg = args.get("account_uuid").and_then(|v| v.as_str());
      let alias_arg = args.get("alias").and_then(|v| v.as_str());
      let pid_arg = args.get("provider_id").and_then(|v| v.as_str());
      let focus_window = args
        .get("focus_window")
        .and_then(|v| v.as_bool())
        .unwrap_or(true);
      let (pid, uuid, alias, pname) = match resolve_mcp_target_account_at(
        &snap.accounts,
        &snap.external_agents,
        uid_arg,
        alias_arg,
        pid_arg,
        McpAccountResolveMode::Open,
        now_epoch_ms(),
      )? {
        ResolvedMcpTarget::External(ext) => {
          let ek = ext.account_key();
          let pn = if ext.kind == crate::storage::ExternalAgentKind::OpenaiApi {
            "API".to_string()
          } else {
            "CLI".to_string()
          };
          (ek.provider_id.as_str().to_string(), ext.id.clone(), ext.name.clone(), pn)
        }
        ResolvedMcpTarget::Protocol(acc) => {
          let pid = acc.provider_id.as_str().to_string();
          let pn = snap
            .providers
            .iter()
            .find(|p| p.id == acc.provider_id)
            .map(|p| p.name.clone())
            .unwrap_or_else(|| pid.clone());
          (pid, acc.uuid.clone(), acc.alias.clone(), pn)
        }
      };

      let _write_target_guard =
        runtime.acquire_write_target_guard(format!("open:{pid}:{uuid}"))?;
      runtime
        .request_write_confirmation(
          app,
          "open_account",
          "write",
          format!("打开账号「{alias}」"),
          format!("外部 MCP 请求切换并打开 {pname} 账号「{alias}」"),
          vec![format!("{pname} · {alias}")],
          None,
          client_disconnected,
        )
        .await?;

      let _ = mgr.switch_account(app, &pid, &uuid).await?;
      if focus_window {
        if let Some(win) = app.get_window("main") {
          let _ = win.unminimize();
          let _ = win.show();
          let _ = win.set_focus();
        }
      }
      Ok(json!({
        "ok": true,
        "opened": {
          "provider_id": pid,
          "provider_name": pname,
          "account_uuid": uuid,
          "alias": alias,
          "focused": focus_window,
        }
      }))
    }
    "send_message" => {
      let content = args
        .get("content")
        .or_else(|| args.get("prompt"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "缺少必填参数 content（或 prompt）".to_string())?;
      let snap_before = mgr.get_snapshot().await;
      let uid_arg = args.get("account_uuid").and_then(|v| v.as_str());
      let alias_arg = args.get("alias").and_then(|v| v.as_str());
      let pid_arg = args.get("provider_id").and_then(|v| v.as_str());
      if uid_arg
        .map(str::trim)
        .is_some_and(|u| u == crate::storage::local_brain_channel_uuid())
      {
        return Err("不能递归调用内置大脑自身".to_string());
      }
      let (pid, target_uuid, target_alias, pname) = match resolve_mcp_target_account_at(
        &snap_before.accounts,
        &snap_before.external_agents,
        uid_arg,
        alias_arg,
        pid_arg,
        McpAccountResolveMode::SendMessage,
        now_epoch_ms(),
      )? {
        ResolvedMcpTarget::External(ext) => {
          let ek = ext.account_key();
          let pn = if ext.kind == crate::storage::ExternalAgentKind::OpenaiApi {
            "API".to_string()
          } else {
            "CLI".to_string()
          };
          (ek.provider_id.as_str().to_string(), ext.id.clone(), ext.name.clone(), pn)
        }
        ResolvedMcpTarget::Protocol(acc) => {
          let pn = snap_before
            .providers
            .iter()
            .find(|p| p.id == acc.provider_id)
            .map(|p| p.name.clone())
            .unwrap_or_else(|| acc.provider_id.as_str().to_string());
          (acc.provider_id.as_str().to_string(), acc.uuid.clone(), acc.alias.clone(), pn)
        }
      };
      let app_data_dir = app.path().app_data_dir().ok();
      let validated_atts =
        validate_local_attachment_paths_for_mcp(args, app_data_dir.as_deref())?;
      let att_count = validated_atts.len();
      let preview = if att_count > 0 {
        format!("{}（含 {} 个本地附件）", clip_preview_text(content, 160), att_count)
      } else {
        clip_preview_text(content, 180)
      };

      let _write_target_guard =
        runtime.acquire_write_target_guard(format!("direct:{pid}:{target_uuid}"))?;
      runtime
        .request_write_confirmation(
          app,
          "send_message",
          "write",
          format!("向「{target_alias}」发送消息"),
          format!("外部 MCP 请求向 {pname} 账号「{target_alias}」发送消息"),
          vec![format!("{pname} · {target_alias}")],
          Some(preview),
          client_disconnected,
        )
        .await?;

      let attachments = read_validated_mcp_attachments(validated_atts, app_data_dir).await?;
      let snap_pre_send = mgr.get_snapshot().await;
      let prev_ids: HashSet<String> = snap_pre_send
        .cue_direct_chats
        .iter()
        .find(|c| {
          c.provider_id
            .as_ref()
            .map(|p| p.as_str())
            .unwrap_or("cue")
            == pid
            && c.account_uuid == target_uuid
        })
        .map(|c| c.messages.iter().map(|m| m.id.clone()).collect())
        .unwrap_or_default();

      let snap_after =
        Box::pin(mgr.send_direct_message(app, &pid, &target_uuid, content, attachments)).await?;
      let assistant_msg_id = snap_after
        .cue_direct_chats
        .iter()
        .find(|c| {
          c.provider_id
            .as_ref()
            .map(|p| p.as_str())
            .unwrap_or("cue")
            == pid
            && c.account_uuid == target_uuid
        })
        .and_then(|c| {
          c.messages
            .iter()
            .rev()
            .find(|m| m.role != "user" && !prev_ids.contains(&m.id))
            .or_else(|| c.messages.iter().rev().find(|m| m.role != "user"))
            .map(|m| m.id.clone())
        })
        .ok_or_else(|| "消息已提交但未找到回复消息记录".to_string())?;

      let task_id = format!("mcp_{}", uuid::Uuid::new_v4().simple());
      let rec = LocalMcpTaskRecord {
        task_id: task_id.clone(),
        kind: "direct".to_string(),
        provider_id: pid,
        account_uuid: target_uuid,
        account_alias: target_alias,
        group_id: String::new(),
        user_msg_id: String::new(),
        assistant_msg_id,
        created_at_ms: now_epoch_ms(),
      };
      store_mcp_task(tasks, rec.clone()).await;

      let wait_secs = args
        .get("wait_timeout_secs")
        .and_then(|v| v.as_u64())
        .unwrap_or(90)
        .min(600);
      if wait_secs == 0 {
        return Ok(json!({
          "task_id": task_id,
          "status": "submitted",
          "account": {
            "provider_id": rec.provider_id,
            "account_uuid": rec.account_uuid,
            "alias": rec.account_alias,
          }
        }));
      }
      let deadline = tokio::time::Instant::now() + Duration::from_secs(wait_secs);
      loop {
        let cur = snapshot_task_result(app, mgr, &rec).await;
        if cur.get("done").and_then(|v| v.as_bool()).unwrap_or(false)
          || tokio::time::Instant::now() >= deadline
        {
          return Ok(cur);
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
      }
    }
    "broadcast" => {
      let content = args
        .get("content")
        .or_else(|| args.get("prompt"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "缺少必填参数 content（或 prompt）".to_string())?;
      let provider_filter = args
        .get("provider_id")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
      let only_online = args
        .get("only_online")
        .and_then(|v| v.as_bool())
        .unwrap_or(true);
      let target_filters: Vec<String> = args
        .get("targets")
        .and_then(|v| v.as_array())
        .map(|arr| {
          arr
            .iter()
            .filter_map(|x| x.as_str().map(str::trim))
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .collect()
        })
        .unwrap_or_default();

      let snap = mgr.get_snapshot().await;
      let resolved = collect_mcp_broadcast_targets(
        &snap.accounts,
        &snap.external_agents,
        &snap.providers,
        provider_filter,
        only_online,
        &target_filters,
      );

      if resolved.is_empty() {
        return Err("未匹配到可群发的已登录协议账号或外部 API/CLI 成员".to_string());
      }

      let app_data_dir = app.path().app_data_dir().ok();
      let validated_atts =
        validate_local_attachment_paths_for_mcp(args, app_data_dir.as_deref())?;
      let target_labels: Vec<String> = resolved
        .iter()
        .map(|(_, _, alias, pname)| format!("{pname} · {alias}"))
        .collect();
      let att_count = validated_atts.len();
      let preview = if att_count > 0 {
        format!("{}（含 {} 个本地附件）", clip_preview_text(content, 160), att_count)
      } else {
        clip_preview_text(content, 180)
      };

      let _write_target_guard =
        runtime.acquire_write_target_guard("broadcast:all".to_string())?;
      runtime
        .request_write_confirmation(
          app,
          "broadcast",
          "high_write",
          format!("一键群发至 {} 个账号", resolved.len()),
          format!("外部 MCP 请求向 {} 个账号群发消息", resolved.len()),
          target_labels,
          Some(preview),
          client_disconnected,
        )
        .await?;

      let attachments = read_validated_mcp_attachments(validated_atts, app_data_dir).await?;

      let mut succeeded = 0usize;
      let mut failed = 0usize;
      let mut results: Vec<Value> = Vec::with_capacity(resolved.len());
      for (pid, uuid, alias, pname) in resolved {
        let prev_snap = mgr.get_snapshot().await;
        let prev_ids: HashSet<String> = prev_snap
          .cue_direct_chats
          .iter()
          .find(|c| {
            c.provider_id
              .as_ref()
              .map(|p| p.as_str())
              .unwrap_or("cue")
              == pid
              && c.account_uuid == uuid
          })
          .map(|c| c.messages.iter().map(|m| m.id.clone()).collect())
          .unwrap_or_default();

        match Box::pin(mgr.send_direct_message(app, &pid, &uuid, content, attachments.clone())).await
        {
          Ok(snap_after) => {
            succeeded += 1;
            let assistant_msg_id = snap_after
              .cue_direct_chats
              .iter()
              .find(|c| {
                c.provider_id
                  .as_ref()
                  .map(|p| p.as_str())
                  .unwrap_or("cue")
                  == pid
                  && c.account_uuid == uuid
              })
              .and_then(|c| {
                c.messages
                  .iter()
                  .rev()
                  .find(|m| m.role != "user" && !prev_ids.contains(&m.id))
                  .or_else(|| c.messages.iter().rev().find(|m| m.role != "user"))
                  .map(|m| m.id.clone())
              })
              .unwrap_or_default();
            let stored_task_id = if !assistant_msg_id.is_empty() {
              let task_id = format!("mcp_{}", uuid::Uuid::new_v4().simple());
              store_mcp_task(
                tasks,
                LocalMcpTaskRecord {
                  task_id: task_id.clone(),
                  kind: "direct".to_string(),
                  provider_id: pid.clone(),
                  account_uuid: uuid.clone(),
                  account_alias: alias.clone(),
                  group_id: String::new(),
                  user_msg_id: String::new(),
                  assistant_msg_id,
                  created_at_ms: now_epoch_ms(),
                },
              )
              .await;
              Some(task_id)
            } else {
              None
            };
            results.push(json!({
              "provider_id": pid,
              "provider_name": pname,
              "account_uuid": uuid,
              "alias": alias,
              "ok": true,
              "task_id": stored_task_id,
              "error": Value::Null,
            }));
          }
          Err(err) => {
            failed += 1;
            results.push(json!({
              "provider_id": pid,
              "provider_name": pname,
              "account_uuid": uuid,
              "alias": alias,
              "ok": false,
              "task_id": Value::Null,
              "error": err,
            }));
          }
        }
      }
      Ok(json!({
        "total": succeeded + failed,
        "succeeded": succeeded,
        "failed": failed,
        "results": results,
      }))
    }
    other => Err(format!("未知的 Rainbow MCP 工具: {other}")),
  }
}

async fn handle_local_mcp_http(
  stream: TcpStream,
  app: tauri::AppHandle,
  mgr: Arc<SessionManager>,
  runtime: Arc<LocalMcpServerRuntime>,
  expected_token: &str,
  tasks: LocalMcpTaskMap,
) -> Result<(), String> {
  let (mut read_half, mut write_half) = stream.into_split();
  let (req_line, headers, body) = read_http_request(&mut read_half).await?;
  let auth_header = headers.get("authorization").map(String::as_str).unwrap_or("");
  let presented_token = auth_header
    .strip_prefix("Bearer ")
    .or_else(|| auth_header.strip_prefix("bearer "))
    .map(str::trim)
    .unwrap_or("");
  if expected_token.is_empty() || !constant_time_eq(presented_token, expected_token) {
    let _ = write_http_response(&mut write_half, "401 Unauthorized", r#"{"error":"unauthorized"}"#).await;
    return Ok(());
  }
  if req_line.starts_with("GET ") {
    let _ = write_http_response(
      &mut write_half,
      "200 OK",
      &json!({ "ok": true, "server": "rainbow-desktop", "protocol": "mcp-jsonrpc-2.0" }).to_string(),
    )
    .await;
    return Ok(());
  }
  let req: Value = match serde_json::from_slice(&body) {
    Ok(v) => v,
    Err(err) => {
      let _ = write_http_response(
        &mut write_half,
        "400 Bad Request",
        &json!({ "jsonrpc": "2.0", "id": Value::Null, "error": { "code": -32700, "message": err.to_string() } }).to_string(),
      )
      .await;
      return Ok(());
    }
  };

  let id = req.get("id").cloned().unwrap_or(Value::Null);
  let method = req.get("method").and_then(|v| v.as_str()).unwrap_or("");
  let params = req.get("params").cloned().unwrap_or_else(|| json!({}));

  if method == "notifications/initialized" || id.is_null() {
    let _ = write_http_response(&mut write_half, "202 Accepted", "{}").await;
    return Ok(());
  }

  let reply = match method {
    "initialize" => json!({
      "jsonrpc": "2.0",
      "id": id,
      "result": {
        "protocolVersion": "2024-11-05",
        "capabilities": { "tools": {} },
        "serverInfo": { "name": "rainbow-desktop", "version": env!("CARGO_PKG_VERSION") }
      }
    }),
    "tools/list" => {
      let mut all_tools = rainbow_core_mcp_tools_to_mcp_list();
      all_tools.extend(diehao_tools_to_mcp_list());
      all_tools.extend(desktop_tools_to_mcp_list());
      json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": { "tools": all_tools }
      })
    }
    "tools/call" => {
      let (disconnect_tx, disconnect_rx) = watch::channel(false);
      let _disconnect_watcher = AbortOnDrop(tauri::async_runtime::spawn(async move {
        wait_tcp_client_disconnect(&mut read_half).await;
        let _ = disconnect_tx.send(true);
      }));
      let tool_name = params.get("name").and_then(|v| v.as_str()).unwrap_or("");
      let tool_args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
      if is_rainbow_core_mcp_tool(tool_name) {
        match execute_rainbow_core_mcp_tool(
          &app,
          &mgr,
          &runtime,
          &tasks,
          tool_name,
          &tool_args,
          Some(disconnect_rx),
        )
        .await
        {
          Ok(val) => json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": {
              "content": [{ "type": "text", "text": serde_json::to_string_pretty(&val).unwrap_or_else(|_| val.to_string()) }],
              "isError": false
            }
          }),
          Err(err) => json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": {
              "content": [{ "type": "text", "text": err }],
              "isError": true
            }
          }),
        }
      } else if tool_name.starts_with("diehao_") {
        if !is_known_diehao_mcp_tool(tool_name) {
          let err = format!("未知或未启用的叠号 MCP 工具: {tool_name}");
          runtime.record_audit(tool_name, false, "error", err.clone());
          json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": {
              "content": [{ "type": "text", "text": err }],
              "isError": true
            }
          })
        } else {
          let app_data_dir = app.path().app_data_dir().ok();
          let att_precheck =
            validate_local_attachment_paths_for_mcp(&tool_args, app_data_dir.as_deref());
          let confirm_gate: Result<Option<WriteTargetGuard>, String> = match att_precheck {
            Err(err) => {
              runtime.record_audit(tool_name, is_mcp_write_tool(tool_name), "denied", err.clone());
              Err(err)
            }
            Ok(_) if is_mcp_write_tool(tool_name) => {
              let target_hint = tool_args
                .get("account_uuid")
                .or_else(|| tool_args.get("group_id"))
                .or_else(|| tool_args.get("alias"))
                .or_else(|| tool_args.get("group_name"))
                .or_else(|| tool_args.get("id"))
                .or_else(|| tool_args.get("title"))
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("default");
              match runtime.acquire_write_target_guard(format!("diehao:{tool_name}:{target_hint}")) {
                Err(err) => Err(err),
                Ok(write_guard) => {
                  let preview = tool_args
                    .get("prompt")
                    .or_else(|| tool_args.get("content"))
                    .or_else(|| tool_args.get("title"))
                    .and_then(|v| v.as_str())
                    .map(|s| clip_preview_text(s, 160));
                  let summary = summarize_brain_orchestration_tool(tool_name, &tool_args);
                  runtime
                    .request_write_confirmation(
                      &app,
                      tool_name,
                      "write",
                      format!("执行本地 MCP 写工具：{tool_name}"),
                      summary,
                      vec![tool_name.to_string()],
                      preview,
                      Some(disconnect_rx),
                    )
                    .await
                    .map(|()| Some(write_guard))
                }
              }
            }
            Ok(_) => {
              runtime.record_audit(tool_name, false, "allowed", format!("只读调用 {tool_name}"));
              Ok(None)
            }
          };
          match confirm_gate {
            Err(err) => json!({
              "jsonrpc": "2.0",
              "id": id,
              "result": {
                "content": [{ "type": "text", "text": err }],
                "isError": true
              }
            }),
            Ok(_write_guard) => match execute_diehao_mcp_tool(&app, &mgr, &tasks, tool_name, &tool_args).await {
              Ok(val) => json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": {
                  "content": [{ "type": "text", "text": serde_json::to_string_pretty(&val).unwrap_or_else(|_| val.to_string()) }],
                  "isError": false
                }
              }),
              Err(err) => {
                runtime.record_audit(tool_name, is_mcp_write_tool(tool_name), "error", clip_preview_text(&err, 120));
                json!({
                  "jsonrpc": "2.0",
                  "id": id,
                  "result": {
                    "content": [{ "type": "text", "text": err }],
                    "isError": true
                  }
                })
              }
            },
          }
        }
      } else if is_local_mcp_desktop_tool(tool_name) {
        let cu_settings = mgr.get_computer_use_settings().await;
        let risk = classify_tool_risk(tool_name, &tool_args);
        let is_write = risk != DesktopToolRisk::ReadOnly;
        let summary = summarize_tool_call(tool_name, &tool_args);
        if !cu_settings.enabled {
          let err = "叠号中尚未开启「允许 AI 助手控制当前电脑」开关。";
          runtime.record_audit(tool_name, is_write, "denied", format!("{summary}（未开启桌面控制）"));
          json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": {
              "content": [{ "type": "text", "text": err }],
              "isError": true
            }
          })
        } else if let Some(policy_err) = match (risk, cu_settings.approval_mode) {
          (DesktopToolRisk::ReadOnly, _) => None,
          (_, ComputerUseApprovalMode::AlwaysAsk) => Some("本地 MCP 通道处于「每次询问」安全模式，仅允许只读工具，请在叠号设置中调整权限策略后再调用。"),
          (DesktopToolRisk::HighRisk, ComputerUseApprovalMode::AutoGuiAskShell) => Some("本地 MCP 通道当前仅允许只读与常规桌面操作，高危操作（Shell/写文件/无头渲染）需要开启「完全自动」模式。"),
          _ => None,
        } {
          runtime.record_audit(tool_name, is_write, "denied", format!("{summary}（受权限策略拦截）"));
          json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": {
              "content": [{ "type": "text", "text": policy_err }],
              "isError": true
            }
          })
        } else {
          let desktop_gate: Result<Option<WriteTargetGuard>, String> = if is_write {
            match runtime.acquire_write_target_guard(format!("desktop:{tool_name}")) {
              Err(err) => Err(err),
              Ok(write_guard) => {
                let risk_level = if risk == DesktopToolRisk::HighRisk {
                  "high_write"
                } else {
                  "write"
                };
                let preview = serde_json::to_string(&tool_args)
                  .ok()
                  .map(|s| clip_preview_text(&s, 180));
                runtime
                  .request_write_confirmation(
                    &app,
                    tool_name,
                    risk_level,
                    format!("执行本地桌面控制工具：{tool_name}"),
                    summary.clone(),
                    vec![tool_name.to_string()],
                    preview,
                    Some(disconnect_rx),
                  )
                  .await
                  .map(|()| Some(write_guard))
              }
            }
          } else {
            runtime.record_audit(tool_name, false, "allowed", summary.clone());
            Ok(None)
          };
          match desktop_gate {
            Err(err) => json!({
              "jsonrpc": "2.0",
              "id": id,
              "result": {
                "content": [{ "type": "text", "text": err }],
                "isError": true
              }
            }),
            Ok(_write_guard) => {
              match crate::desktop_tools::execute_desktop_tool_with_caller(
                tool_name,
                &tool_args,
                &cu_settings,
                Some("本地 MCP"),
              )
              .await
              {
                Ok(out) => {
                  let mut contents = vec![json!({ "type": "text", "text": out.text })];
                  if let Some(b64) = out.screenshot_jpeg_b64 {
                    contents.push(json!({
                      "type": "image",
                      "data": b64,
                      "mimeType": "image/jpeg"
                    }));
                  }
                  json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": { "content": contents, "isError": false }
                  })
                }
                Err(err) => {
                  runtime.record_audit(tool_name, is_write, "error", clip_preview_text(&err, 120));
                  json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": {
                      "content": [{ "type": "text", "text": err }],
                      "isError": true
                    }
                  })
                }
              }
            }
          }
        }
      } else {
        let err = format!("未知的本地 MCP 工具: {tool_name}");
        runtime.record_audit(tool_name, false, "error", err.clone());
        json!({
          "jsonrpc": "2.0",
          "id": id,
          "result": {
            "content": [{ "type": "text", "text": err }],
            "isError": true
          }
        })
      }
    }
    other => json!({
      "jsonrpc": "2.0",
      "id": id,
      "error": { "code": -32601, "message": format!("Method not found: {other}") }
    }),
  };

  let _ = write_http_response(&mut write_half, "200 OK", &reply.to_string()).await;
  Ok(())
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn mcp_tool_namespacing_sanitizes_and_deduplicates() {
    let mut used = HashMap::new();
    let cfg = McpServerConfig {
      id: "playwright.local".to_string(),
      name: "Playwright".to_string(),
      enabled: true,
      transport: McpTransportKind::Stdio,
      command: "npx".to_string(),
      args: vec![],
      url: String::new(),
      bearer_token: String::new(),
    };
    let n1 = build_namespaced_tool_name(&cfg.id, "browser:navigate", &mut used);
    assert_eq!(n1, "mcp__playwright_local__browser_navigate");
    used.insert(
      n1.clone(),
      DiscoveredMcpBinding {
        server: cfg.clone(),
        remote_name: "browser:navigate".to_string(),
      },
    );
    let n2 = build_namespaced_tool_name(&cfg.id, "browser:navigate", &mut used);
    assert_eq!(n2, "mcp__playwright_local__browser_navigate_2");
  }

  #[test]
  fn parse_sse_or_json_rpc_handles_both_formats() {
    let direct = parse_sse_or_json_rpc(r#"{"jsonrpc":"2.0","id":2,"result":{"ok":true}}"#, 2)
      .expect("direct json should parse");
    assert_eq!(direct["result"]["ok"], true);

    let sse = "event: message\ndata: {\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{\"tools\":[{\"name\":\"ping\"}]}}\n\n";
    let parsed_sse = parse_sse_or_json_rpc(sse, 2).expect("sse json should parse");
    assert_eq!(parsed_sse["result"]["tools"][0]["name"], "ping");
  }

  #[test]
  fn desktop_tools_convert_to_mcp_schema_cleanly() {
    let list = desktop_tools_to_mcp_list();
    assert!(list.iter().any(|t| t["name"] == "desktop_browser"));
    assert!(list.iter().any(|t| t["inputSchema"]["type"] == "object"));
    assert!(!list.iter().any(|t| t["name"] == "desktop_send_file"));
    assert!(!is_local_mcp_desktop_tool("desktop_send_file"));
    assert!(!is_local_mcp_desktop_tool("unknown_tool_xyz"));
  }

  #[test]
  fn diehao_mcp_tools_list_and_account_sanitization() {
    let tools = diehao_tools_to_mcp_list();
    #[cfg(has_local_extensions)]
    assert_eq!(tools.len(), 12);
    #[cfg(not(has_local_extensions))]
    assert_eq!(tools.len(), 8);
    for expected in [
      "diehao_list_accounts",
      "diehao_ask_account",
      "diehao_start_task",
      "diehao_get_task",
      "diehao_list_groups",
      "diehao_send_group",
      "diehao_list_notes",
      "diehao_upsert_note",
    ] {
      assert!(tools.iter().any(|t| t["name"] == expected), "missing {expected}");
    }
    #[cfg(has_local_extensions)]
    for expected in [
      "diehao_studio_list_projects",
      "diehao_studio_create_workflow",
      "diehao_studio_run_workflow",
      "diehao_studio_get_status",
    ] {
      assert!(tools.iter().any(|t| t["name"] == expected), "missing {expected}");
    }
    #[cfg(not(has_local_extensions))]
    for excluded in [
      "diehao_studio_list_projects",
      "diehao_studio_create_workflow",
      "diehao_studio_run_workflow",
      "diehao_studio_get_status",
    ] {
      assert!(!tools.iter().any(|t| t["name"] == excluded), "unexpected {excluded}");
    }
    let acc = AccountRecord {
      provider_id: crate::providers::ProviderId::muse(),
      uuid: "u-123".to_string(),
      alias: "测试号".to_string(),
      account_email: None,
      group_name: None,
      created_at_ms: 0,
      auto_alias: false,
      proxy_url: Some("http://user:pass@127.0.0.1:7890".to_string()),
      proxy_via_relay: false,
      proxy_relay_url: None,
      proxy_skip_system_proxy: false,
      proxy_pool_id: None,
      proxy_pool_node_id: None,
      proxy_session_nonce: Some("secret-nonce".to_string()),
      timezone: None,
      avatar_url: None,
      quota_text: Some("剩余 80%".to_string()),
      quota_percent: Some(80),
      quota_detail: None,
      auth_state: AuthState::Authenticated,
      auth_updated_at_ms: 0,
      cookie_expires_at_ms: Some(123456),
      cookie_session_only: false,
      lightweight_chat: false,
      cue_agents: vec![],
      active_cue_agent_uid: None,
      video_quota_cooldown_until_ms: None,
    };
    let clean = sanitize_account_for_mcp(&acc, "Muse");
    let raw = clean.to_string().to_lowercase();
    assert!(!raw.contains("cookie"));
    assert!(!raw.contains("token"));
    assert!(!raw.contains("proxy"));
    assert!(!raw.contains("secret-nonce"));
    assert_eq!(clean["account_uuid"], "u-123");
    assert_eq!(clean["auth_state"], "logged_in");
    assert_eq!(clean["quota_percent"], 80);
    assert_eq!(clean["quota_remaining_percent"], 80);
    assert_eq!(clean["quota_used_percent"], 20);
  }

  #[test]
  fn sanitize_mcp_input_schema_strips_dollar_schema_and_ensures_object() {
    let raw = json!({
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "properties": { "url": { "type": "string" } },
      "required": ["url"]
    });
    let clean = sanitize_mcp_input_schema(raw);
    assert!(clean.get("$schema").is_none());
    assert_eq!(clean["type"], "object");
    assert_eq!(clean["properties"]["url"]["type"], "string");

    let empty = sanitize_mcp_input_schema(Value::Null);
    assert_eq!(empty["type"], "object");
    assert!(empty["properties"].is_object());
  }

  #[cfg(all(desktop, unix))]
  #[tokio::test]
  async fn stdio_mcp_session_persists_state_across_multiple_tool_calls() {
    let script = r#"
count=0
while IFS= read -r line; do
  case "$line" in
    *'"method":"notifications/initialized"'*) continue ;;
  esac
  id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9][0-9]*\).*/\1/p')
  case "$line" in
    *'"method":"initialize"'*)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"protocolVersion":"2024-11-05","capabilities":{}}}\n' "$id"
      ;;
    *'"method":"tools/list"'*)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"tools":[{"name":"bump","description":"Increment counter","inputSchema":{"$schema":"http://json-schema.org/draft-07/schema#","type":"object","properties":{}}}]}}\n' "$id"
      ;;
    *'"method":"tools/call"'*)
      count=$((count + 1))
      printf '{"jsonrpc":"2.0","id":%s,"result":{"content":[{"type":"text","text":"count=%s"}]}}\n' "$id" "$count"
      ;;
  esac
done
"#;
    let cfg = McpServerConfig {
      id: "counter".to_string(),
      name: "Counter".to_string(),
      enabled: true,
      transport: McpTransportKind::Stdio,
      command: "sh".to_string(),
      args: vec!["-c".to_string(), script.to_string()],
      url: String::new(),
      bearer_token: String::new(),
    };
    let pool = McpClientPool::new();
    let (schemas, bindings, warnings) = pool.discover_enabled_tools(&[cfg]).await;
    assert!(warnings.is_empty(), "unexpected warnings: {warnings:?}");
    assert_eq!(schemas.len(), 1);
    assert!(schemas[0]["function"]["parameters"].get("$schema").is_none());
    let binding = bindings.get("mcp__counter__bump").expect("bump binding");
    let first = pool.call_tool(binding, json!({})).await.expect("call 1");
    let second = pool.call_tool(binding, json!({})).await.expect("call 2");
    assert_eq!(first, "count=1");
    assert_eq!(second, "count=2");
  }

  #[test]
  fn brain_orchestration_schemas_cover_whitelisted_tools() {
    let schemas = brain_orchestration_tool_schemas();
    let names: Vec<&str> = schemas
      .iter()
      .filter_map(|v| v["function"]["name"].as_str())
      .collect();
    assert_eq!(names.len(), 6);
    for expected in [
      "diehao_list_accounts",
      "diehao_ask_account",
      "diehao_start_task",
      "diehao_get_task",
      "diehao_list_groups",
      "diehao_send_group",
    ] {
      assert!(names.contains(&expected), "missing {expected}");
    }
    for item in &schemas {
      assert_eq!(item["type"], "function");
      assert!(item["function"]["parameters"].is_object());
    }
  }

  #[test]
  fn parse_and_strip_brain_dispatch_blocks_filters_and_caps() {
    let sample = r#"我先查一下账号再派发任务：

```brain_dispatch
{"tool":"diehao_list_accounts","args":{"only_online":true}}
```

```brain_dispatch
[
  {"tool":"diehao_upsert_note","args":{"title":"forbidden","content":"x"}},
  {"tool":"diehao_ask_account","args":{"alias":"Muse1","prompt":"hello"}},
  {"tool":"diehao_list_groups"},
  {"tool":"diehao_send_group","args":{"group_name":"dev","content":"go"}},
  {"tool":"diehao_get_task","args":{"task_id":"mcp_1"}}
]
```

稍等片刻。"#;
    let parsed = parse_brain_dispatch_blocks(sample);
    assert_eq!(parsed.len(), 4);
    assert_eq!(parsed[0].0, "diehao_list_accounts");
    assert_eq!(parsed[1].0, "diehao_ask_account");
    assert_eq!(parsed[2].0, "diehao_list_groups");
    assert_eq!(parsed[3].0, "diehao_send_group");

    let stripped = strip_brain_dispatch_blocks_for_display(sample);
    assert!(!stripped.contains("brain_dispatch"));
    assert!(!stripped.contains("diehao_list_accounts"));
    assert!(stripped.contains("我先查一下账号再派发任务："));
    assert!(stripped.contains("稍等片刻。"));
  }

  #[test]
  fn rainbow_core_mcp_tools_cover_six_tools_and_write_classification() {
    let tools = rainbow_core_mcp_tools_to_mcp_list();
    assert_eq!(tools.len(), 6);
    for expected in [
      "list_accounts",
      "get_quota",
      "account_health",
      "open_account",
      "send_message",
      "broadcast",
    ] {
      assert!(tools.iter().any(|t| t["name"] == expected), "missing {expected}");
      assert!(is_rainbow_core_mcp_tool(expected));
    }
    assert!(!is_mcp_write_tool("list_accounts"));
    assert!(!is_mcp_write_tool("get_quota"));
    assert!(!is_mcp_write_tool("account_health"));
    assert!(is_mcp_write_tool("open_account"));
    assert!(is_mcp_write_tool("send_message"));
    assert!(is_mcp_write_tool("broadcast"));

    let cfg = LocalMcpServerConfig::default();
    assert!(!cfg.enabled, "local MCP must default to disabled");
    assert!(cfg.require_write_confirmation, "write confirmation must default to enabled");
  }

  #[test]
  fn quota_and_health_json_strip_sensitive_credentials() {
    let acc = AccountRecord {
      provider_id: crate::providers::ProviderId::muse(),
      uuid: "u-health-1".to_string(),
      alias: "Muse主号".to_string(),
      account_email: Some("hidden@example.com".to_string()),
      group_name: Some("主力组".to_string()),
      created_at_ms: 0,
      auto_alias: false,
      proxy_url: Some("http://admin:supersecret@127.0.0.1:7890".to_string()),
      proxy_via_relay: false,
      proxy_relay_url: None,
      proxy_skip_system_proxy: false,
      proxy_pool_id: Some("pool-1".to_string()),
      proxy_pool_node_id: None,
      proxy_session_nonce: Some("nonce-secret-999".to_string()),
      timezone: None,
      avatar_url: None,
      quota_text: Some("余 15%".to_string()),
      // 全仓权威语义：quota_percent 为剩余百分比（15 = 剩余 15%，已用 85%）
      quota_percent: Some(15),
      quota_detail: None,
      auth_state: AuthState::Authenticated,
      auth_updated_at_ms: 1_700_000_000_000,
      cookie_expires_at_ms: Some(1_700_000_010_000),
      cookie_session_only: false,
      lightweight_chat: false,
      cue_agents: vec![],
      active_cue_agent_uid: None,
      video_quota_cooldown_until_ms: None,
    };
    let q = build_account_quota_json(&acc, "Muse", 1_700_000_000_000);
    assert_eq!(q["quota_status"], "low");
    assert_eq!(q["quota_used_percent"], 85);
    assert_eq!(q["quota_remaining_percent"], 15);
    assert!(!q.to_string().contains("supersecret"));
    assert!(!q.to_string().contains("nonce-secret"));

    let h = build_account_health_json(
      &acc,
      "Muse",
      1_700_000_000_000,
      true,
      true,
      None,
      Some("美西住宅池"),
      None,
    );
    assert_eq!(h["health_status"], "warning");
    assert_eq!(h["quota_used_percent"], 85);
    assert_eq!(h["quota_remaining_percent"], 15);
    assert!(h["issues"]
      .as_array()
      .unwrap()
      .iter()
      .any(|v| v == "quota_low"));
    assert_eq!(h["proxy_configured"], true);
    assert_eq!(h["proxy_pool_name"], "美西住宅池");
    let raw = h.to_string();
    assert!(!raw.contains("supersecret"));
    assert!(!raw.contains("nonce-secret"));
    assert!(!raw.contains("hidden@example.com"));
  }

  #[test]
  fn pending_mcp_write_confirmation_serializes_camel_case() {
    let item = PendingMcpWriteConfirmation {
      confirmation_id: "mcp_cfm_1".to_string(),
      tool_name: "send_message".to_string(),
      risk_level: "write".to_string(),
      title: "发送消息".to_string(),
      summary: "摘要".to_string(),
      targets: vec!["Muse · 1号".to_string()],
      content_preview: Some("你好".to_string()),
      created_at_ms: 1_700_000_000_000,
      expires_at_ms: 1_700_000_060_000,
    };
    let val = serde_json::to_value(&item).expect("serialize PendingMcpWriteConfirmation");
    assert_eq!(val["confirmationId"], "mcp_cfm_1");
    assert_eq!(val["toolName"], "send_message");
    assert_eq!(val["riskLevel"], "write");
    assert_eq!(val["contentPreview"], "你好");
    assert_eq!(val["createdAtMs"], 1_700_000_000_000_u64);
    assert_eq!(val["expiresAtMs"], 1_700_000_060_000_u64);
    assert!(val.get("confirmation_id").is_none());
    assert!(val.get("expires_at_ms").is_none());
    let roundtrip: PendingMcpWriteConfirmation =
      serde_json::from_value(val).expect("deserialize camelCase");
    assert_eq!(roundtrip, item);
  }

  #[test]
  fn parse_mcp_call_result_rejects_is_error_and_aligns_timeouts_and_loopback_guard() {
    let denied = json!({
      "content": [{ "type": "text", "text": "用户已拒绝本次本地 MCP 写操作确认" }],
      "isError": true
    });
    let err = parse_mcp_call_result(&denied).expect_err("isError=true must return Err");
    assert!(err.contains("用户已拒绝"));
    assert!(is_mcp_confirmation_rejected_or_timed_out(&err));

    let timed_out = json!({
      "content": [{ "type": "text", "text": "等待 Rainbow 客户端人工确认超时（60 秒），写操作已自动取消" }],
      "isError": true
    });
    let err2 = parse_mcp_call_result(&timed_out).expect_err("timeout must return Err");
    assert!(is_mcp_confirmation_rejected_or_timed_out(&err2));

    let ok_val = json!({
      "content": [{ "type": "text", "text": "ok" }],
      "isError": false
    });
    assert_eq!(parse_mcp_call_result(&ok_val).unwrap(), "ok");

    assert!(
      MCP_CALL_TIMEOUT.as_secs() >= MCP_WRITE_CONFIRM_TIMEOUT_SECS,
      "MCP_CALL_TIMEOUT must be >= MCP_WRITE_CONFIRM_TIMEOUT_SECS"
    );
    assert!(is_local_mcp_loopback_url("http://127.0.0.1:19732/mcp", 19732));
    assert!(is_local_mcp_loopback_url("http://localhost:19732/mcp", 19732));
    assert!(is_local_mcp_loopback_url("http://[::1]:19732/mcp", 19732));
    assert!(!is_local_mcp_loopback_url("http://127.0.0.1:3000/mcp", 19732));
    assert!(!is_local_mcp_loopback_url("https://mcp.example.com:19732/mcp", 19732));
  }

  #[test]
  fn quota_remaining_semantics_unified_across_get_quota_health_and_resolve_target() {
    let make_acc = |uuid: &str, alias: &str, rem: Option<u8>, cooldown: Option<u64>| AccountRecord {
      provider_id: crate::providers::ProviderId::muse(),
      uuid: uuid.to_string(),
      alias: alias.to_string(),
      account_email: None,
      group_name: None,
      created_at_ms: 0,
      auto_alias: false,
      proxy_url: None,
      proxy_via_relay: false,
      proxy_relay_url: None,
      proxy_skip_system_proxy: false,
      proxy_pool_id: None,
      proxy_pool_node_id: None,
      proxy_session_nonce: None,
      timezone: None,
      avatar_url: None,
      quota_text: rem.map(|r| format!("剩余 {r}%")),
      quota_percent: rem,
      quota_detail: None,
      auth_state: AuthState::Authenticated,
      auth_updated_at_ms: 1_700_000_000_000,
      cookie_expires_at_ms: None,
      cookie_session_only: false,
      lightweight_chat: false,
      cue_agents: vec![],
      active_cue_agent_uid: None,
      video_quota_cooldown_until_ms: cooldown,
    };

    let now_ms = 1_700_000_000_000;
    let depleted = make_acc("u-0", "耗尽号", Some(0), None);
    let low = make_acc("u-15", "低额号", Some(15), None);
    let healthy = make_acc("u-100", "满额号", Some(100), None);
    let cooled = make_acc("u-cool", "冷却满额号", Some(100), Some(now_ms + 60_000));
    let unknown = make_acc("u-unk", "未知号", None, None);

    let q_full = build_account_quota_json(&healthy, "Muse", now_ms);
    assert_eq!(q_full["quota_status"], "healthy");
    assert_eq!(q_full["quota_used_percent"], 0);
    assert_eq!(q_full["quota_remaining_percent"], 100);

    let q_zero = build_account_quota_json(&depleted, "Muse", now_ms);
    assert_eq!(q_zero["quota_status"], "limited");
    assert_eq!(q_zero["quota_used_percent"], 100);
    assert_eq!(q_zero["quota_remaining_percent"], 0);

    let q_unk = build_account_quota_json(&unknown, "Muse", now_ms);
    assert_eq!(q_unk["quota_status"], "unknown");
    assert!(q_unk["quota_used_percent"].is_null());
    assert!(q_unk["quota_remaining_percent"].is_null());

    let h_full = build_account_health_json(&healthy, "Muse", now_ms, false, false, None, None, None);
    assert_eq!(h_full["health_status"], "healthy");
    assert_eq!(h_full["quota_used_percent"], 0);
    assert_eq!(h_full["quota_remaining_percent"], 100);

    let h_zero = build_account_health_json(&depleted, "Muse", now_ms, false, false, None, None, None);
    assert_eq!(h_zero["health_status"], "warning");
    assert!(h_zero["issues"].as_array().unwrap().iter().any(|v| v == "quota_limited"));

    // 自动选号必须排除 0% 耗尽号、冷却号靠后、优先挑 100% 满额号
    let pool = [depleted.clone(), cooled, low, unknown, healthy];
    let picked = resolve_target_account_at(&pool, None, None, Some("muse"), now_ms)
      .expect("should pick healthy full account");
    assert_eq!(picked.uuid, "u-100");

    // 全部耗尽时自动选号应报错而非选 0% 耗尽号
    let all_depleted = [depleted];
    assert!(resolve_target_account_at(&all_depleted, None, None, Some("muse"), now_ms).is_err());
  }

  #[test]
  fn account_health_classifies_proxy_error_and_degraded_without_proxy_prefix_leak() {
    let acc = AccountRecord {
      provider_id: crate::providers::ProviderId::muse(),
      uuid: "u-proxy-1".to_string(),
      alias: "代理测试号".to_string(),
      account_email: None,
      group_name: None,
      created_at_ms: 0,
      auto_alias: false,
      proxy_url: Some("http://127.0.0.1:7890".to_string()),
      proxy_via_relay: false,
      proxy_relay_url: None,
      proxy_skip_system_proxy: false,
      proxy_pool_id: None,
      proxy_pool_node_id: None,
      proxy_session_nonce: None,
      timezone: None,
      avatar_url: None,
      quota_text: Some("剩余 80%".to_string()),
      quota_percent: Some(80),
      quota_detail: None,
      auth_state: AuthState::Authenticated,
      auth_updated_at_ms: 1_700_000_000_000,
      cookie_expires_at_ms: None,
      cookie_session_only: false,
      lightweight_chat: true,
      cue_agents: vec![],
      active_cue_agent_uid: None,
      video_quota_cooldown_until_ms: None,
    };
    let now_ms = 1_700_000_000_000;

    let proxy_err = crate::session_manager::AccountPageError {
      provider_id: crate::providers::ProviderId::muse(),
      uuid: "u-proxy-1".to_string(),
      kind: crate::session_manager::AccountErrorKind::ProxyError,
      message: "proxy:连接代理超时".to_string(),
    };
    let h_proxy_err = build_account_health_json(&acc, "Muse", now_ms, false, false, Some(&proxy_err), None, None);
    assert_eq!(h_proxy_err["health_status"], "error");
    assert_eq!(h_proxy_err["error_kind"], "proxy_error");
    assert_eq!(h_proxy_err["proxy_error"], "连接代理超时");
    assert!(h_proxy_err["page_error"].is_null());
    assert!(!h_proxy_err.to_string().contains("proxy:连接代理超时"));
    let issues = h_proxy_err["issues"].as_array().unwrap();
    assert!(issues.iter().any(|v| v == "proxy_error"));
    assert!(!issues.iter().any(|v| v == "page_error"));

    let degraded = crate::session_manager::AccountProxyHealthResult {
      provider_id: crate::providers::ProviderId::muse(),
      uuid: "u-proxy-1".to_string(),
      configured: true,
      ok: true,
      status: Some("degraded".to_string()),
      latency_ms: Some(180),
      message: "代理已连通（目标站 muse.ai 探测返回 HTTP 403）".to_string(),
      route_label: None,
    };
    let h_degraded = build_account_health_json(&acc, "Muse", now_ms, false, false, None, None, Some(&degraded));
    assert_eq!(h_degraded["health_status"], "warning");
    assert!(h_degraded["issues"].as_array().unwrap().iter().any(|v| v == "proxy_degraded"));

    let dead = crate::session_manager::AccountProxyHealthResult {
      provider_id: crate::providers::ProviderId::muse(),
      uuid: "u-proxy-1".to_string(),
      configured: true,
      ok: false,
      status: Some("error".to_string()),
      latency_ms: None,
      message: "代理上游网关错误 (HTTP 502)".to_string(),
      route_label: None,
    };
    let h_dead = build_account_health_json(&acc, "Muse", now_ms, false, false, None, None, Some(&dead));
    assert_eq!(h_dead["health_status"], "error");
    assert!(h_dead["issues"].as_array().unwrap().iter().any(|v| v == "proxy_unhealthy"));
  }

  #[test]
  fn diehao_send_group_guards_brain_recursion_and_respects_active_pipeline() {
    let brain_key = crate::storage::AccountKey {
      provider_id: crate::providers::ProviderId::api(),
      uuid: "brain-ext-1".to_string(),
    };
    let other_key = crate::storage::AccountKey {
      provider_id: crate::providers::ProviderId::muse(),
      uuid: "muse-1".to_string(),
    };
    assert!(should_block_group_send_for_caller(
      &[other_key.clone(), brain_key.clone()],
      Some(&brain_key)
    ));
    assert!(!should_block_group_send_for_caller(
      &[other_key.clone()],
      Some(&brain_key)
    ));
    assert!(!should_block_group_send_for_caller(
      &[other_key.clone(), brain_key.clone()],
      None
    ));

    let done_plan = crate::storage::GroupChatMessage {
      id: "m-plan".to_string(),
      role: "assistant".to_string(),
      sender: Some(other_key),
      sender_name: "指挥官".to_string(),
      content: "拆解任务完成".to_string(),
      created_at_ms: 1,
      status: GroupReplyStatus::Done,
      targets: Vec::new(),
      error: None,
      stage_label: Some("指挥拆解".to_string()),
      hop_depth: 0,
      auto_routed_channel: None,
      media: Vec::new(),
      pending_approval: None,
      remote_id: None,
      note_actions: Vec::new(),
      reply_to_id: None,
      task: Some(Box::new(crate::storage::GroupReplyTask::new(
        "u-1",
        "任务",
        crate::storage::GroupTaskKind::CommanderPlan,
      ))),
    };
    let replies = vec![&done_plan];
    assert!(
      !evaluate_group_task_done(&replies, true),
      "active commander/A2A pipeline must not report done=true between rounds"
    );
    assert!(evaluate_group_task_done(&replies, false));
    assert!(!evaluate_group_task_done(&[], false));
  }

  #[test]
  fn mcp_note_access_blocks_private_selected_and_disabled_setting() {
    use crate::storage::{NoteRecord, NoteVisibility};

    let notes = vec![
      NoteRecord {
        id: "n-priv".to_string(),
        title: "私密置顶".to_string(),
        content: "绝密".to_string(),
        tags: vec![],
        pinned: true,
        source_label: None,
        visibility: NoteVisibility::Private,
        allowed_account_ids: vec![],
        created_at_ms: 1,
        updated_at_ms: 500,
      },
      NoteRecord {
        id: "n-sel".to_string(),
        title: "指定账号笔记".to_string(),
        content: "仅对 muse-1 可见".to_string(),
        tags: vec!["内部".to_string()],
        pinned: false,
        source_label: None,
        visibility: NoteVisibility::Selected,
        allowed_account_ids: vec!["muse:11111111-1111-4111-8111-111111111111".to_string()],
        created_at_ms: 2,
        updated_at_ms: 400,
      },
      NoteRecord {
        id: "n-all".to_string(),
        title: "公开笔记".to_string(),
        content: "共享内容".to_string(),
        tags: vec!["公开".to_string()],
        pinned: false,
        source_label: None,
        visibility: NoteVisibility::All,
        allowed_account_ids: vec![],
        created_at_ms: 3,
        updated_at_ms: 300,
      },
    ];

    // 开关关闭时读取与写入全部拒绝
    assert!(filter_mcp_notes_for_caller(&notes, false, None, None, 20).is_err());
    assert!(validate_mcp_note_upsert_access(&notes, false, None, None).is_err());

    // 本地 MCP (trusted_caller = None) 仅返回 All 笔记，绝不返回 Private/Selected
    let visible = filter_mcp_notes_for_caller(&notes, true, None, None, 20).unwrap();
    assert_eq!(visible.len(), 1);
    assert_eq!(visible[0].id, "n-all");

    // 拒绝覆盖 Private 与未授权的 Selected 笔记（含大小写 ID 变体）
    assert!(validate_mcp_note_upsert_access(&notes, true, Some("N-PRIV"), None).is_err());
    assert!(validate_mcp_note_upsert_access(&notes, true, Some("n-sel"), None).is_err());
    // 允许更新 All 笔记，也允许指定受权 caller 更新 Selected 笔记
    assert_eq!(
      validate_mcp_note_upsert_access(&notes, true, Some("n-all"), None)
        .unwrap()
        .map(|n| n.id),
      Some("n-all".to_string())
    );
    assert_eq!(
      validate_mcp_note_upsert_access(
        &notes,
        true,
        Some("n-sel"),
        Some("muse:11111111-1111-4111-8111-111111111111"),
      )
      .unwrap()
      .map(|n| n.id),
      Some("n-sel".to_string())
    );
    // 新建笔记（id = None）允许
    assert!(validate_mcp_note_upsert_access(&notes, true, None, None).unwrap().is_none());
  }

  #[test]
  fn mcp_unified_account_resolution_and_broadcast_fix_m08() {
    let make_acc = |pid: crate::providers::ProviderId, uuid: &str, alias: &str, auth: AuthState| {
      AccountRecord {
        provider_id: pid,
        uuid: uuid.to_string(),
        alias: alias.to_string(),
        account_email: None,
        group_name: None,
        created_at_ms: 0,
        auto_alias: false,
        proxy_url: None,
        proxy_via_relay: false,
        proxy_relay_url: None,
        proxy_skip_system_proxy: false,
        proxy_pool_id: None,
        proxy_pool_node_id: None,
        proxy_session_nonce: None,
        timezone: None,
        avatar_url: None,
        quota_text: Some("剩余 80%".to_string()),
        quota_percent: Some(80),
        quota_detail: None,
        auth_state: auth,
        auth_updated_at_ms: 1_700_000_000_000,
        cookie_expires_at_ms: None,
        cookie_session_only: false,
        lightweight_chat: true,
        cue_agents: vec![],
        active_cue_agent_uid: None,
        video_quota_cooldown_until_ms: None,
      }
    };
    let ext_api = crate::storage::ExternalAgentRecord {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa".to_string(),
      kind: crate::storage::ExternalAgentKind::OpenaiApi,
      name: "my-work-bot".to_string(),
      base_url: "https://api.example.com/v1".to_string(),
      api_key: String::new(),
      model: "gpt-4o".to_string(),
      command: String::new(),
      args: vec![],
      workdir: None,
      created_at_ms: 0,
      provider_preset: String::new(),
      supports_vision: false,
      enable_computer_use: false,
      host_device_id: None,
      host_device_name: None,
      avatar_url: None,
    };

    let muse_work = make_acc(
      crate::providers::ProviderId::muse(),
      "11111111-1111-4111-8111-111111111111",
      "work",
      AuthState::Authenticated,
    );
    let hark_unknown = make_acc(
      crate::providers::ProviderId::hark(),
      "22222222-2222-4222-8222-222222222222",
      "hark-unk",
      AuthState::Unknown,
    );
    let custom_site = make_acc(
      crate::providers::ProviderId::parse("custom-demo01").unwrap(),
      "33333333-3333-4333-8333-333333333333",
      "自定义网页",
      AuthState::LoggedOut,
    );
    let accounts = [muse_work, hark_unknown, custom_site];
    let externals = [ext_api];
    let now_ms = 1_700_000_000_000;

    // 1. UUID 忽略大小写且严格尊重 provider_id
    match resolve_mcp_target_account_at(
      &accounts,
      &externals,
      Some("11111111-1111-4111-8111-111111111111".to_uppercase().as_str()),
      None,
      Some("muse"),
      McpAccountResolveMode::SendMessage,
      now_ms,
    )
    .unwrap()
    {
      ResolvedMcpTarget::Protocol(a) => assert_eq!(a.uuid, "11111111-1111-4111-8111-111111111111"),
      _ => panic!("expected protocol account"),
    }
    assert!(resolve_mcp_target_account_at(
      &accounts,
      &externals,
      Some("11111111-1111-4111-8111-111111111111"),
      None,
      Some("hark"),
      McpAccountResolveMode::SendMessage,
      now_ms,
    )
    .is_err());

    // 2. 外部成员子串不得劫持协议账号精确别名 "work"
    match resolve_mcp_target_account_at(
      &accounts,
      &externals,
      None,
      Some("work"),
      None,
      McpAccountResolveMode::SendMessage,
      now_ms,
    )
    .unwrap()
    {
      ResolvedMcpTarget::Protocol(a) => assert_eq!(a.alias, "work"),
      _ => panic!("exact protocol alias must beat external substring"),
    }

    // 3. 子串回退严格尊重 provider_id，不跨平台匹配
    assert!(resolve_mcp_target_account_at(
      &accounts,
      &externals,
      None,
      Some("work"),
      Some("hark"),
      McpAccountResolveMode::SendMessage,
      now_ms,
    )
    .is_err());

    // 4. SendMessage 拒绝 Unknown 状态账号；Open 允许非直聊自定义站点、未登录号与外部成员
    assert!(resolve_mcp_target_account_at(
      &accounts,
      &externals,
      None,
      None,
      Some("hark"),
      McpAccountResolveMode::SendMessage,
      now_ms,
    )
    .is_err());
    match resolve_mcp_target_account_at(
      &accounts,
      &externals,
      None,
      Some("自定义网页"),
      None,
      McpAccountResolveMode::Open,
      now_ms,
    )
    .unwrap()
    {
      ResolvedMcpTarget::Protocol(a) => assert_eq!(a.provider_id.as_str(), "custom-demo01"),
      _ => panic!("open_account should support custom non-direct site"),
    }
    match resolve_mcp_target_account_at(
      &accounts,
      &externals,
      None,
      Some("my-work-bot"),
      Some("api"),
      McpAccountResolveMode::Open,
      now_ms,
    )
    .unwrap()
    {
      ResolvedMcpTarget::External(e) => assert_eq!(e.name, "my-work-bot"),
      _ => panic!("open_account should support external agent"),
    }

    // 5. broadcast 排除 Unknown 协议账号，并包含外部 API/CLI 成员
    let targets = collect_mcp_broadcast_targets(&accounts, &externals, &[], None, true, &[]);
    let keys: Vec<String> = targets.iter().map(|(p, u, _, _)| format!("{p}:{u}")).collect();
    assert!(keys.contains(&"muse:11111111-1111-4111-8111-111111111111".to_string()));
    assert!(keys.contains(&"api:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa".to_string()));
    assert!(!keys.contains(&"hark:22222222-2222-4222-8222-222222222222".to_string()));
    assert!(!keys.contains(&"custom-demo01:33333333-3333-4333-8333-333333333333".to_string()));
  }

  #[test]
  fn mcp_attachment_validation_blocks_sensitive_and_app_data_and_runtime_keeps_empty_token() {
    let dir = std::env::temp_dir().join(format!("rainbow-mcp-sec-{}", uuid::Uuid::new_v4().simple()));
    let app_dir = dir.join("app_data");
    let media_dir = app_dir.join("media_cache");
    let ssh_dir = dir.join(".ssh");
    std::fs::create_dir_all(&media_dir).unwrap();
    std::fs::create_dir_all(&ssh_dir).unwrap();

    let db_file = app_dir.join("accounts.db");
    let ssh_key = ssh_dir.join("id_rsa");
    let ok_media = media_dir.join("gen.png");
    let ok_doc = dir.join("notes.txt");
    std::fs::write(&db_file, b"sqlite-secret").unwrap();
    std::fs::write(&ssh_key, b"ssh-secret").unwrap();
    std::fs::write(&ok_media, b"\x89PNG").unwrap();
    std::fs::write(&ok_doc, b"hello").unwrap();

    // Sensitive app_data file and SSH key are rejected before confirmation / disk read
    assert!(validate_local_attachment_paths_for_mcp(
      &json!({ "attachment_paths": [db_file.to_string_lossy()] }),
      Some(&app_dir),
    )
    .is_err());
    assert!(validate_local_attachment_paths_for_mcp(
      &json!({ "attachment_paths": [ssh_key.to_string_lossy()] }),
      Some(&app_dir),
    )
    .is_err());

    // Normal file and media_cache file are accepted
    let ok_list = validate_local_attachment_paths_for_mcp(
      &json!({ "attachment_paths": [ok_doc.to_string_lossy(), ok_media.to_string_lossy()] }),
      Some(&app_dir),
    )
    .unwrap();
    assert_eq!(ok_list.len(), 2);

    // H-07: LocalMcpServerRuntime::new must not invent an unpersisted random token
    let rt = LocalMcpServerRuntime::new(LocalMcpServerConfig::default());
    assert!(rt.status().token.is_empty());
    assert!(rt.current_token().is_empty());

    let _ = std::fs::remove_dir_all(&dir);
  }

  #[test]
  fn resolve_write_confirmation_inner_validates_delivery_and_missing_id() {
    let mut cfg = LocalMcpServerConfig::default();
    cfg.token = "secret_mcp_bearer_token_should_never_leak".to_string();
    let rt = LocalMcpServerRuntime::new(cfg);

    let (tx_ok, mut rx_ok) = oneshot::channel::<bool>();
    let (tx_closed, rx_closed) = oneshot::channel::<bool>();
    drop(rx_closed);
    {
      let mut guard = rt.pending_confirmations.lock().unwrap();
      guard.insert(
        "mcp_cfm_alive".to_string(),
        (
          PendingMcpWriteConfirmation {
            confirmation_id: "mcp_cfm_alive".to_string(),
            tool_name: "send_message".to_string(),
            risk_level: "write".to_string(),
            title: "发送消息".to_string(),
            summary: "测试".to_string(),
            targets: vec!["Muse · A".to_string()],
            content_preview: None,
            created_at_ms: 1000,
            expires_at_ms: 61_000,
          },
          tx_ok,
        ),
      );
      guard.insert(
        "mcp_cfm_closed".to_string(),
        (
          PendingMcpWriteConfirmation {
            confirmation_id: "mcp_cfm_closed".to_string(),
            tool_name: "open_account".to_string(),
            risk_level: "write".to_string(),
            title: "打开账号".to_string(),
            summary: "测试".to_string(),
            targets: vec!["Muse · B".to_string()],
            content_preview: None,
            created_at_ms: 2000,
            expires_at_ms: 62_000,
          },
          tx_closed,
        ),
      );
    }

    // Empty ID must fail without mutating queue
    let (empty_res, rem_after_empty) = rt.resolve_write_confirmation_inner("  ", true);
    assert!(empty_res.is_err());
    assert_eq!(rem_after_empty.len(), 2);

    // Valid ID delivers approval and removes only that item
    let (ok_res, rem_after_ok) = rt.resolve_write_confirmation_inner("mcp_cfm_alive", true);
    assert!(ok_res.is_ok());
    assert_eq!(rx_ok.try_recv(), Ok(true));
    assert_eq!(rem_after_ok.len(), 1);
    assert_eq!(rem_after_ok[0].confirmation_id, "mcp_cfm_closed");

    // Re-resolving already-handled ID returns explicit error (no false success)
    let (dup_res, _) = rt.resolve_write_confirmation_inner("mcp_cfm_alive", true);
    assert!(dup_res.is_err());

    // Dropped receiver returns explicit error and clears entry
    let (closed_res, rem_after_closed) = rt.resolve_write_confirmation_inner("mcp_cfm_closed", false);
    assert!(closed_res.is_err());
    assert!(rem_after_closed.is_empty());
  }
}
