import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { io as ioClient } from "socket.io-client";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "zfb-srv-"));
const db = await import("../lib/db.js");
const auth = await import("../lib/auth.js");
const { createApp } = await import("../server.js");

// Zalo giả: có QR "bí mật" để kiểm tra nó không lộ ra khi chưa đăng nhập
const SECRET_QR = "data:image/png;base64,SECRETQR";
const fakeZalo = ({ emit }) => {
  const st = { loggedIn: false, loggingIn: false, qr: { status: "generated", image: SECRET_QR, message: "" } };
  return { publicState: () => st, startQRLogin: () => (emit("state", st), st), sendText: async () => {}, tryAutoLogin: async () => false };
};

let base, server, io, password;

before(async () => {
  db.initDb(":memory:");
  password = auth.ensureAdmin({ silent: true });
  ({ server, io } = createApp({ zalo: fakeZalo }));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  io.close();
  server.close();
});

async function login(pw = password) {
  const res = await fetch(`${base}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: pw }),
  });
  return { res, cookie: res.headers.get("set-cookie")?.split(";")[0] };
}

function connectSocket(cookie) {
  return new Promise((resolve) => {
    const s = ioClient(base, { extraHeaders: cookie ? { Cookie: cookie } : {}, reconnection: false, transports: ["websocket"] });
    const got = [];
    s.onAny((e, p) => got.push({ e, p }));
    s.on("connect", () => setTimeout(() => resolve({ s, ok: true, got }), 100));
    s.on("connect_error", (err) => resolve({ s, ok: false, err: err.message, got }));
  });
}

test("không có mật khẩu mặc định admin/admin", async () => {
  assert.equal((await login("admin")).res.status, 401);
  assert.ok(password.length >= 10);
});

test("chưa đăng nhập: API trả 401, trang chính chuyển về /login, trang login vẫn mở được", async () => {
  assert.equal((await fetch(`${base}/api/state`)).status, 401);
  assert.equal((await fetch(`${base}/api/zalo/login`, { method: "POST" })).status, 401);
  const home = await fetch(`${base}/`, { redirect: "manual" });
  assert.equal(home.status, 302);
  assert.equal(home.headers.get("location"), "/login");
  assert.equal((await fetch(`${base}/app.js`, { redirect: "manual" })).status, 302);
  assert.equal((await fetch(`${base}/login`)).status, 200);
});

test("Socket.IO chưa đăng nhập bị từ chối, không nhận được QR (lỗ hổng của Bài 8)", async () => {
  const anon = await connectSocket();
  assert.equal(anon.ok, false);
  assert.equal(anon.err, "unauthorized");
  const { cookie } = await login();
  const authed = await connectSocket(cookie);
  assert.equal(authed.ok, true);
  // kích hoạt phát QR: socket đã đăng nhập nhận được, socket ẩn danh không
  await fetch(`${base}/api/zalo/login`, { method: "POST", headers: { Cookie: cookie } });
  await new Promise((r) => setTimeout(r, 100));
  assert.ok(authed.got.some((x) => x.e === "state" && x.p.qr.image === SECRET_QR));
  assert.ok(!anon.got.some((x) => x.e === "state"));
  anon.s.close();
  authed.s.close();
});

test("API không bao giờ trả API key thật về trình duyệt", async () => {
  const { cookie } = await login();
  const h = { "Content-Type": "application/json", Cookie: cookie };
  await fetch(`${base}/api/settings`, { method: "POST", headers: h, body: JSON.stringify({ llmApiKey: "gsk_SUPERSECRET1234" }) });
  const text = await (await fetch(`${base}/api/state`, { headers: h })).text();
  assert.doesNotMatch(text, /SUPERSECRET/);
  assert.match(text, /gsk_…1234/);
});

test("cài đặt không hợp lệ bị từ chối", async () => {
  const { cookie } = await login();
  const h = { "Content-Type": "application/json", Cookie: cookie };
  const r = await fetch(`${base}/api/settings`, { method: "POST", headers: h, body: JSON.stringify({ maxPerMinute: 999, llmBaseUrl: "http://x" }) });
  assert.equal(r.status, 400);
});

test("đổi mật khẩu: các phiên khác bị đăng xuất, phiên hiện tại giữ nguyên", async () => {
  const a = await login();
  const b = await login();
  const h = { "Content-Type": "application/json", Cookie: a.cookie };
  const short = await fetch(`${base}/api/auth/change-password`, { method: "POST", headers: h, body: JSON.stringify({ currentPassword: password, newPassword: "123", confirmPassword: "123" }) });
  assert.equal(short.status, 400);
  const newPw = "mat-khau-moi-rat-dai";
  const r = await fetch(`${base}/api/auth/change-password`, { method: "POST", headers: h, body: JSON.stringify({ currentPassword: password, newPassword: newPw, confirmPassword: newPw }) });
  assert.equal(r.status, 200);
  assert.equal((await fetch(`${base}/api/state`, { headers: { Cookie: a.cookie } })).status, 200);
  assert.equal((await fetch(`${base}/api/state`, { headers: { Cookie: b.cookie } })).status, 401);
  assert.equal((await login(password)).res.status, 401);
  assert.equal((await login(newPw)).res.status, 200);
  password = newPw;
});

test("sai mật khẩu 5 lần thì bị khóa (kể cả khi nhập đúng sau đó)", async () => {
  for (let i = 0; i < 5; i++) await login("sai-mat-khau");
  const r = await login(password);
  assert.equal(r.res.status, 429);
});
