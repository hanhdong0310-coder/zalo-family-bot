import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import bcrypt from "bcryptjs";
import session from "express-session";
import * as db from "./db.js";
import { DATA_DIR } from "./db.js";

export const USERNAME = "admin";
const MIN_PASSWORD = 10;
const MAX_FAILS = 5;
const LOCK_MS = 15 * 60 * 1000;

function loadOrCreateSecret() {
  const file = path.join(DATA_DIR, "session-secret");
  try {
    const s = fs.readFileSync(file, "utf8").trim();
    if (s.length >= 32) return s;
  } catch {}
  const s = crypto.randomBytes(32).toString("hex");
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(file, s, { mode: 0o600 });
  return s;
}

/** Lần đầu chạy: tạo mật khẩu ngẫu nhiên và in ra màn hình. Không có admin/admin. */
export function ensureAdmin({ silent = false } = {}) {
  if (db.countUsers() > 0) return null;
  const password = crypto.randomBytes(9).toString("base64url");
  db.createUser(USERNAME, bcrypt.hashSync(password, 12));
  if (!silent) {
    console.log("\n==============================================");
    console.log(" TÀI KHOẢN QUẢN TRỊ ĐƯỢC TẠO LẦN ĐẦU");
    console.log(`   Tên đăng nhập: ${USERNAME}`);
    console.log(`   Mật khẩu:      ${password}`);
    console.log(" Hãy ghi lại và đổi mật khẩu trong mục Tài khoản.");
    console.log(" Quên mật khẩu: chạy  npm run reset-password");
    console.log("==============================================\n");
  }
  return password;
}

export function createSessionMiddleware() {
  return session({
    name: "zfb.sid",
    secret: loadOrCreateSecret(),
    resave: false,
    saveUninitialized: false,
    cookie: { httpOnly: true, sameSite: "strict", maxAge: 7 * 24 * 3600 * 1000 },
  });
}

export function isSessionValid(sess) {
  if (!sess?.user) return false;
  const u = db.getUserByName(sess.user);
  return Boolean(u && u.session_version === sess.v);
}

export function requireAuth(req, res, next) {
  if (isSessionValid(req.session)) return next();
  if (req.path.startsWith("/api/")) return res.status(401).json({ error: "Chưa đăng nhập" });
  return res.redirect("/login");
}

// chặn đoán mật khẩu: 5 lần sai → khóa 15 phút (theo IP)
const attempts = new Map();
function lockedFor(ip) {
  const a = attempts.get(ip);
  return a && a.until > Date.now() ? Math.ceil((a.until - Date.now()) / 60000) : 0;
}

export function loginHandler(req, res) {
  const ip = req.ip;
  const wait = lockedFor(ip);
  if (wait) return res.status(429).json({ error: `Sai quá nhiều lần. Thử lại sau ${wait} phút.` });
  const { username, password } = req.body || {};
  const u = db.getUserByName(String(username || ""));
  const ok = u && bcrypt.compareSync(String(password || ""), u.password_hash);
  if (!ok) {
    const a = attempts.get(ip) || { fails: 0, until: 0 };
    a.fails += 1;
    if (a.fails >= MAX_FAILS) {
      a.until = Date.now() + LOCK_MS;
      a.fails = 0;
    }
    attempts.set(ip, a);
    return res.status(401).json({ error: "Sai tên đăng nhập hoặc mật khẩu" });
  }
  attempts.delete(ip);
  req.session.regenerate((err) => {
    if (err) return res.status(500).json({ error: "Lỗi tạo phiên" });
    req.session.user = u.username;
    req.session.v = u.session_version;
    res.json({ ok: true, username: u.username });
  });
}

export function logoutHandler(req, res) {
  req.session.destroy(() => {
    res.clearCookie("zfb.sid");
    res.json({ ok: true });
  });
}

export function changePasswordHandler(req, res) {
  const { currentPassword, newPassword, confirmPassword } = req.body || {};
  const u = db.getUserByName(req.session.user);
  if (!u || !bcrypt.compareSync(String(currentPassword || ""), u.password_hash)) {
    return res.status(400).json({ error: "Mật khẩu hiện tại không đúng" });
  }
  if (String(newPassword || "").length < MIN_PASSWORD) {
    return res.status(400).json({ error: `Mật khẩu mới phải có ít nhất ${MIN_PASSWORD} ký tự` });
  }
  if (newPassword !== confirmPassword) return res.status(400).json({ error: "Xác nhận mật khẩu không khớp" });
  db.setPassword(u.username, bcrypt.hashSync(newPassword, 12));
  const fresh = db.getUserByName(u.username);
  req.session.v = fresh.session_version; // giữ phiên hiện tại, các phiên khác bị đăng xuất
  res.json({ ok: true });
}

export function resetPassword(username = USERNAME) {
  const password = crypto.randomBytes(9).toString("base64url");
  const hash = bcrypt.hashSync(password, 12);
  if (!db.setPassword(username, hash)) db.createUser(username, hash);
  return password;
}
