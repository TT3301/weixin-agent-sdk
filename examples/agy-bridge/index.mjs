import { execFile } from "node:child_process";
import { readFile, writeFile, stat, readdir, mkdir } from "node:fs/promises";
import { extname, basename, resolve, join } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { saveAttachment, convertForAgy } from "./attach.mjs";
import { createRouter } from "./commands.mjs";
import { handleDsh } from "./dsh.mjs";

// SDK 默认把登录状态写到 ~/.openclaw；这里改成项目自己的 state/ 目录，与 OpenClaw 完全无关
// （必须在加载 SDK 之前设置；已显式设置 OPENCLAW_STATE_DIR 的话尊重它）
process.env.OPENCLAW_STATE_DIR ||= fileURLToPath(new URL("./state/", import.meta.url));
const { isLoggedIn, login, start } = await import("weixin-agent-sdk");

const AGY = process.env.AGY_BIN ?? "agy";
const CWD = process.env.AGY_CWD ?? process.cwd();
const MODEL = process.env.AGY_MODEL ?? "gemini-3.8-flash-medium";
const TIMEOUT = process.env.AGY_TIMEOUT ?? "300s";
const OUT_DIR = fileURLToPath(new URL("./outputs/", import.meta.url));
await mkdir(OUT_DIR, { recursive: true });
const IN_DIR = fileURLToPath(new URL("./inbox/", import.meta.url));
const RETRY_WAITS_MS = (process.env.AGY_RETRY_WAITS ?? "5,10,20,30,45").split(",").map((n) => Number(n) * 1000);
const STATE_FILE = new URL("./sessions.json", import.meta.url);
const PREFS_FILE = new URL("./prefs.json", import.meta.url);

// 微信用户 -> agy conversation_id，重启后保持多轮上下文
let sessions = {};
try { sessions = JSON.parse(await readFile(STATE_FILE, "utf8")); } catch {}

// 微信用户 -> { model, addDirs }，由 /model /effort /add-dir 设置
let prefs = {};
try { prefs = JSON.parse(await readFile(PREFS_FILE, "utf8")); } catch {}
const saveSessions = () => writeFile(STATE_FILE, JSON.stringify(sessions, null, 2));
const savePrefs = () => writeFile(PREFS_FILE, JSON.stringify(prefs, null, 2));
const route = createRouter({ agyBin: AGY, cwd: CWD, defaultModel: MODEL });

const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"]);
const VIDEO_EXT = new Set([".mp4", ".mov", ".m4v", ".webm"]);

async function fileMedia(raw) {
  const path = resolve(raw.trim().replace(/^~(?=\/|$)/, homedir()));
  const st = await stat(path);
  if (!st.isFile()) throw new Error(`不是文件：${path}`);
  const ext = extname(path).toLowerCase();
  const type = IMAGE_EXT.has(ext) ? "image" : VIDEO_EXT.has(ext) ? "video" : "file";
  return { type, url: path, fileName: basename(path) };
}

async function snapshotOutputs() {
  const snap = new Map();
  for (const name of await readdir(OUT_DIR).catch(() => [])) {
    const st = await stat(join(OUT_DIR, name)).catch(() => null);
    if (st?.isFile()) snap.set(name, st.mtimeMs);
  }
  return snap;
}

let bot;
const queues = new Map(); // 同一用户的消息串行处理

const HINT = `[系统提示：你正通过微信与用户对话。
1. 用户要你把本地文件发给他时，在回复里单独写 [[SEND:文件绝对路径]]，可写多个。
2. 你生成的图片、视频、音频等文件，请保存到 ${OUT_DIR} 目录下（用有意义的英文文件名），桥接程序会自动把新文件发到微信。
3. 用户发来的图片、语音等附件，会以本地路径给出，请直接读取并处理（包括 OCR、转写）。]`;

function runAgy(text, conversationId, o = {}) {
  // 斜杠命令必须在提示词开头，不能加系统提示
  const prompt = conversationId || o.raw ? text : `${HINT}\n\n${text}`;
  const args = ["-p", prompt, "--model", o.model ?? MODEL, "--output-format", "json", "--print-timeout", TIMEOUT];
  for (const d of o.addDirs ?? []) args.push("--add-dir", d);
  if (conversationId) args.push("--conversation", conversationId);
  return new Promise((resolve, reject) => {
    execFile(AGY, args, { cwd: CWD, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      try {
        resolve(JSON.parse(stdout));
      } catch {
        console.error("[agy] 无法解析输出:", (err?.message ?? "").slice(0, 500), "stderr:", (stderr ?? "").slice(0, 1000), "stdout:", (stdout ?? "").slice(0, 500));
        reject(new Error(err?.message ?? stderr ?? "agy 无有效输出"));
      }
    });
  });
}

