import { insertLog } from "./db.js";

let emitter = () => {};
export const setLogEmitter = (fn) => (emitter = fn);

/** level: info | ok | warn | error */
export function addLog(level, event, summary) {
  try {
    const row = insertLog({ level, event, summary: String(summary).slice(0, 500) });
    emitter(row);
  } catch (err) {
    console.error("[log]", err);
  }
  if (level === "error") console.error(`[${event}] ${summary}`);
}
