import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, realpath, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const stateDir = fileURLToPath(new URL("./state/dsh-sessions/", import.meta.url));
const pendingDir = fileURLToPath(new URL("./state/dsh-workspace-pending/", import.meta.url));
const workspaceCwd = process.env.DSH_CWD;
const launcher = process.env.DSH_LAUNCHER;
const executable = launcher || process.env.DSH_BIN || "dsh";
const profile = process.env.DSH_PATCH;

export async function handleDsh(id, task) {
  if (!workspaceCwd) return "请先在微信桥接的启动配置中设置 DSH_CWD。";
  if (!task) return "用法：/dsh <文字任务>；/dsh new 开启新的 DSH 对话。";
  const key = createHash("sha256").update(id).digest("hex");
  const statePath = join(stateDir, key);
  try {
    if (task.toLowerCase() === "new") {
      await unlink(statePath).catch((error) => {
        if (error.code !== "ENOENT") throw error;
      });
      return "已开启新的 DSH 对话。";
    }
    const saved = await readFile(statePath, "utf8").catch((error) => {
      if (error.code === "ENOENT") return "";
      throw error;
    });

    // Older bridge state contains only the session ID. DSH requires the
    // original working directory when resuming an existing session.
    const session = saved.startsWith("{")
      ? JSON.parse(saved)
      : { id: saved, cwd: process.env.DSH_LEGACY_CWD };
    if (session.id && !session.cwd) {
      return "旧 DSH 会话需要设置 DSH_LEGACY_CWD 指向原目录，或发送 /dsh new 开始新会话。";
    }
    const cwd = session.id ? session.cwd : await realpath(workspaceCwd);
    const args = launcher ? ["dsh", "headless"] : ["headless"];
    if (profile) args.push("--patch", profile);
    args.push("--json");
    if (session.id) args.push("--session-id", session.id);
    const { stdout } = await exec(executable, [...args, "--", task], {
      cwd, timeout: 300_000, maxBuffer: 8 * 1024 * 1024,
    });

    const events = stdout.split("\n").filter((line) => line.trim()).map((line) => JSON.parse(line));
    const final = events.findLast((event) => event.type === "final");
    const activeId = events.find((event) => event.type === "session")?.sessionId;
    if (events.some((event) => event.reason?.kind === "error") || !final?.text?.trim() || !activeId) {
      return "DSH 没有返回完整回复，请稍后再试。";
    }
    await mkdir(stateDir, { recursive: true, mode: 0o700 });
    const tempPath = `${statePath}.tmp`;
    await writeFile(tempPath, JSON.stringify({ id: activeId, cwd }), { mode: 0o600 });
    await rename(tempPath, statePath);
    if (!session.id && /^session-[0-9a-f-]{36}$/i.test(activeId)) {
      try {
        await mkdir(pendingDir, { recursive: true, mode: 0o700 });
        await writeFile(join(pendingDir, activeId), "", { mode: 0o600 });
      } catch (error) {
        console.error("[dsh] 无法加入工作区登记队列", error.code ?? error.name);
      }
    }
    console.log("[dsh] 已完成一轮任务");
    return final.text.trim();
  } catch (error) {
    const diagnostic = `${error.stderr ?? ""}\n${error.stdout ?? ""}`;
    if (diagnostic.includes("MISSING_CREDENTIAL")) return "DSH 缺少模型凭据，请在 DSH Web 的模型设置里检查所选模型的凭据。";
    if (error.killed) return "DSH 执行超时，请缩小任务范围后重试。";
    if (sessionIdMissing(diagnostic)) return "原 DSH 会话已不可用。请发送 /dsh new 后重试。";
    console.error("[dsh] 执行失败", error.code ?? error.name);
    return "DSH 执行出错，请查看桥接日志。";
  }
}

function sessionIdMissing(diagnostic) {
  return /session "[^"]+" does not exist/i.test(diagnostic);
}
