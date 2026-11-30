import { test, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "zfb-pipe-"));
const db = await import("../lib/db.js");
const { updateConfig } = await import("../lib/config.js");
const { createPipeline } = await import("../lib/pipeline.js");
const { RateLimiter } = await import("../lib/policy.js");

const OWN = "999";
let seq = 0;
const zmsg = (threadId, type, content, extra = {}) => ({
  type,
  threadId,
  isSelf: false,
  data: { msgId: String(++seq), uidFrom: "u-mom", dName: "Mẹ", ts: String(Date.now()), content, ...extra },
});

function fakeLLM(reply) {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url, body: JSON.parse(opts.body) });
    return { ok: true, json: async () => ({ choices: [{ message: { content: reply } }] }) };
  };
  return { calls, fetchImpl };
}

function setup(reply = '{"reply": true, "text": "Dạ con về lúc 7h ạ"}') {
  const sent = [];
  const events = [];
  const llm = fakeLLM(reply);
  const p = createPipeline({
    ownId: () => OWN,
    sendText: async (threadId, type, text) => sent.push({ threadId, type, text }),
    resolveTitle: async (id, type) => (type === 1 ? "Nhà mình" : "Mẹ"),
    emit: (e, payload) => events.push({ e, payload }),
    fetchImpl: llm.fetchImpl,
    delay: () => 0,
    limiter: new RateLimiter(),
  });
  return { p, sent, events, llm };
}

before(() => {
  db.initDb(":memory:");
  updateConfig({ botEnabled: true, llmApiKey: "test-key", triggerNames: "chị Hai", botPrefix: "🤖 " });
});

test("cuộc chat mới: lưu tin, lấy tên, nhưng KHÔNG gọi AI vì chưa được cho phép", async () => {
  const { p, llm, sent } = setup();
  const r = await p.handle(zmsg("dm-1", 0, "Con ơi"));
  assert.equal(r.action, "skip");
  assert.equal(llm.calls.length, 0);
  assert.equal(sent.length, 0);
  assert.equal(db.getThread("dm-1").title, "Mẹ");
  assert.equal(db.getThread("dm-1").allowed, 0);
});

test("đã cho phép, chưa bật tự gửi → soạn NHÁP, không gửi", async () => {
  const { p, llm, sent, events } = setup();
  db.updateThreadFlags("dm-1", { allowed: true });
  const r = await p.handle(zmsg("dm-1", 0, "Tối nay mấy giờ con về?"));
  assert.equal(r.action, "draft");
  assert.equal(sent.length, 0);
  assert.equal(r.text, "🤖 Dạ con về lúc 7h ạ");
  assert.equal(db.listPendingDrafts().length, 1);
  assert.ok(events.some((x) => x.e === "draft"));
  // ngữ cảnh: tin "Con ơi" trước đó phải có trong prompt
  const userPrompt = llm.calls[0].body.messages[1].content;
  assert.match(userPrompt, /Con ơi/);
  assert.match(userPrompt, /Tối nay mấy giờ con về/);
});

test("cooldown: tin thứ 2 ngay sau đó không gọi AI", async () => {
  const s = setup();
  db.updateThreadFlags("dm-2", {}); // chưa có
  db.upsertThread({ id: "dm-2", type: 0, title: "Bố" });
  db.updateThreadFlags("dm-2", { allowed: true, autoSend: true });
  assert.equal((await s.p.handle(zmsg("dm-2", 0, "a"))).action, "sent");
  assert.equal((await s.p.handle(zmsg("dm-2", 0, "b"))).action, "skip");
  assert.equal(s.llm.calls.length, 1);
  assert.equal(s.sent.length, 1);
});

test("nhóm đã cho phép: tin chung chung bị bỏ qua, gọi tên thì xử lý", async () => {
  const s = setup();
  db.upsertThread({ id: "grp", type: 1, title: "Nhà mình" });
  db.updateThreadFlags("grp", { allowed: true });
  assert.equal((await s.p.handle(zmsg("grp", 1, "Hôm nay trời đẹp quá"))).action, "skip");
  assert.equal((await s.p.handle(zmsg("grp", 1, "Chị Hai ơi mai đón bé mấy giờ?"))).action, "draft");
  assert.equal(s.llm.calls.length, 1);
});

test("AI trả lời sai định dạng hoặc từ chối → không gửi, không tạo nháp", async () => {
  const s = setup("Xin lỗi, tôi không thể giúp việc này.");
  db.upsertThread({ id: "dm-3", type: 0, title: "Em" });
  db.updateThreadFlags("dm-3", { allowed: true, autoSend: true });
  const before = db.listPendingDrafts().length;
  assert.equal((await s.p.handle(zmsg("dm-3", 0, "hi"))).action, "ai_skip");
  assert.equal(s.sent.length, 0);
  assert.equal(db.listPendingDrafts().length, before);
});

test("tin trùng (Zalo gửi lại) chỉ xử lý 1 lần; tin của mình không bao giờ xử lý", async () => {
  const s = setup();
  db.upsertThread({ id: "dm-4", type: 0, title: "Cô" });
  db.updateThreadFlags("dm-4", { allowed: true });
  const m = zmsg("dm-4", 0, "alo");
  await s.p.handle(m);
  assert.equal((await s.p.handle(m)).action, "duplicate");
  const mine = { ...zmsg("dm-4", 0, "chị nhắn"), isSelf: true };
  assert.equal((await s.p.handle(mine)).action, "self");
  assert.equal(s.llm.calls.length, 1);
});

test("log mặc định KHÔNG chứa nội dung tin nhắn", async () => {
  const s = setup();
  await s.p.handle(zmsg("dm-5", 0, "mật khẩu wifi là 12345678"));
  const logs = db.listLogs(50).map((l) => l.summary).join("\n");
  assert.doesNotMatch(logs, /12345678/);
});

test("công tắc tổng TẮT: không gọi AI dù cuộc chat được phép", async () => {
  const s = setup();
  updateConfig({ botEnabled: false });
  db.upsertThread({ id: "dm-6", type: 0, title: "Dì" });
  db.updateThreadFlags("dm-6", { allowed: true, autoSend: true });
  assert.equal((await s.p.handle(zmsg("dm-6", 0, "alo"))).action, "skip");
  assert.equal(s.llm.calls.length, 0);
  updateConfig({ botEnabled: true });
});
