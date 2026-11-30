import fs from "node:fs";
import path from "node:path";
import { Zalo, LoginQRCallbackEventType, ThreadType } from "zca-js";
import * as db from "./db.js";
import { DATA_DIR } from "./db.js";
import { addLog } from "./log.js";
import { createPipeline } from "./pipeline.js";

const CRED_FILE = path.join(DATA_DIR, "credentials.json");
const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0";

function loadCredentials() {
  try {
    const c = JSON.parse(fs.readFileSync(CRED_FILE, "utf8"));
    return c.imei && c.cookie && c.userAgent ? c : null;
  } catch {
    return null;
  }
}
function saveCredentials(c) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(CRED_FILE, JSON.stringify(c), { mode: 0o600 });
  try {
    fs.chmodSync(CRED_FILE, 0o600);
  } catch {}
}

export function createZaloService({ emit }) {
  const zalo = new Zalo({ selfListen: true, checkUpdate: false, logging: false });
  let api = null;
  const state = { loggedIn: false, loggingIn: false, listening: false, displayName: null, ownId: null, qr: { status: "idle", image: null, message: "" } };
  const titleCache = new Map();

  const publicState = () => ({ ...state, qr: { ...state.qr } });
  const pushState = () => emit("state", publicState());

  async function resolveTitle(threadId, type) {
    const key = `${type}:${threadId}`;
    if (titleCache.has(key)) return titleCache.get(key);
    let title = null;
    try {
      if (type === ThreadType.Group) {
        const res = await api.getGroupInfo(threadId);
        title = res?.gridInfoMap?.[threadId]?.name ?? null;
      } else {
        const res = await api.getUserInfo(threadId);
        const p = res?.changed_profiles?.[threadId] || res?.changed_profiles?.[`${threadId}_0`];
        title = p?.displayName || p?.zaloName || null;
      }
    } catch (err) {
      addLog("warn", "zalo", `Không lấy được tên cuộc chat: ${err.message}`);
    }
    if (title) titleCache.set(key, title);
    return title;
  }

  async function sendText(threadId, type, text, { byBot }) {
    if (!api) throw new Error("Chưa đăng nhập Zalo");
    const res = await api.sendMessage(text, String(threadId), type === 1 ? ThreadType.Group : ThreadType.User);
    const id = res?.message?.msgId ? String(res.message.msgId) : `local-${Date.now()}`;
    db.insertMessage({ id, threadId, senderId: state.ownId, senderName: state.displayName, isSelf: true, sentByBot: byBot, content: text, ts: Date.now() });
    db.upsertThread({ id: threadId, type, title: null, lastMessageAt: Date.now() });
  }

  const pipeline = createPipeline({ ownId: () => state.ownId, sendText, resolveTitle, emit });

  async function finalizeLogin(newApi) {
    api = newApi;
    state.loggedIn = true;
    state.loggingIn = false;
    state.qr = { status: "done", image: null, message: "" };
    state.ownId = String(api.getOwnId());
    try {
      const info = await api.getUserInfo(state.ownId);
      const p = info?.changed_profiles?.[state.ownId] || info?.changed_profiles?.[`${state.ownId}_0`];
      state.displayName = p?.displayName || p?.zaloName || null;
    } catch {}
    let historyRequested = false;
    api.listener.on("connected", () => {
      state.listening = true;
      addLog("ok", "zalo", "Đã kết nối nhận tin nhắn realtime");
      pushState();
    });
    api.listener.on("closed", (code, reason) => {
      state.listening = false;
      addLog("warn", "zalo", `Mất kết nối nhận tin (${code} ${reason || ""}). Nếu chị vừa mở Zalo Web/PC, kết nối này có thể bị đá ra.`);
      pushState();
    });
    api.listener.on("error", (err) => addLog("error", "zalo", `Lỗi listener: ${err?.message || err}`));
    api.listener.on("cipher_key", () => {
      if (historyRequested) return;
      historyRequested = true;
      api.listener.requestOldMessages(ThreadType.User);
      api.listener.requestOldMessages(ThreadType.Group);
    });
    api.listener.on("old_messages", (msgs) => {
      try {
        const n = pipeline.storeHistory(msgs);
        if (n) addLog("info", "history", `Đã lưu ${n} tin cũ làm ngữ cảnh`);
      } catch (err) {
        addLog("error", "history", err.message);
      }
    });
    api.listener.on("message", (m) => {
      pipeline.handle(m).catch((err) => addLog("error", "pipeline", err.message));
    });
    api.listener.start({ retryOnClose: true });
    addLog("ok", "zalo", `Đã đăng nhập Zalo: ${state.displayName || state.ownId}`);
    pushState();
  }

  async function tryAutoLogin() {
    const creds = loadCredentials();
    if (!creds) return false;
    try {
      await finalizeLogin(await zalo.login(creds));
      return true;
    } catch (err) {
      addLog("warn", "zalo", `Đăng nhập lại bằng phiên đã lưu thất bại, cần quét QR lại: ${err.message}`);
      return false;
    }
  }

  function startQRLogin() {
    if (state.loggedIn || state.loggingIn) return publicState();
    state.loggingIn = true;
    state.qr = { status: "loading", image: null, message: "Đang tạo mã QR…" };
    pushState();
    zalo
      .loginQR({ userAgent: USER_AGENT, language: "vi" }, (event) => {
        switch (event.type) {
          case LoginQRCallbackEventType.QRCodeGenerated:
            state.qr = { status: "generated", image: `data:image/png;base64,${event.data.image}`, message: "Mở app Zalo trên điện thoại → quét mã" };
            break;
          case LoginQRCallbackEventType.QRCodeExpired:
            state.qr = { status: "expired", image: null, message: "Mã QR hết hạn" };
            state.loggingIn = false;
            event.actions?.abort?.();
            break;
          case LoginQRCallbackEventType.QRCodeScanned:
            state.qr = { status: "scanned", image: null, message: `Đã quét (${event.data.display_name}). Bấm xác nhận trên điện thoại…` };
            break;
          case LoginQRCallbackEventType.QRCodeDeclined:
            state.qr = { status: "declined", image: null, message: "Đã từ chối trên điện thoại" };
            state.loggingIn = false;
            event.actions?.abort?.();
            break;
          case LoginQRCallbackEventType.GotLoginInfo:
            saveCredentials({ imei: event.data.imei, cookie: event.data.cookie, userAgent: event.data.userAgent, language: "vi" });
            state.qr = { status: "confirming", image: null, message: "Đang hoàn tất đăng nhập…" };
            break;
        }
        pushState();
      })
      .then((newApi) => newApi && finalizeLogin(newApi))
      .catch((err) => {
        state.loggingIn = false;
        state.qr = { status: "error", image: null, message: `Lỗi đăng nhập: ${err.message}` };
        addLog("error", "zalo", state.qr.message);
        pushState();
      });
    return publicState();
  }

  return { publicState, startQRLogin, tryAutoLogin, sendText, isLoggedIn: () => state.loggedIn };
}
