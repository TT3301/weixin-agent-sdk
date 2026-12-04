import { readdir, readFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const active = fileURLToPath(new URL("./state/dsh-sessions/", import.meta.url));
const pending = fileURLToPath(new URL("./state/dsh-workspace-pending/", import.meta.url));
const sessionIdPattern = /^session-[0-9a-f-]{36}$/i;

async function names(dir) {
  return readdir(dir).catch((error) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
}

export async function registerBridgeSessions(registry, workspacePath) {
  const workspaces = registry.list();
  const workspace = workspaces.find((item) => item.path === workspacePath);
  if (!workspace) return;

  const queued = new Set((await names(pending)).filter((id) => sessionIdPattern.test(id)));
  const candidates = new Set(queued);
  for (const name of await names(active)) {
    if (!/^[0-9a-f]{64}$/.test(name)) continue;
    const saved = await readFile(join(active, name), "utf8").catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return "";
    });
    if (!saved.startsWith("{")) continue;
    const session = JSON.parse(saved);
    if (session.cwd === workspacePath && sessionIdPattern.test(session.id)) candidates.add(session.id);
  }

  let failure;
  for (const id of candidates) {
    try {
      if (!workspaces.some((item) => item.sessionIds.includes(id))) await workspace.attachSession(id);
      if (queued.has(id)) await unlink(join(pending, id));
    } catch (error) {
      if (error.code !== "ENOENT") failure ??= error;
    }
  }
  if (failure) throw failure;
}

export default function apply(ctx, config) {
  const workspacePath = config?.workspacePath;
  if (typeof workspacePath !== "string" || !workspacePath) {
    throw new Error("WeChat workspace registration requires config.workspacePath");
  }
  ctx.inject(["workspaceRegistry"], (scope) => {
    let running = false;
    let lastError;
    const tick = async () => {
      if (running) return;
      running = true;
      try {
        await registerBridgeSessions(scope.workspaceRegistry, workspacePath);
        lastError = undefined;
      } catch (error) {
        if (lastError !== error.message) scope.logger.warn("WeChat workspace registration: %s", error.message);
        lastError = error.message;
      } finally {
        running = false;
      }
    };
    const timer = setInterval(tick, 3000);
    scope.effect(() => () => clearInterval(timer));
    void tick();
  });
}
