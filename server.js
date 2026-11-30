import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { Server as SocketServer } from "socket.io";
import * as db from "./lib/db.js";
import { getConfig, publicConfig, updateConfig } from "./lib/config.js";
import { buildMessages, callLLM } from "./lib/llm.js";
import { addLog, setLogEmitter } from "./lib/log.js";
import * as auth from "./lib/auth.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(__dirname, "public");

/** Tạo server. `zalo` được truyền vào để test có thể dùng bản giả. */
export function createApp({ zalo: makeZalo }) {
  const app = express();
  const server = http.createServer(app);
  const io = new SocketServer(server);
  const sessionMiddleware = auth.createSessionMiddleware();

  // Chỉ socket đã đăng nhập mới được nhận dữ liệu (QR, tin nhắn, log...)
  io.engine.use(sessionMiddleware);
  io.use((socket, next) => (auth.isSessionValid(socket.request.session) ? next() : next(new Error("unauthorized"))));
  const emit = (event, payload) => io.emit(event, payload);
  setLogEmitter((row) => emit("log", row));
  const zalo = makeZalo({ emit });

  app.disable("x-powered-by");
  app.use(express.json({ limit: "200kb" }));
  app.use(sessionMiddleware);

  // ----- phần công khai: chỉ trang đăng nhập -----
  app.get("/login", (req, res) => res.sendFile(path.join(PUBLIC, "login.html")));
  app.get("/login.js", (req, res) => res.sendFile(path.join(PUBLIC, "login.js")));
  app.get("/style.css", (req, res) => res.sendFile(path.join(PUBLIC, "style.css")));
  app.post("/api/auth/login", auth.loginHandler);

  // ----- mọi thứ còn lại phải đăng nhập -----
  app.use(auth.requireAuth);
  app.use(express.static(PUBLIC, { index: "index.html" }));

  app.post("/api/auth/logout", auth.logoutHandler);
  app.post("/api/auth/change-password", auth.changePasswordHandler);

  app.get("/api/state", (req, res) =>
    res.json({
      user: req.session.user,
      zalo: zalo.publicState(),
      config: publicConfig(),
      threads: db.listThreads(),
      drafts: db.listPendingDrafts(),
      logs: db.listLogs(150),
    })
  );

  app.post("/api/zalo/login", (req, res) => res.json(zalo.startQRLogin()));

  app.patch("/api/threads/:id", (req, res) => {
    const t = db.updateThreadFlags(req.params.id, { allowed: req.body.allowed, autoSend: req.body.autoSend });
    if (!t) return res.status(404).json({ error: "Không tìm thấy cuộc chat" });
    addLog("info", "config", `"${t.title || t.id}": ${t.allowed ? "ĐƯỢC PHÉP" : "không được phép"}, ${t.auto_send ? "tự gửi" : "chỉ soạn nháp"}`);
    emit("thread", t);
    res.json(t);
  });

  app.post("/api/bot", (req, res) => {
    updateConfig({ botEnabled: Boolean(req.body.enabled) });
    addLog(req.body.enabled ? "ok" : "warn", "config", req.body.enabled ? "Bot đã BẬT" : "Bot đã TẮT (công tắc tổng)");
    const cfg = publicConfig();
    emit("config", cfg);
    res.json(cfg);
  });

  app.post("/api/settings", (req, res) => {
    const { botEnabled, ...patch } = req.body || {}; // bật/tắt chỉ qua /api/bot
    const errors = updateConfig(patch);
    if (errors.length) return res.status(400).json({ error: errors.join("; ") });
    addLog("info", "config", "Đã lưu cài đặt");
    const cfg = publicConfig();
    emit("config", cfg);
    res.json(cfg);
  });

  app.post("/api/settings/test-llm", async (req, res) => {
    const cfg = getConfig();
    if (!cfg.llmApiKey) return res.status(400).json({ error: "Chưa nhập API key" });
    try {
      const raw = await callLLM(cfg, buildMessages(cfg, [], { senderName: "Mẹ", text: "Con ơi tối nay mấy giờ con về ăn cơm?" }));
      res.json({ ok: true, sample: raw.slice(0, 500) });
    } catch (err) {
      res.status(502).json({ error: err.message });
    }
  });

  app.post("/api/drafts/:id/send", async (req, res) => {
    const d = db.getDraft(Number(req.params.id));
    if (!d || d.status !== "pending") return res.status(404).json({ error: "Nháp không còn" });
    const text = String(req.body.text ?? d.text).trim();
    if (!text) return res.status(400).json({ error: "Nội dung trống" });
    try {
      await zalo.sendText(d.thread_id, d.thread_type, text, { byBot: true });
    } catch (err) {
      addLog("error", "send", `Gửi thất bại: ${err.message}`);
      return res.status(502).json({ error: err.message });
    }
    db.setDraftStatus(d.id, "sent", text);
    addLog("ok", "send_ok", "Chị đã duyệt và gửi một nháp");
    emit("draft_done", { id: d.id });
    res.json({ ok: true });
  });

  app.post("/api/drafts/:id/discard", (req, res) => {
    db.setDraftStatus(Number(req.params.id), "discarded");
    emit("draft_done", { id: Number(req.params.id) });
    res.json({ ok: true });
  });

  app.use((err, req, res, next) => {
    addLog("error", "http", err.message);
    res.status(500).json({ error: "Lỗi máy chủ" });
  });

  return { app, server, io, zalo };
}

async function main() {
  process.on("unhandledRejection", (err) => console.error("[unhandledRejection]", err));
  process.on("uncaughtException", (err) => {
    console.error("[uncaughtException] Dừng chương trình để tránh chạy trong trạng thái hỏng:", err);
    process.exit(1);
  });

  db.initDb();
  db.pruneLogs();
  auth.ensureAdmin();
  const { createZaloService } = await import("./lib/zalo.js");
  const { server, zalo } = createApp({ zalo: createZaloService });

  const port = Number(process.env.PORT) || 3789;
  // Mặc định chỉ mở trên chính máy này. Muốn cho máy khác cùng Wi-Fi vào: HOST=0.0.0.0 (không khuyến khích).
  const host = process.env.HOST || "127.0.0.1";
  server.on("error", (err) => {
    if (err.code === "EADDRINUSE") {
      console.error(`\nCổng ${port} đang bận. Có thể bot đã chạy ở cửa sổ khác. Tắt cửa sổ đó trước (chạy 2 bot cùng lúc sẽ bị Zalo ngắt kết nối).\n`);
      process.exit(1);
    }
    throw err;
  });
  server.listen(port, host, async () => {
    console.log(`Zalo Family Bot đang chạy: http://${host === "0.0.0.0" ? "127.0.0.1" : host}:${port}`);
    if (await zalo.tryAutoLogin()) console.log("Đã đăng nhập lại Zalo bằng phiên đã lưu.");
    else console.log("Chưa đăng nhập Zalo. Mở trang web và bấm 'Đăng nhập Zalo'.");
  });
  setInterval(() => db.pruneLogs(), 3600 * 1000).unref();
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
