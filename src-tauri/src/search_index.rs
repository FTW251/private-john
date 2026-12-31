use crate::providers::ProviderId;
use crate::storage::{AccountsStoreFile, GroupChatMessage, NoteRecord};
use rusqlite::{params, Connection, OpenFlags, TransactionBehavior};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

const FTS_SCHEMA_VERSION: i64 = 1;
const SEARCH_FTS_DB_FILE: &str = "search_fts.db";

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchIndexStatus {
  pub fts_enabled: bool,
  pub index_exists: bool,
  pub indexed_docs: usize,
  pub direct_docs: usize,
  pub group_docs: usize,
  pub note_docs: usize,
  pub index_size_bytes: u64,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub last_built_at_ms: Option<u64>,
  pub dirty: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CrossAccountSearchCounts {
  pub all: usize,
  pub direct: usize,
  pub group: usize,
  pub note: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CrossAccountSearchHit {
  pub doc_id: String,
  pub kind: String,
  pub provider_id: String,
  pub provider_name: String,
  pub account_uuid: String,
  pub account_alias: String,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub topic_id: Option<String>,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub topic_title: Option<String>,
  pub msg_id: String,
  pub sender_name: String,
  pub role: String,
  pub snippet: String,
  pub tags: Vec<String>,
  pub created_at_ms: u64,
  pub score: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CrossAccountSearchResponse {
  pub query: String,
  pub engine: String,
  pub fts_enabled: bool,
  pub total_hits: usize,
  pub elapsed_ms: u64,
  pub counts: CrossAccountSearchCounts,
  pub hits: Vec<CrossAccountSearchHit>,
  pub index_status: SearchIndexStatus,
}

#[derive(Debug, Clone)]
struct IndexableDoc {
  doc_id: String,
  kind: String,
  provider_id: String,
  provider_name: String,
  account_uuid: String,
  account_alias: String,
  topic_id: String,
  topic_title: String,
  msg_id: String,
  sender_name: String,
  role: String,
  tags: Vec<String>,
  raw_title: String,
  raw_content: String,
  created_at_ms: u64,
}

fn now_epoch_ms() -> u64 {
  SystemTime::now()
    .duration_since(UNIX_EPOCH)
    .map(|d| d.as_millis() as u64)
    .unwrap_or(0)
}

pub fn fts_db_path(app_data_dir: &Path) -> PathBuf {
  app_data_dir.join(SEARCH_FTS_DB_FILE)
}

fn hash_file_stamp(hasher: &mut Sha256, label: &str, path: &Path) {
  hasher.update(label.as_bytes());
  hasher.update(b":");
  match fs::metadata(path) {
    Ok(meta) => {
      let mtime_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
      hasher.update(meta.len().to_le_bytes());
      hasher.update(mtime_ms.to_le_bytes());
    }
    Err(_) => {
      hasher.update(b"missing");
    }
  }
  hasher.update(b";");
}

/// Computes a fast deterministic fingerprint over local accounts storage files and live in-memory
/// chats/notes so stale FTS5 indexes are reliably detected across process restarts.
pub fn compute_source_signature(app_data_dir: &Path, store: &AccountsStoreFile) -> String {
  let mut hasher = Sha256::new();
  hasher.update(b"fts-sig-v1:");
  hash_file_stamp(&mut hasher, "db", &app_data_dir.join("accounts.db"));
  hash_file_stamp(&mut hasher, "db-wal", &app_data_dir.join("accounts.db-wal"));
  hash_file_stamp(&mut hasher, "json", &app_data_dir.join("accounts.json"));

  hasher.update((store.group_chats.len() as u64).to_le_bytes());
  for g in &store.group_chats {
    hasher.update(g.id.as_bytes());
    hasher.update(b"|");
    hasher.update(g.name.as_bytes());
    hasher.update((g.messages.len() as u64).to_le_bytes());
    if let Some(last) = g.messages.last() {
      hasher.update(last.id.as_bytes());
      hasher.update(last.created_at_ms.to_le_bytes());
      hasher.update((last.content.len() as u64).to_le_bytes());
    }
  }

  hasher.update((store.cue_direct_chats.len() as u64).to_le_bytes());
  for dc in &store.cue_direct_chats {
    let pid = dc.provider_id.as_ref().map(|p| p.as_str()).unwrap_or("cue");
    hasher.update(pid.as_bytes());
    hasher.update(b":");
    hasher.update(dc.account_uuid.as_bytes());
    hasher.update(b":");
    hasher.update(dc.active_topic_id.as_deref().unwrap_or("").as_bytes());
    hasher.update((dc.messages.len() as u64).to_le_bytes());
    if let Some(last) = dc.messages.last() {
      hasher.update(last.id.as_bytes());
      hasher.update(last.created_at_ms.to_le_bytes());
      hasher.update((last.content.len() as u64).to_le_bytes());
    }
    hasher.update((dc.archived_topics.len() as u64).to_le_bytes());
    for t in &dc.archived_topics {
      hasher.update(t.id.as_bytes());
      hasher.update((t.messages.len() as u64).to_le_bytes());
      hasher.update(t.updated_at_ms.to_le_bytes());
    }
  }

  hasher.update((store.notes.len() as u64).to_le_bytes());
  for n in &store.notes {
    hasher.update(n.id.as_bytes());
    hasher.update(n.updated_at_ms.to_le_bytes());
    hasher.update((n.title.len() as u64).to_le_bytes());
    hasher.update((n.content.len() as u64).to_le_bytes());
    hasher.update((n.tags.len() as u64).to_le_bytes());
  }

  let digest = hasher.finalize();
  let mut hex = String::with_capacity(64);
  for b in digest {
    use std::fmt::Write as _;
    let _ = write!(&mut hex, "{b:02x}");
  }
  hex
}

pub fn is_index_stale(app_data_dir: &Path, store: &AccountsStoreFile) -> bool {
  let db_path = fts_db_path(app_data_dir);
  if !db_path.exists() {
    return true;
  }
  let Ok(conn) = Connection::open_with_flags(&db_path, OpenFlags::SQLITE_OPEN_READ_ONLY) else {
    return true;
  };
  let _ = conn.busy_timeout(std::time::Duration::from_secs(2));
  let stored_sig = conn
    .query_row(
      "SELECT value FROM fts_meta WHERE key='source_signature'",
      [],
      |row| row.get::<_, String>(0),
    )
    .ok();
  let Some(stored) = stored_sig else {
    return true;
  };
  stored != compute_source_signature(app_data_dir, store)
}

fn fts_total_disk_bytes(app_data_dir: &Path) -> u64 {
  let base = fts_db_path(app_data_dir);
  let mut total = 0u64;
  for suffix in ["", "-wal", "-shm"] {
    let p = if suffix.is_empty() {
      base.clone()
    } else {
      PathBuf::from(format!("{}{suffix}", base.to_string_lossy()))
    };
    if let Ok(meta) = fs::metadata(&p) {
      total = total.saturating_add(meta.len());
    }
  }
  total
}

fn is_cjk_char(ch: char) -> bool {
  let u = ch as u32;
  (0x4E00..=0x9FFF).contains(&u)
    || (0x3400..=0x4DBF).contains(&u)
    || (0x20000..=0x2A6DF).contains(&u)
    || (0xF900..=0xFAFF).contains(&u)
    || (0x3040..=0x30FF).contains(&u)
    || (0xAC00..=0xD7AF).contains(&u)
}

/// Tokenizes mixed CJK + Latin text for SQLite FTS5 `unicode61`.
/// CJK characters are space-separated so single chars and multi-char phrases match accurately;
/// Latin/numeric runs remain contiguous for word and prefix matching.
pub fn tokenize_for_fts(text: &str) -> String {
  let mut out = String::with_capacity(text.len().saturating_add(16));
  let mut last_space = true;
  for ch in text.chars() {
    if is_cjk_char(ch) {
      if !last_space {
        out.push(' ');
      }
      out.push(ch);
      out.push(' ');
      last_space = true;
    } else if ch.is_alphanumeric() || ch == '_' {
      for lower in ch.to_lowercase() {
        out.push(lower);
      }
      last_space = false;
    } else if !last_space {
      out.push(' ');
      last_space = true;
    }
  }
  out.trim().to_string()
}

/// Converts a raw user search string into a safe SQLite FTS5 MATCH expression.
/// Never passes unescaped FTS5 operators (AND/OR/NOT/NEAR/quotes) raw from user input.
pub fn build_fts5_match_query(raw_query: &str) -> Option<String> {
  let mut clauses: Vec<String> = Vec::new();
  for part in raw_query.split_whitespace().take(12) {
    let mut cjk_run: Vec<char> = Vec::new();
    let mut word_run = String::new();

    let flush_cjk = |run: &mut Vec<char>, out: &mut Vec<String>| {
      if run.is_empty() {
        return;
      }
      let joined = run
        .iter()
        .map(|c| c.to_string())
        .collect::<Vec<_>>()
        .join(" ");
      out.push(format!("\"{joined}\""));
      run.clear();
    };
    let flush_word = |run: &mut String, out: &mut Vec<String>| {
      if run.is_empty() {
        return;
      }
      let clean: String = run
        .chars()
        .filter(|c| c.is_alphanumeric() || *c == '_')
        .flat_map(|c| c.to_lowercase())
        .collect();
      if !clean.is_empty() {
        out.push(format!("\"{clean}\"*"));
      }
      run.clear();
    };

    for ch in part.chars() {
      if is_cjk_char(ch) {
        flush_word(&mut word_run, &mut clauses);
        cjk_run.push(ch);
      } else if ch.is_alphanumeric() || ch == '_' {
        flush_cjk(&mut cjk_run, &mut clauses);
        word_run.push(ch);
      } else {
        flush_cjk(&mut cjk_run, &mut clauses);
        flush_word(&mut word_run, &mut clauses);
      }
    }
    flush_cjk(&mut cjk_run, &mut clauses);
    flush_word(&mut word_run, &mut clauses);
  }
  if clauses.is_empty() {
    None
  } else {
    Some(clauses.join(" AND "))
  }
}

pub fn make_snippet(content: &str, raw_query: &str, max_chars: usize) -> String {
  let flat = content.split_whitespace().collect::<Vec<_>>().join(" ");
  if flat.is_empty() {
    return String::new();
  }
  let chars: Vec<char> = flat.chars().collect();
  if chars.len() <= max_chars {
    return flat;
  }
  let lower_flat = flat.to_lowercase();
  let mut match_byte_idx: Option<usize> = None;
  let q_lower = raw_query.trim().to_lowercase();
  if !q_lower.is_empty() {
    if let Some(pos) = lower_flat.find(&q_lower) {
      match_byte_idx = Some(pos);
    } else {
      for tok in q_lower.split_whitespace() {
        if let Some(pos) = lower_flat.find(tok) {
          match_byte_idx = Some(pos);
          break;
        }
      }
    }
  }
  let match_char_idx = match_byte_idx
    .map(|b| lower_flat[..b.min(lower_flat.len())].chars().count())
    .unwrap_or(0);
  let before = max_chars / 3;
  let start = match_char_idx.saturating_sub(before);
  let end = (start + max_chars).min(chars.len());
  let adjusted_start = if end == chars.len() {
    chars.len().saturating_sub(max_chars)
  } else {
    start
  };
  let body: String = chars[adjusted_start..end].iter().collect();
  let prefix = if adjusted_start > 0 { "…" } else { "" };
  let suffix = if end < chars.len() { "…" } else { "" };
  format!("{prefix}{body}{suffix}")
}

fn provider_display_name(pid: &str, custom_names: &HashMap<String, String>) -> String {
  if let Some(name) = custom_names.get(pid) {
    return name.clone();
  }
  if let Some(parsed) = ProviderId::parse(pid) {
    if let Some(spec) = crate::providers::resolve_provider(&parsed) {
      return spec.info.short_name.to_string();
    }
  }
  match pid {
    "api" => "API".to_string(),
    "cli" => "CLI".to_string(),
    "group" => "群聊".to_string(),
    "note" => "笔记本".to_string(),
    other => other.to_string(),
  }
}

fn parse_direct_owner(owner: &str) -> Option<(String, String, String)> {
  let rest = owner.strip_prefix("direct:")?;
  let mut parts = rest.splitn(3, ':');
  let provider_id = parts.next()?.trim().to_string();
  let account_uuid = parts.next()?.trim().to_string();
  let topic_id = parts.next().unwrap_or("").trim().to_string();
  if provider_id.is_empty() || account_uuid.is_empty() {
    return None;
  }
  Some((provider_id, account_uuid, topic_id))
}

fn collect_local_indexable_docs(app_data_dir: &Path, store: &AccountsStoreFile) -> Vec<IndexableDoc> {
  let mut custom_names: HashMap<String, String> = HashMap::new();
  for cp in &store.custom_providers {
    custom_names.insert(cp.id.clone(), cp.name.clone());
  }

  let mut account_aliases: HashMap<(String, String), String> = HashMap::new();
  for acc in &store.accounts {
    account_aliases.insert(
      (acc.provider_id.as_str().to_string(), acc.uuid.clone()),
      acc.alias.clone(),
    );
  }
  for ext in &store.external_agents {
    let key = ext.account_key();
    account_aliases.insert((key.provider_id.as_str().to_string(), ext.id.clone()), ext.name.clone());
  }

  let mut group_names: HashMap<String, String> = HashMap::new();
  for g in &store.group_chats {
    group_names.insert(g.id.clone(), g.name.clone());
  }

  let mut topic_titles: HashMap<(String, String, String), String> = HashMap::new();
  for dc in &store.cue_direct_chats {
    let pid = dc
      .provider_id
      .as_ref()
      .map(|p| p.as_str().to_string())
      .unwrap_or_else(|| "cue".to_string());
    if let (Some(tid), Some(ttitle)) = (&dc.active_topic_id, &dc.active_topic_title) {
      topic_titles.insert((pid.clone(), dc.account_uuid.clone(), tid.clone()), ttitle.clone());
    }
    for topic in &dc.archived_topics {
      topic_titles.insert(
        (pid.clone(), dc.account_uuid.clone(), topic.id.clone()),
        topic.title.clone(),
      );
    }
  }

  let mut docs: Vec<IndexableDoc> = Vec::new();
  let mut seen_doc_ids: HashSet<String> = HashSet::new();

  let push_message = |docs: &mut Vec<IndexableDoc>,
                      seen: &mut HashSet<String>,
                      owner: &str,
                      msg: &GroupChatMessage| {
    let content = msg.content.trim();
    if content.is_empty() {
      return;
    }
    if let Some(group_id) = owner.strip_prefix("group:") {
      let doc_id = format!("group:{group_id}:{}", msg.id);
      if !seen.insert(doc_id.clone()) {
        return;
      }
      let gname = group_names
        .get(group_id)
        .cloned()
        .unwrap_or_else(|| group_id.to_string());
      let sender = if !msg.sender_name.trim().is_empty() {
        msg.sender_name.clone()
      } else if msg.role == "user" {
        "我".to_string()
      } else {
        "AI".to_string()
      };
      docs.push(IndexableDoc {
        doc_id,
        kind: "group".to_string(),
        provider_id: "group".to_string(),
        provider_name: "群聊".to_string(),
        account_uuid: group_id.to_string(),
        account_alias: gname.clone(),
        topic_id: String::new(),
        topic_title: String::new(),
        msg_id: msg.id.clone(),
        sender_name: sender,
        role: msg.role.clone(),
        tags: Vec::new(),
        raw_title: gname,
        raw_content: content.to_string(),
        created_at_ms: msg.created_at_ms,
      });
    } else if let Some((pid, uuid, tid)) = parse_direct_owner(owner) {
      let doc_id = format!("direct:{pid}:{uuid}:{tid}:{}", msg.id);
      if !seen.insert(doc_id.clone()) {
        return;
      }
      let alias = account_aliases
        .get(&(pid.clone(), uuid.clone()))
        .cloned()
        .unwrap_or_else(|| uuid.clone());
      let pname = provider_display_name(&pid, &custom_names);
      let ttitle = if tid.is_empty() {
        String::new()
      } else {
        topic_titles
          .get(&(pid.clone(), uuid.clone(), tid.clone()))
          .cloned()
          .unwrap_or_default()
      };
      let sender = if !msg.sender_name.trim().is_empty() {
        msg.sender_name.clone()
      } else if msg.role == "user" {
        "我".to_string()
      } else {
        alias.clone()
      };
      let raw_title = if ttitle.is_empty() {
        alias.clone()
      } else {
        format!("{alias} · {ttitle}")
      };
      docs.push(IndexableDoc {
        doc_id,
        kind: "direct".to_string(),
        provider_id: pid,
        provider_name: pname,
        account_uuid: uuid,
        account_alias: alias,
        topic_id: tid,
        topic_title: ttitle,
        msg_id: msg.id.clone(),
        sender_name: sender,
        role: msg.role.clone(),
        tags: Vec::new(),
        raw_title,
        raw_content: content.to_string(),
        created_at_ms: msg.created_at_ms,
      });
    }
  };

  // 1. Scan in-memory live store FIRST so latest updates (e.g. Streaming -> Done) take precedence
  //    over potentially older on-disk rows, then backfill cold history from accounts.db.
  for g in &store.group_chats {
    let owner = format!("group:{}", g.id);
    for msg in &g.messages {
      push_message(&mut docs, &mut seen_doc_ids, &owner, msg);
    }
  }
  for dc in &store.cue_direct_chats {
    let pid = dc
      .provider_id
      .as_ref()
      .map(|p| p.as_str())
      .unwrap_or("cue");
    let active_owner = format!(
      "direct:{pid}:{}:{}",
      dc.account_uuid,
      dc.active_topic_id.as_deref().unwrap_or("")
    );
    for msg in &dc.messages {
      push_message(&mut docs, &mut seen_doc_ids, &active_owner, msg);
    }
    for topic in &dc.archived_topics {
      let owner = format!("direct:{pid}:{}:{}", dc.account_uuid, topic.id);
      for msg in &topic.messages {
        push_message(&mut docs, &mut seen_doc_ids, &owner, msg);
      }
    }
  }

  // 2. Backfill cold history (messages beyond the in-memory sliding window) from accounts.db
  let accounts_db = app_data_dir.join("accounts.db");
  if accounts_db.exists() {
    if let Ok(conn) = Connection::open_with_flags(&accounts_db, OpenFlags::SQLITE_OPEN_READ_ONLY) {
      let _ = conn.busy_timeout(std::time::Duration::from_secs(3));
      if let Ok(mut stmt) = conn.prepare("SELECT owner, payload FROM messages ORDER BY rowid DESC") {
        if let Ok(mut rows) = stmt.query([]) {
          while let Ok(Some(row)) = rows.next() {
            let Ok(owner) = row.get::<_, String>(0) else {
              continue;
            };
            let Ok(payload) = row.get::<_, String>(1) else {
              continue;
            };
            if let Ok(msg) = serde_json::from_str::<GroupChatMessage>(&payload) {
              push_message(&mut docs, &mut seen_doc_ids, &owner, &msg);
            }
          }
        }
      }
    }
  }

  // 3. Index local notes (title, body, tags, source label)
  let push_note = |docs: &mut Vec<IndexableDoc>, seen: &mut HashSet<String>, note: &NoteRecord| {
    let doc_id = format!("note:{}", note.id);
    if !seen.insert(doc_id.clone()) {
      return;
    }
    let title = note.title.trim();
    let content = note.content.trim();
    if title.is_empty() && content.is_empty() && note.tags.is_empty() {
      return;
    }
    let display_title = if title.is_empty() {
      "未命名笔记".to_string()
    } else {
      title.to_string()
    };
    let sender = note
      .source_label
      .as_deref()
      .map(str::trim)
      .filter(|s| !s.is_empty())
      .unwrap_or("全局笔记本")
      .to_string();
    docs.push(IndexableDoc {
      doc_id,
      kind: "note".to_string(),
      provider_id: "note".to_string(),
      provider_name: "笔记本".to_string(),
      account_uuid: note.id.clone(),
      account_alias: display_title.clone(),
      topic_id: String::new(),
      topic_title: String::new(),
      msg_id: note.id.clone(),
      sender_name: sender,
      role: "note".to_string(),
      tags: note.tags.clone(),
      raw_title: display_title,
      raw_content: if content.is_empty() {
        title.to_string()
      } else {
        content.to_string()
      },
      created_at_ms: note.updated_at_ms.max(note.created_at_ms),
    });
  };
  for note in &store.notes {
    push_note(&mut docs, &mut seen_doc_ids, note);
  }

  docs
}

fn ensure_fts_schema(conn: &Connection) -> Result<(), String> {
  conn
    .execute_batch(
      "PRAGMA journal_mode=WAL;
       PRAGMA synchronous=NORMAL;
       CREATE TABLE IF NOT EXISTS fts_meta (
         key TEXT PRIMARY KEY NOT NULL,
         value TEXT NOT NULL
       );
       CREATE TABLE IF NOT EXISTS search_docs (
         doc_id TEXT PRIMARY KEY NOT NULL,
         kind TEXT NOT NULL,
         provider_id TEXT NOT NULL,
         provider_name TEXT NOT NULL,
         account_uuid TEXT NOT NULL,
         account_alias TEXT NOT NULL,
         topic_id TEXT NOT NULL,
         topic_title TEXT NOT NULL,
         msg_id TEXT NOT NULL,
         sender_name TEXT NOT NULL,
         role TEXT NOT NULL,
         tags_text TEXT NOT NULL,
         raw_title TEXT NOT NULL,
         raw_content TEXT NOT NULL,
         created_at_ms INTEGER NOT NULL
       );
       CREATE INDEX IF NOT EXISTS idx_search_docs_created ON search_docs(created_at_ms DESC);
       CREATE INDEX IF NOT EXISTS idx_search_docs_kind ON search_docs(kind, provider_id, account_uuid);
       CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(
         doc_id UNINDEXED,
         title_tokens,
         body_tokens,
         meta_tokens,
         tokenize='unicode61 remove_diacritics 2'
       );",
    )
    .map_err(|e| format!("初始化 FTS5 搜索索引表失败: {e}"))?;
  conn
    .pragma_update(None, "user_version", FTS_SCHEMA_VERSION)
    .map_err(|e| format!("更新 FTS5 版本号失败: {e}"))?;
  Ok(())
}

pub fn rebuild_index(
  app_data_dir: &Path,
  store: &AccountsStoreFile,
  fts_enabled: bool,
) -> Result<SearchIndexStatus, String> {
  fs::create_dir_all(app_data_dir).map_err(|e| format!("创建索引目录失败: {e}"))?;
  let db_path = fts_db_path(app_data_dir);
  let mut conn = Connection::open(&db_path).map_err(|e| format!("打开 FTS5 索引库失败: {e}"))?;
  conn
    .busy_timeout(std::time::Duration::from_secs(5))
    .map_err(|e| e.to_string())?;
  ensure_fts_schema(&conn)?;

  let source_signature = compute_source_signature(app_data_dir, store);
  let docs = collect_local_indexable_docs(app_data_dir, store);
  let built_at_ms = now_epoch_ms();
  let mut direct_docs = 0usize;
  let mut group_docs = 0usize;
  let mut note_docs = 0usize;

  let tx = conn
    .transaction_with_behavior(TransactionBehavior::Immediate)
    .map_err(|e| format!("开启 FTS5 索引事务失败: {e}"))?;
  tx.execute("DELETE FROM search_docs", [])
    .map_err(|e| format!("清空旧搜索文档失败: {e}"))?;
  tx.execute("DELETE FROM search_fts", [])
    .map_err(|e| format!("清空旧 FTS5 索引失败: {e}"))?;

  {
    let mut ins_doc = tx
      .prepare(
        "INSERT INTO search_docs(
           doc_id, kind, provider_id, provider_name, account_uuid, account_alias,
           topic_id, topic_title, msg_id, sender_name, role, tags_text,
           raw_title, raw_content, created_at_ms
         ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15)",
      )
      .map_err(|e| e.to_string())?;
    let mut ins_fts = tx
      .prepare(
        "INSERT INTO search_fts(doc_id, title_tokens, body_tokens, meta_tokens)
         VALUES (?1,?2,?3,?4)",
      )
      .map_err(|e| e.to_string())?;

    for doc in &docs {
      match doc.kind.as_str() {
        "direct" => direct_docs += 1,
        "group" => group_docs += 1,
        "note" => note_docs += 1,
        _ => {}
      }
      let tags_text = doc.tags.join(" ");
      let title_tokens = tokenize_for_fts(&doc.raw_title);
      let body_tokens = tokenize_for_fts(&doc.raw_content);
      let meta_raw = format!(
        "{} {} {} {}",
        doc.account_alias, doc.provider_name, doc.sender_name, tags_text
      );
      let meta_tokens = tokenize_for_fts(&meta_raw);

      ins_doc
        .execute(params![
          doc.doc_id,
          doc.kind,
          doc.provider_id,
          doc.provider_name,
          doc.account_uuid,
          doc.account_alias,
          doc.topic_id,
          doc.topic_title,
          doc.msg_id,
          doc.sender_name,
          doc.role,
          tags_text,
          doc.raw_title,
          doc.raw_content,
          doc.created_at_ms as i64,
        ])
        .map_err(|e| format!("写入搜索文档失败: {e}"))?;
      ins_fts
        .execute(params![doc.doc_id, title_tokens, body_tokens, meta_tokens])
        .map_err(|e| format!("写入 FTS5 倒排索引失败: {e}"))?;
    }
  }

  tx.execute(
    "INSERT INTO fts_meta(key, value) VALUES('last_built_at_ms', ?1)
     ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    [built_at_ms.to_string()],
  )
  .map_err(|e| e.to_string())?;
  tx.execute(
    "INSERT INTO fts_meta(key, value) VALUES('source_signature', ?1)
     ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    [source_signature],
  )
  .map_err(|e| e.to_string())?;
  tx.commit().map_err(|e| format!("提交 FTS5 索引失败: {e}"))?;
  drop(conn);

  Ok(SearchIndexStatus {
    fts_enabled,
    index_exists: db_path.exists(),
    indexed_docs: docs.len(),
    direct_docs,
    group_docs,
    note_docs,
    index_size_bytes: fts_total_disk_bytes(app_data_dir),
    last_built_at_ms: Some(built_at_ms),
    dirty: false,
  })
}

pub fn clear_index(app_data_dir: &Path, fts_enabled: bool) -> Result<SearchIndexStatus, String> {
  let base = fts_db_path(app_data_dir);
  for suffix in ["", "-wal", "-shm"] {
    let p = if suffix.is_empty() {
      base.clone()
    } else {
      PathBuf::from(format!("{}{suffix}", base.to_string_lossy()))
    };
    if p.exists() {
      fs::remove_file(&p).map_err(|e| format!("清除 FTS 索引文件失败: {e}"))?;
    }
  }
  Ok(SearchIndexStatus {
    fts_enabled,
    index_exists: false,
    indexed_docs: 0,
    direct_docs: 0,
    group_docs: 0,
    note_docs: 0,
    index_size_bytes: 0,
    last_built_at_ms: None,
    dirty: fts_enabled,
  })
}

pub fn get_index_status(app_data_dir: &Path, fts_enabled: bool, dirty: bool) -> SearchIndexStatus {
  let db_path = fts_db_path(app_data_dir);
  if !db_path.exists() {
    return SearchIndexStatus {
      fts_enabled,
      index_exists: false,
      indexed_docs: 0,
      direct_docs: 0,
      group_docs: 0,
      note_docs: 0,
      index_size_bytes: 0,
      last_built_at_ms: None,
      dirty,
    };
  }
  let Ok(conn) = Connection::open_with_flags(&db_path, OpenFlags::SQLITE_OPEN_READ_ONLY) else {
    return SearchIndexStatus {
      fts_enabled,
      index_exists: true,
      indexed_docs: 0,
      direct_docs: 0,
      group_docs: 0,
      note_docs: 0,
      index_size_bytes: fts_total_disk_bytes(app_data_dir),
      last_built_at_ms: None,
      dirty,
    };
  };
  let _ = conn.busy_timeout(std::time::Duration::from_secs(2));
  let mut direct_docs = 0usize;
  let mut group_docs = 0usize;
  let mut note_docs = 0usize;
  if let Ok(mut stmt) = conn.prepare("SELECT kind, COUNT(*) FROM search_docs GROUP BY kind") {
    if let Ok(mut rows) = stmt.query([]) {
      while let Ok(Some(row)) = rows.next() {
        let kind: String = row.get(0).unwrap_or_default();
        let count: i64 = row.get(1).unwrap_or(0);
        let c = count.max(0) as usize;
        match kind.as_str() {
          "direct" => direct_docs = c,
          "group" => group_docs = c,
          "note" => note_docs = c,
          _ => {}
        }
      }
    }
  }
  let last_built_at_ms = conn
    .query_row(
      "SELECT value FROM fts_meta WHERE key='last_built_at_ms'",
      [],
      |row| row.get::<_, String>(0),
    )
    .ok()
    .and_then(|s| s.parse::<u64>().ok());

  SearchIndexStatus {
    fts_enabled,
    index_exists: true,
    indexed_docs: direct_docs + group_docs + note_docs,
    direct_docs,
    group_docs,
    note_docs,
    index_size_bytes: fts_total_disk_bytes(app_data_dir),
    last_built_at_ms,
    dirty,
  }
}

fn scan_local_without_fts(
  app_data_dir: &Path,
  store: &AccountsStoreFile,
  raw_query: &str,
  scope: &str,
  provider_filter: Option<&str>,
  account_filter: Option<&str>,
  limit: usize,
) -> (CrossAccountSearchCounts, Vec<CrossAccountSearchHit>) {
  let terms: Vec<String> = raw_query
    .split_whitespace()
    .map(|s| s.to_lowercase())
    .filter(|s| !s.is_empty())
    .collect();
  if terms.is_empty() {
    return (CrossAccountSearchCounts::default(), Vec::new());
  }
  let docs = collect_local_indexable_docs(app_data_dir, store);
  let mut counts = CrossAccountSearchCounts::default();
  let mut matched: Vec<CrossAccountSearchHit> = Vec::new();

  for doc in docs {
    if let Some(pf) = provider_filter {
      if !doc.provider_id.eq_ignore_ascii_case(pf) {
        continue;
      }
    }
    if let Some(af) = account_filter {
      if !doc.account_uuid.eq_ignore_ascii_case(af) {
        continue;
      }
    }
    let haystack = format!(
      "{} {} {} {} {}",
      doc.raw_title,
      doc.raw_content,
      doc.account_alias,
      doc.sender_name,
      doc.tags.join(" ")
    )
    .to_lowercase();
    if !terms.iter().all(|t| haystack.contains(t)) {
      continue;
    }
    counts.all += 1;
    match doc.kind.as_str() {
      "direct" => counts.direct += 1,
      "group" => counts.group += 1,
      "note" => counts.note += 1,
      _ => {}
    }
    if scope != "all" && doc.kind != scope {
      continue;
    }
    let title_hit = terms.iter().any(|t| doc.raw_title.to_lowercase().contains(t));
    let score = if title_hit { 2.0 } else { 1.0 };
    matched.push(CrossAccountSearchHit {
      doc_id: doc.doc_id,
      kind: doc.kind,
      provider_id: doc.provider_id,
      provider_name: doc.provider_name,
      account_uuid: doc.account_uuid,
      account_alias: doc.account_alias,
      topic_id: (!doc.topic_id.is_empty()).then_some(doc.topic_id),
      topic_title: (!doc.topic_title.is_empty()).then_some(doc.topic_title),
      msg_id: doc.msg_id,
      sender_name: doc.sender_name,
      role: doc.role,
      snippet: make_snippet(&doc.raw_content, raw_query, 120),
      tags: doc.tags,
      created_at_ms: doc.created_at_ms,
      score,
    });
  }

  matched.sort_by(|a, b| {
    b.created_at_ms
      .cmp(&a.created_at_ms)
      .then_with(|| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal))
  });
  matched.truncate(limit);
  (counts, matched)
}

pub fn search_local_data(
  app_data_dir: &Path,
  store: &AccountsStoreFile,
  fts_enabled: bool,
  needs_rebuild: bool,
  raw_query: &str,
  scope: Option<&str>,
  provider_id: Option<&str>,
  account_uuid: Option<&str>,
  limit: usize,
) -> Result<(CrossAccountSearchResponse, bool), String> {
  let started = Instant::now();
  let query = raw_query.trim().to_string();
  let norm_scope = match scope.map(str::trim).unwrap_or("all") {
    "direct" => "direct",
    "group" => "group",
    "note" => "note",
    _ => "all",
  };
  let provider_filter = provider_id.map(str::trim).filter(|s| !s.is_empty());
  let account_filter = account_uuid.map(str::trim).filter(|s| !s.is_empty());
  let max_hits = limit.clamp(1, 200);

  if query.is_empty() {
    let status = get_index_status(app_data_dir, fts_enabled, needs_rebuild);
    return Ok((
      CrossAccountSearchResponse {
        query,
        engine: if fts_enabled { "fts5".to_string() } else { "scan".to_string() },
        fts_enabled,
        total_hits: 0,
        elapsed_ms: started.elapsed().as_millis() as u64,
        counts: CrossAccountSearchCounts::default(),
        hits: Vec::new(),
        index_status: status,
      },
      false,
    ));
  }

  if !fts_enabled {
    let (counts, hits) = scan_local_without_fts(
      app_data_dir,
      store,
      &query,
      norm_scope,
      provider_filter,
      account_filter,
      max_hits,
    );
    let total_hits = match norm_scope {
      "direct" => counts.direct,
      "group" => counts.group,
      "note" => counts.note,
      _ => counts.all,
    };
    let status = get_index_status(app_data_dir, false, needs_rebuild);
    return Ok((
      CrossAccountSearchResponse {
        query,
        engine: "scan".to_string(),
        fts_enabled: false,
        total_hits,
        elapsed_ms: started.elapsed().as_millis() as u64,
        counts,
        hits,
        index_status: status,
      },
      false,
    ));
  }

  let db_path = fts_db_path(app_data_dir);
  let mut rebuilt_now = false;
  let index_status = if !db_path.exists() || needs_rebuild || is_index_stale(app_data_dir, store) {
    rebuilt_now = true;
    rebuild_index(app_data_dir, store, true)?
  } else {
    get_index_status(app_data_dir, true, false)
  };

  let Some(fts_expr) = build_fts5_match_query(&query) else {
    let (counts, hits) = scan_local_without_fts(
      app_data_dir,
      store,
      &query,
      norm_scope,
      provider_filter,
      account_filter,
      max_hits,
    );
    let total_hits = match norm_scope {
      "direct" => counts.direct,
      "group" => counts.group,
      "note" => counts.note,
      _ => counts.all,
    };
    return Ok((
      CrossAccountSearchResponse {
        query,
        engine: "scan".to_string(),
        fts_enabled: true,
        total_hits,
        elapsed_ms: started.elapsed().as_millis() as u64,
        counts,
        hits,
        index_status,
      },
      rebuilt_now,
    ));
  };

  let conn = Connection::open_with_flags(&db_path, OpenFlags::SQLITE_OPEN_READ_ONLY)
    .map_err(|e| format!("打开 FTS5 索引库失败: {e}"))?;
  conn
    .busy_timeout(std::time::Duration::from_secs(3))
    .map_err(|e| e.to_string())?;

  let pf_val = provider_filter.unwrap_or("");
  let af_val = account_filter.unwrap_or("");

  let mut counts = CrossAccountSearchCounts::default();
  {
    let mut cnt_stmt = conn
      .prepare(
        "SELECT d.kind, COUNT(*)
         FROM search_fts
         JOIN search_docs d ON d.doc_id = search_fts.doc_id
         WHERE search_fts MATCH ?1
           AND (?2 = '' OR LOWER(d.provider_id) = LOWER(?2))
           AND (?3 = '' OR LOWER(d.account_uuid) = LOWER(?3))
         GROUP BY d.kind",
      )
      .map_err(|e| format!("执行 FTS5 聚合统计失败: {e}"))?;
    let mut rows = cnt_stmt
      .query(params![&fts_expr, pf_val, af_val])
      .map_err(|e| format!("查询 FTS5 计数失败: {e}"))?;
    while let Ok(Some(row)) = rows.next() {
      let kind: String = row.get(0).unwrap_or_default();
      let cnt: i64 = row.get(1).unwrap_or(0);
      let c = cnt.max(0) as usize;
      match kind.as_str() {
        "direct" => counts.direct = c,
        "group" => counts.group = c,
        "note" => counts.note = c,
        _ => {}
      }
      counts.all += c;
    }
  }

  let mut hits: Vec<CrossAccountSearchHit> = Vec::new();
  {
    let mut stmt = conn
      .prepare(
        "SELECT d.doc_id, d.kind, d.provider_id, d.provider_name, d.account_uuid, d.account_alias,
                d.topic_id, d.topic_title, d.msg_id, d.sender_name, d.role, d.tags_text,
                d.raw_content, d.created_at_ms,
                bm25(search_fts, 0.0, 2.0, 1.0, 0.8) AS rank_score
         FROM search_fts
         JOIN search_docs d ON d.doc_id = search_fts.doc_id
         WHERE search_fts MATCH ?1
           AND (?2 = 'all' OR d.kind = ?2)
           AND (?3 = '' OR LOWER(d.provider_id) = LOWER(?3))
           AND (?4 = '' OR LOWER(d.account_uuid) = LOWER(?4))
         ORDER BY rank_score ASC, d.created_at_ms DESC
         LIMIT ?5",
      )
      .map_err(|e| format!("执行 FTS5 检索失败: {e}"))?;
    let mut rows = stmt
      .query(params![&fts_expr, norm_scope, pf_val, af_val, max_hits as i64])
      .map_err(|e| format!("读取 FTS5 命中失败: {e}"))?;
    while let Ok(Some(row)) = rows.next() {
      let topic_id_raw: String = row.get(6).unwrap_or_default();
      let topic_title_raw: String = row.get(7).unwrap_or_default();
      let tags_text: String = row.get(11).unwrap_or_default();
      let raw_content: String = row.get(12).unwrap_or_default();
      let created_at_ms: i64 = row.get(13).unwrap_or(0);
      let rank_score: f64 = row.get(14).unwrap_or(0.0);
      let tags: Vec<String> = tags_text
        .split_whitespace()
        .map(ToString::to_string)
        .collect();
      hits.push(CrossAccountSearchHit {
        doc_id: row.get(0).unwrap_or_default(),
        kind: row.get(1).unwrap_or_default(),
        provider_id: row.get(2).unwrap_or_default(),
        provider_name: row.get(3).unwrap_or_default(),
        account_uuid: row.get(4).unwrap_or_default(),
        account_alias: row.get(5).unwrap_or_default(),
        topic_id: (!topic_id_raw.is_empty()).then_some(topic_id_raw),
        topic_title: (!topic_title_raw.is_empty()).then_some(topic_title_raw),
        msg_id: row.get(8).unwrap_or_default(),
        sender_name: row.get(9).unwrap_or_default(),
        role: row.get(10).unwrap_or_default(),
        snippet: make_snippet(&raw_content, &query, 120),
        tags,
        created_at_ms: created_at_ms.max(0) as u64,
        score: -rank_score,
      });
    }
  }

  let total_hits = match norm_scope {
    "direct" => counts.direct,
    "group" => counts.group,
    "note" => counts.note,
    _ => counts.all,
  };

  Ok((
    CrossAccountSearchResponse {
      query,
      engine: "fts5".to_string(),
      fts_enabled: true,
      total_hits,
      elapsed_ms: started.elapsed().as_millis() as u64,
      counts,
      hits,
      index_status,
    },
    rebuilt_now,
  ))
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::storage::{CueDirectChatRecord, GroupReplyStatus};

  struct TempDir(PathBuf);
  impl TempDir {
    fn new(tag: &str) -> Self {
      let path = std::env::temp_dir().join(format!(
        "rainbow-fts-{tag}-{}",
        uuid::Uuid::new_v4().simple()
      ));
      fs::create_dir_all(&path).unwrap();
      Self(path)
    }
  }
  impl Drop for TempDir {
    fn drop(&mut self) {
      let _ = fs::remove_dir_all(&self.0);
    }
  }

  #[test]
  fn tokenizer_and_fts_query_handle_cjk_and_latin() {
    assert_eq!(tokenize_for_fts("Rainbow 跨账号搜索 MCP"), "rainbow 跨 账 号 搜 索 mcp");
    assert_eq!(
      build_fts5_match_query("跨账号 MCP").as_deref(),
      Some("\"跨 账 号\" AND \"mcp\"*")
    );
    assert_eq!(build_fts5_match_query("配额").as_deref(), Some("\"配 额\""));
    assert_eq!(build_fts5_match_query("群").as_deref(), Some("\"群\""));
  }

  #[test]
  fn fts5_rebuild_search_disable_and_clear_work_end_to_end() {
    let dir = TempDir::new("e2e");
    let mut store = AccountsStoreFile::default();
    store.cue_direct_chats.push(CueDirectChatRecord {
      provider_id: Some(ProviderId::muse()),
      account_uuid: "u-1".to_string(),
      thread_url: None,
      last_remote_event_id: None,
      active_topic_id: None,
      active_topic_title: None,
      archived_topics: Vec::new(),
      messages: vec![GroupChatMessage {
        id: "m-1".to_string(),
        role: "assistant".to_string(),
        sender: None,
        sender_name: "Muse主力".to_string(),
        content: "本地 MCP 服务端已启用 127.0.0.1 鉴权并完成跨账号额度核查。".to_string(),
        created_at_ms: 1_700_000_001_000,
        status: GroupReplyStatus::Done,
        targets: Vec::new(),
        error: None,
        stage_label: None,
        hop_depth: 0,
        auto_routed_channel: None,
        media: Vec::new(),
        pending_approval: None,
        remote_id: None,
        note_actions: Vec::new(),
        reply_to_id: None,
        task: None,
      }],
    });
    store.notes.push(NoteRecord {
      id: "n-1".to_string(),
      title: "Rainbow 跨账号索引备忘".to_string(),
      content: "SQLite FTS5 索引支持一键清除与开关控制。".to_string(),
      tags: vec!["fts5".to_string(), "mcp".to_string()],
      pinned: true,
      source_label: Some("本地".to_string()),
      created_at_ms: 1_700_000_002_000,
      updated_at_ms: 1_700_000_002_000,
      visibility: crate::storage::NoteVisibility::All,
      allowed_account_ids: Vec::new(),
    });

    let st = rebuild_index(&dir.0, &store, true).unwrap();
    assert!(st.index_exists);
    assert_eq!(st.indexed_docs, 2);
    assert_eq!(st.direct_docs, 1);
    assert_eq!(st.note_docs, 1);

    let (res, _) = search_local_data(&dir.0, &store, true, false, "跨账号", None, None, None, 20).unwrap();
    assert_eq!(res.engine, "fts5");
    assert_eq!(res.total_hits, 2);

    let (res_note, _) = search_local_data(&dir.0, &store, true, false, "FTS5 清除", Some("note"), None, None, 20).unwrap();
    assert_eq!(res_note.total_hits, 1);
    assert_eq!(res_note.hits[0].kind, "note");

    // Clear removes files cleanly
    let cleared = clear_index(&dir.0, false).unwrap();
    assert!(!cleared.index_exists);
    assert_eq!(cleared.indexed_docs, 0);
    assert_eq!(cleared.index_size_bytes, 0);

    // Disabled FTS falls back to scan without recreating search_fts.db
    let (res_scan, _) = search_local_data(&dir.0, &store, false, false, "跨账号", None, None, None, 20).unwrap();
    assert_eq!(res_scan.engine, "scan");
    assert_eq!(res_scan.total_hits, 2);
    assert!(!fts_db_path(&dir.0).exists());
  }

  #[test]
  fn stale_fts_index_rebuilds_automatically_after_restart_without_memory_dirty_flag() {
    let dir = TempDir::new("restart-stale");
    let mut store = AccountsStoreFile::default();
    store.notes.push(NoteRecord {
      id: "n-1".to_string(),
      title: "初版备忘".to_string(),
      content: "旧内容 alpha".to_string(),
      tags: vec![],
      pinned: false,
      source_label: None,
      created_at_ms: 1_700_000_001_000,
      updated_at_ms: 1_700_000_001_000,
      visibility: crate::storage::NoteVisibility::All,
      allowed_account_ids: Vec::new(),
    });
    rebuild_index(&dir.0, &store, true).unwrap();
    assert!(!is_index_stale(&dir.0, &store));

    // Simulate new note persisted before app restart, then process restarts with needs_rebuild=false
    store.notes.push(NoteRecord {
      id: "n-2".to_string(),
      title: "重启后新笔记".to_string(),
      content: "重启后新增关键词 nebula".to_string(),
      tags: vec![],
      pinned: false,
      source_label: None,
      created_at_ms: 1_700_000_005_000,
      updated_at_ms: 1_700_000_005_000,
      visibility: crate::storage::NoteVisibility::All,
      allowed_account_ids: Vec::new(),
    });
    assert!(is_index_stale(&dir.0, &store));

    let (res, rebuilt) =
      search_local_data(&dir.0, &store, true, false, "nebula", None, None, None, 20).unwrap();
    assert!(rebuilt);
    assert_eq!(res.total_hits, 1);
    assert_eq!(res.hits[0].msg_id, "n-2");
    assert!(!is_index_stale(&dir.0, &store));
  }
}
