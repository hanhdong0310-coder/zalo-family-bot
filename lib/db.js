import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";

export const DATA_DIR = process.env.DATA_DIR || path.resolve("data");

let db;

export function initDb(file = path.join(DATA_DIR, "bot.db")) {
  if (file !== ":memory:") {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    try {
      fs.chmodSync(path.dirname(file), 0o700); // chỉ chủ máy đọc được (không tác dụng trên Windows)
    } catch {}
  }
  db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      session_version INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS threads (
      id TEXT PRIMARY KEY,
      type INTEGER NOT NULL,              -- 0 = chat riêng, 1 = nhóm
      title TEXT,
      allowed INTEGER NOT NULL DEFAULT 0, -- mặc định ĐÓNG
      auto_send INTEGER NOT NULL DEFAULT 0,
      last_message_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      sender_id TEXT,
      sender_name TEXT,
      is_self INTEGER NOT NULL DEFAULT 0,
      sent_by_bot INTEGER NOT NULL DEFAULT 0,
      content TEXT NOT NULL,
      ts INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_messages_thread_ts ON messages(thread_id, ts);
    CREATE TABLE IF NOT EXISTS drafts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      thread_id TEXT NOT NULL,
      thread_type INTEGER NOT NULL,
      reply_to TEXT,
      reply_to_text TEXT,
      text TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', -- pending | sent | discarded
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts INTEGER NOT NULL,
      level TEXT NOT NULL,
      event TEXT NOT NULL,
      summary TEXT NOT NULL
    );
  `);
  return db;
}

export const getDb = () => db;

// ---------- settings ----------
export function getSetting(key) {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key);
  return row ? JSON.parse(row.value) : undefined;
}
export function setSetting(key, value) {
  db.prepare(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
  ).run(key, JSON.stringify(value));
}

// ---------- threads ----------
export function upsertThread({ id, type, title, lastMessageAt }) {
  db.prepare(
    `INSERT INTO threads (id, type, title, last_message_at) VALUES (@id, @type, @title, @lastMessageAt)
     ON CONFLICT(id) DO UPDATE SET
       title = COALESCE(excluded.title, threads.title),
       last_message_at = MAX(COALESCE(threads.last_message_at, 0), COALESCE(excluded.last_message_at, 0))`
  ).run({ id: String(id), type, title: title ?? null, lastMessageAt: lastMessageAt ?? null });
}
export function getThread(id) {
  return db.prepare("SELECT * FROM threads WHERE id = ?").get(String(id));
}
export function listThreads() {
  return db.prepare("SELECT * FROM threads ORDER BY COALESCE(last_message_at, 0) DESC").all();
}
export function updateThreadFlags(id, { allowed, autoSend }) {
  const t = getThread(id);
  if (!t) return null;
  db.prepare("UPDATE threads SET allowed = ?, auto_send = ? WHERE id = ?").run(
    allowed === undefined ? t.allowed : allowed ? 1 : 0,
    autoSend === undefined ? t.auto_send : autoSend ? 1 : 0,
    String(id)
  );
  return getThread(id);
}

// ---------- messages ----------
export function insertMessage(m) {
  return db
    .prepare(
      `INSERT OR IGNORE INTO messages (id, thread_id, sender_id, sender_name, is_self, sent_by_bot, content, ts)
       VALUES (@id, @threadId, @senderId, @senderName, @isSelf, @sentByBot, @content, @ts)`
    )
    .run({
      id: String(m.id),
      threadId: String(m.threadId),
      senderId: m.senderId ? String(m.senderId) : null,
      senderName: m.senderName ?? null,
      isSelf: m.isSelf ? 1 : 0,
      sentByBot: m.sentByBot ? 1 : 0,
      content: m.content,
      ts: m.ts,
    }).changes;
}
export function recentMessages(threadId, limit) {
  return db
    .prepare("SELECT * FROM messages WHERE thread_id = ? ORDER BY ts DESC LIMIT ?")
    .all(String(threadId), limit)
    .reverse();
}

// ---------- drafts ----------
export function createDraft(d) {
  const info = db
    .prepare(
      `INSERT INTO drafts (thread_id, thread_type, reply_to, reply_to_text, text, created_at)
       VALUES (@threadId, @threadType, @replyTo, @replyToText, @text, @createdAt)`
    )
    .run({ ...d, createdAt: Date.now() });
  return getDraft(info.lastInsertRowid);
}
export function getDraft(id) {
  return db.prepare("SELECT * FROM drafts WHERE id = ?").get(id);
}
export function listPendingDrafts() {
  return db
    .prepare(
      `SELECT d.*, t.title AS thread_title FROM drafts d LEFT JOIN threads t ON t.id = d.thread_id
       WHERE d.status = 'pending' ORDER BY d.created_at DESC`
    )
    .all();
}
export function setDraftStatus(id, status, text) {
  db.prepare("UPDATE drafts SET status = ?, text = COALESCE(?, text) WHERE id = ?").run(status, text ?? null, id);
}

// ---------- logs ----------
const LOG_RETENTION_MS = 7 * 24 * 3600 * 1000;
export function insertLog({ level, event, summary }) {
  const ts = Date.now();
  const info = db.prepare("INSERT INTO logs (ts, level, event, summary) VALUES (?, ?, ?, ?)").run(ts, level, event, summary);
  if (info.lastInsertRowid % 100 === 0) pruneLogs();
  return { id: info.lastInsertRowid, ts, level, event, summary };
}
export function pruneLogs() {
  db.prepare("DELETE FROM logs WHERE ts < ?").run(Date.now() - LOG_RETENTION_MS);
}
export function listLogs(limit = 200) {
  return db.prepare("SELECT * FROM logs ORDER BY id DESC LIMIT ?").all(limit);
}

// ---------- users ----------
export const countUsers = () => db.prepare("SELECT COUNT(*) AS n FROM users").get().n;
export const getUserByName = (u) => db.prepare("SELECT * FROM users WHERE username = ?").get(u);
export function createUser(username, hash) {
  db.prepare("INSERT INTO users (username, password_hash) VALUES (?, ?)").run(username, hash);
}
export function setPassword(username, hash) {
  // tăng session_version để đăng xuất mọi phiên cũ
  return db
    .prepare("UPDATE users SET password_hash = ?, session_version = session_version + 1 WHERE username = ?")
    .run(hash, username).changes;
}
