import { getSetting, setSetting } from "./db.js";

// Mặc định an toàn: bot TẮT, chưa nhóm nào được phép, chỉ soạn nháp.
export const DEFAULTS = {
  botEnabled: false, // công tắc tổng (kill switch)
  llmBaseUrl: "https://api.groq.com/openai/v1",
  llmModel: "llama-3.3-70b-versatile",
  llmApiKey: "",
  persona:
    "Bạn là trợ lý của chị trong nhóm gia đình. Xưng hô lễ phép, ấm áp, ngắn gọn như người nhà nói chuyện.",
  familyNotes: "",
  triggerNames: "", // tên gọi khiến bot trả lời trong nhóm, cách nhau dấu phẩy
  botPrefix: "🤖 ",
  contextSize: 15,
  cooldownSec: 60, // mỗi cuộc chat tối đa 1 lần trả lời / cooldownSec
  maxPerMinute: 6, // tổng số trả lời mọi cuộc chat / phút
  logContent: false, // false = log không ghi nội dung tin nhắn
};

const NUMBER_LIMITS = {
  contextSize: [0, 50],
  cooldownSec: [5, 3600],
  maxPerMinute: [1, 30],
};

export function getConfig() {
  const cfg = {};
  for (const [k, v] of Object.entries(DEFAULTS)) {
    const stored = getSetting(k);
    cfg[k] = stored === undefined ? v : stored;
  }
  return cfg;
}

export function maskKey(key) {
  if (!key) return "";
  return key.length <= 8 ? "••••" : `${key.slice(0, 4)}…${key.slice(-4)}`;
}

// Bản gửi ra trình duyệt: KHÔNG bao giờ chứa API key thật.
export function publicConfig(cfg = getConfig()) {
  const { llmApiKey, ...rest } = cfg;
  return { ...rest, llmApiKeySet: Boolean(llmApiKey), llmApiKeyHint: maskKey(llmApiKey) };
}

export function updateConfig(patch) {
  const errors = [];
  for (const [k, v] of Object.entries(patch)) {
    if (!(k in DEFAULTS)) continue;
    if (k === "llmApiKey" && (v === "" || v === undefined || v === null)) continue; // để trống = giữ key cũ
    const def = DEFAULTS[k];
    if (typeof def === "boolean") setSetting(k, Boolean(v));
    else if (typeof def === "number") {
      const n = Number(v);
      const [min, max] = NUMBER_LIMITS[k];
      if (!Number.isFinite(n) || n < min || n > max) errors.push(`${k} phải trong khoảng ${min}–${max}`);
      else setSetting(k, Math.round(n));
    } else {
      const s = String(v);
      if (k === "llmBaseUrl" && !/^https:\/\//.test(s)) errors.push("Địa chỉ API phải bắt đầu bằng https://");
      else setSetting(k, k === "llmBaseUrl" ? s.replace(/\/+$/, "") : s);
    }
  }
  return errors;
}
