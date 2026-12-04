import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve } from "node:path";

// 别名 -> 主命令（来自 agy 官方 CLI 参考）
const ALIASES = {
  reset: "new", clear: "new",
  switch: "resume", conversation: "resume",
  settings: "config", quota: "usage",
  cs: "codesearch", search: "codesearch",
  branch: "fork", undo: "rewind", record: "voice",
  plugins: "plugin", quit: "exit",
};

// print 模式原生可用的信息类命令：不带会话、不影响上下文
const INFO = new Set(["agents", "changelog", "config", "credits", "hooks", "permissions", "skills", "usage"]);

// TUI 交互命令：print 模式下 agy 会直接拒绝，桥接也无法替代
const UNAVAILABLE = {
  artifact: "产物审阅面板",
  btw: "后台旁路提问，一次性运行没有进行中的回合",
  codesearch: "交互式代码搜索",
  context: "上下文用量面板",
  copy: "复制回复，回复本来就已发到微信",
  diff: "交互式 diff 查看器",
  fork: "分叉会话",
  keybindings: "快捷键编辑器",
  open: "在编辑器中打开文件",
  rename: "重命名会话",
  rewind: "回退对话历史",
  statusline: "状态栏设置",
  tasks: "后台任务面板",
  title: "终端标题",
  voice: "麦克风听写",
  feedback: "反馈面板",
  "remote-control": "远程控制，无头一次性运行没有意义且有安全风险",
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const HELP = `微信斜杠命令（桥接 + agy）
【会话】
/new（/clear /reset）开启新对话
/resume [会话ID] 查看当前会话，或切换到某个会话
/dsh <任务> 调用本机 DSH；/dsh new 开启新的 DSH 对话
【设置（按微信用户保存，重启后保留）】
/model [名称|default] [提示] 查看/切换模型；带提示则只用该模型跑这一条
/effort [low|medium|high] 切换当前模型系列的推理档位（档位内置在模型名里）
/add-dir [路径|clear] 给 agy 增加工作目录
【文件】
/send <路径> 把本机文件发到微信
【信息（直接交给 agy）】
/agents /changelog /config /credits /hooks /permissions /skills /usage
【管理】
/mcp [list|add|remove…] 等同 agy mcp；/plugin [list|install…] 等同 agy plugin
【工作流（交给 agy，未逐一验证）】
/plan /goal /boost /teamwork /browser /grill-me /learn /schedule
【不可用】TUI 交互命令：${Object.keys(UNAVAILABLE).map((c) => "/" + c).join(" ")}
【已拦截】/logout（会清掉令牌，无头环境无法重新登录）`;

export function createRouter({ agyBin, cwd, defaultModel }) {
  function agyCli(args, timeout = 60_000) {
    return new Promise((res) =>
      execFile(agyBin, args, { cwd, timeout, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
        const out = `${stdout ?? ""}${stderr ? `\n${stderr}` : ""}`.trim();
        res({ ok: !err, out: out || (err ? err.message : "(无输出)") });
      }));
  }

  // agy models 要联网，偶发失败；成功的结果缓存 10 分钟，失败时重试一次，仍失败就沿用旧缓存
  let modelCache = { at: 0, list: [] };
  async function listModels() {
    if (modelCache.list.length && Date.now() - modelCache.at < 600_000) return modelCache.list;
    for (let i = 0; i < 2; i++) {
      const { ok, out } = await agyCli(["models"]);
      const list = ok ? out.split("\n").filter((l) => l.includes("\t")).map((l) => {
        const [id, label] = l.split("\t");
        return { id: id.trim(), label: (label ?? "").trim() };
      }) : [];
      if (list.length) { modelCache = { at: Date.now(), list }; return list; }
    }
    return modelCache.list;
  }

  /**
   * 返回：
   *   null                                  不是斜杠命令，按普通消息处理
   *   { reply }                             桥接直接回复文字
   *   { send }                              把本机文件发到微信
   *   { run: { text, model?, raw?, ephemeral? } }  交给 agy 运行
   */
  return async function route(text, ctx) {
    const m = text.match(/^\/([^\s/]+)(?:\s+([\s\S]*))?$/);
    if (!m) return null;
    let name = m[1].toLowerCase();
    name = ALIASES[name] ?? name;
    const rest = (m[2] ?? "").trim();
    const { id, sessions, prefs, saveSessions, savePrefs } = ctx;
    const pref = () => (prefs[id] ??= {});

    switch (name) {
      case "help":
        return { reply: HELP };

      case "dsh":
        return { dshTask: rest };

      case "new": {
        const had = id in sessions;
        delete sessions[id];
        await saveSessions();
        return { reply: had ? "已开启新对话，之前的上下文不再带入。" : "当前本来就是新对话。" };
      }

      case "resume": {
        if (!rest) {
          const cur = sessions[id];
          return { reply: `${cur ? `当前会话：${cur}` : "当前没有进行中的会话（下一条消息会新建）。"}\n切换：/resume <会话ID>` };
        }
        if (!UUID.test(rest)) return { reply: "会话 ID 格式不对，应为形如 xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx 的 UUID。" };
        sessions[id] = rest.toLowerCase();
        await saveSessions();
        return { reply: `已切换到会话 ${rest}，下一条消息会接着它继续。` };
      }

      case "model": {
        const models = await listModels();
        const list = models.map((x) => `  ${x.id}  ${x.label}`).join("\n") || "  (获取模型列表失败)";
        if (!rest) {
          return { reply: `当前模型：${pref().model ?? defaultModel}${pref().model ? "" : "（默认）"}\n可选：\n${list}\n切换：/model <id或名称>；恢复默认：/model default` };
        }
        const low = rest.toLowerCase();
        if (low === "default") {
          delete pref().model;
          await savePrefs();
          return { reply: `已恢复默认模型：${defaultModel}` };
        }
        // 名称可能带空格（如 "Claude Sonnet 4.6 (Thinking)"），取能匹配 id 或名称的最长前缀，其后的部分作为一次性提示
        let hit = null, hitLen = 0;
        for (const x of models) {
          for (const key of [x.id, x.label]) {
            const k = key.toLowerCase();
            if (k && (low === k || low.startsWith(k + " ")) && k.length > hitLen) { hit = x; hitLen = k.length; }
          }
        }
        if (!models.length) return { reply: "获取模型列表失败（网络问题），请稍后重试。" };
        if (!hit) return { reply: `没有找到模型“${rest.split(/\s+/)[0]}”。可选：\n${list}` };
        const prompt = rest.slice(hitLen).trim();
        if (prompt) return { run: { text: prompt, model: hit.id } };
        pref().model = hit.id;
        await savePrefs();
        return { reply: `已切换模型：${hit.id}（${hit.label}），对之后所有消息生效。` };
      }

      case "effort": {
        // 现有模型的推理档位都内置在模型名里（-high/-medium/-low），agy 的 --effort 会与之冲突或不被支持，
        // 所以 /effort 的实现是在同一系列里切换档位变体
        const cur = pref().model ?? defaultModel;
        const fam = cur.match(/^(.*)-(high|medium|low)$/);
        if (!rest) {
          return { reply: fam
            ? `当前模型：${cur}（档位 ${fam[2]}）\n切换档位：/effort low | medium | high`
            : `当前模型 ${cur} 没有可调的推理档位。\n要调整档位请换成带档位的模型，如 /model gemini-3.8-flash-high` };
        }
        const level = rest.toLowerCase();
        if (!fam) return { reply: `当前模型 ${cur} 不支持调整推理强度（agy 的 --effort 对它无效）。\n请先 /model 切到带档位的模型，如 gemini-3.8-flash-high。` };
        if (!["low", "medium", "high"].includes(level)) return { reply: `该模型系列只有 low | medium | high 三档，不支持“${rest}”。` };
        const target = `${fam[1]}-${level}`;
        const models = await listModels();
        const hit = models.find((x) => x.id === target);
        if (!models.length) return { reply: "获取模型列表失败（网络问题），请稍后重试。" };
        if (!hit) return { reply: `没有找到 ${target}，发 /model 看可用模型。` };
        pref().model = hit.id;
        await savePrefs();
        return { reply: `已切换到 ${hit.id}（${hit.label}），对之后所有消息生效。` };
      }

      case "add-dir": {
        const dirs = (pref().addDirs ??= []);
        if (!rest) return { reply: dirs.length ? `已添加的工作目录：\n${dirs.join("\n")}\n清空：/add-dir clear` : "还没有额外的工作目录。用法：/add-dir <路径>" };
        if (rest.toLowerCase() === "clear") {
          pref().addDirs = [];
          await savePrefs();
          return { reply: "已清空额外工作目录。" };
        }
        const p = resolve(rest.replace(/^~(?=\/|$)/, homedir()));
        const st = await stat(p).catch(() => null);
        if (!st?.isDirectory()) return { reply: `不是目录或不存在：${p}` };
        if (!dirs.includes(p)) dirs.push(p);
        await savePrefs();
        return { reply: `已添加工作目录：${p}，对之后所有消息生效。` };
      }

      case "send":
        return rest ? { send: rest } : { reply: "用法：/send <本机文件路径>" };

      case "mcp":
      case "plugin": {
        const args = rest.split(/\s+/).filter(Boolean);
        const { out } = await agyCli([name, ...(args.length ? args : ["list"])]);
        return { reply: out };
      }

      case "logout":
        return { reply: "已拦截 /logout：它会清掉 agy 的登录令牌，而无头环境下无法重新登录。需要登出请在本机终端执行。" };

      case "exit":
        return { reply: "桥接不需要退出。要停止服务请在本机用 launchctl bootout。" };
    }

    if (name in UNAVAILABLE) {
      return { reply: `/${m[1].toLowerCase()} 是 TUI 交互命令，用途：${UNAVAILABLE[name]}。agy 的 print 模式不可用，桥接也无法替代。发 /help 看可用命令。` };
    }

    if (INFO.has(name)) return { run: { text: `/${name}${rest ? ` ${rest}` : ""}`, raw: true, ephemeral: true } };

    // 其余（/plan /goal /boost 等工作流，以及技能名）原样交给 agy，保留会话上下文
    return { run: { text, raw: true } };
  };
}