const agent = {
  chat(req) {
    const id = req.conversationId;
    const job = (queues.get(id) ?? Promise.resolve()).then(async () => {
      let text = req.text?.trim() ?? "";
      // 斜杠命令：agy 的 print 模式只支持一部分，其余由桥接实现或友好拒绝
      let run = {};
      if (req.media && /^\/dsh(?:\s|$)/i.test(text)) {
        return { text: "/dsh 当前只接收文字任务，请单独发送指令。" };
      }
      if (text.startsWith("/") && !req.media) {
        let r;
        try {
          r = await route(text, { id, sessions, prefs, saveSessions, savePrefs });
        } catch (e) {
          console.error("[cmd] 出错:", e.message);
          return { text: `命令执行出错：${e.message}` };
        }
        if (r?.dshTask !== undefined) return { text: await handleDsh(id, r.dshTask) };
        if (r?.reply !== undefined) return { text: r.reply };
        if (r?.send) {
          try {
            return { media: await fileMedia(r.send) };
          } catch (e) {
            return { text: `发送失败：${e.message}` };
          }
        }
        if (r?.run) { text = r.run.text; run = r.run; }
      }
      if (req.media) {
        const m = req.media;
        const label = { image: "图片", audio: "语音", video: "视频", file: "文件" }[m.type] ?? "附件";
        const name = m.fileName ? `，文件名：${m.fileName}` : "";
        let path = m.filePath;
        try { path = await saveAttachment(m, IN_DIR); } catch (e) { console.error("[attach] 保存失败，使用临时路径:", e.message); }
        const converted = await convertForAgy(path);
        const extra = converted ? `\n[该文件格式 agy 无法直接解析，已转换为纯文本（制表符分隔），请直接读取这个文本文件：${converted}]` : "";
        text = `${text || `请查看这个${label}并说明内容。`}\n\n[用户通过微信发来一个${label}，本地路径：${path}（${m.mimeType ?? "未知类型"}${name}），请读取该文件后回答。]${extra}`;
      }
      if (!text) return { text: "收到空消息" };
      try {
        const before = await snapshotOutputs();
        const conv = run.ephemeral ? undefined : sessions[id];
        const opts = { model: run.model ?? prefs[id]?.model, addDirs: prefs[id]?.addDirs, raw: run.raw };
        let out = await runAgy(text, conv, opts);
        // 偶发的网络断连（如刷新令牌时 oauth2.googleapis.com EOF）会持续几十秒，按退避间隔重试
        for (const wait of RETRY_WAITS_MS) {
          if (out.status === "SUCCESS" || out.response?.trim()) break;
          console.error(`[agy] 非成功返回，${wait / 1000}s 后重试:`, JSON.stringify(out).slice(0, 600));
          await new Promise((r) => setTimeout(r, wait));
          out = await runAgy(text, conv, opts);
        }
        const after = await snapshotOutputs();
        const fresh = [...after].filter(([n, t]) => before.get(n) !== t).map(([n]) => join(OUT_DIR, n));
        if (!run.ephemeral && out.conversation_id && sessions[id] !== out.conversation_id) {
          sessions[id] = out.conversation_id;
          await saveSessions();
        }
        console.log(`[agy] ${out.status} ${out.duration_seconds?.toFixed(1)}s conv=${out.conversation_id}${out.error ? ` error=${out.error.slice(0, 300)}` : ""}`);
        // agy 回复里的 [[SEND:/路径]] 标记 -> 作为文件发出
        const paths = [];
        const reply = (out.response ?? "")
          .replace(/\[\[SEND:([^\]]+)\]\]/g, (_, p) => (paths.push(p), ""))
          .trim();
        const medias = [];
        const notes = [];
        const seen = new Set();
        for (const p of [...paths, ...fresh]) {
          const key = resolve(p.trim());
          if (seen.has(key)) continue;
          seen.add(key);
          try { medias.push(await fileMedia(p)); } catch (e) { notes.push(`发送失败：${e.message}`); }
        }
        if (out.denied_actions?.length) {
          const names = [...new Set(out.denied_actions.map((a) => a.display_name ?? a.action))].join("、");
          notes.push(`（agy 有操作被拒绝：${names}。无头模式下需在 ~/.gemini/antigravity-cli/settings.json 的 permissions.allow 加规则）`);
        }
        const body = [reply, ...notes].filter(Boolean).join("\n") || (medias.length ? "" : `agy 出错（${out.status}）：${out.error ?? "无返回内容"}${/auth|EOF|network/i.test(out.error ?? "") ? "。多半是连接 Google 服务时网络偶发中断，已自动重试多次，请稍后重发" : ""}`);
        // 一条回复只能带一个媒体，多余的主动发送
        for (const m of medias.slice(1)) await bot.sendMessage({ media: m });
        return { text: body || undefined, media: medias[0] };
      } catch (e) {
        console.error("[agy] error:", e.message);
        return { text: `agy 出错：${e.message}` };
      }
    });
    queues.set(id, job.catch(() => {}));
    return job;
  },
};

if (!isLoggedIn()) await login();
bot = start(agent);
await bot.wait();
