import { execFile } from "node:child_process";
import { copyFile, mkdir, open, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { basename, extname, join } from "node:path";

const VENV_PY = fileURLToPath(new URL("./.venv/bin/python", import.meta.url));
const XLS2TXT = fileURLToPath(new URL("./xls2txt.py", import.meta.url));

/** 按文件头判断类型，mime 缺失时兜底 */
async function sniffExt(path) {
  const fh = await open(path, "r");
  try {
    const { buffer } = await fh.read(Buffer.alloc(16), 0, 16, 0);
    const b = buffer;
    if (b[0] === 0xff && b[1] === 0xd8) return ".jpg";
    if (b.toString("latin1", 1, 4) === "PNG") return ".png";
    if (b.toString("latin1", 0, 3) === "GIF") return ".gif";
    if (b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") return ".webp";
    if (b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WAVE") return ".wav";
    if (b.toString("latin1", 0, 4) === "%PDF") return ".pdf";
    if (b.toString("latin1", 4, 8) === "ftyp") return ".mp4";
    if (b.toString("latin1", 0, 3) === "ID3") return ".mp3";
    return "";
  } finally {
    await fh.close();
  }
}

const MIME_EXT = {
  "image/jpeg": ".jpg", "image/png": ".png", "image/gif": ".gif", "image/webp": ".webp", "image/bmp": ".bmp",
  "audio/wav": ".wav", "audio/x-wav": ".wav", "audio/mpeg": ".mp3", "audio/mp4": ".m4a", "audio/amr": ".amr", "audio/silk": ".silk", "audio/ogg": ".ogg",
  "video/mp4": ".mp4", "video/quicktime": ".mov",
  "application/pdf": ".pdf", "text/plain": ".txt", "text/csv": ".csv", "text/markdown": ".md", "application/json": ".json",
  "application/zip": ".zip",
  "application/msword": ".doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
  "application/vnd.ms-excel": ".xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
  "application/vnd.ms-powerpoint": ".ppt",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
};

/** 把 SDK 下载的 .bin 临时文件复制到持久目录，保留原文件名/补上正确后缀 */
export async function saveAttachment(media, dir, now = Date.now()) {
  await mkdir(dir, { recursive: true });
  const orig = media.fileName ? basename(media.fileName).replace(/[\\/:*?"<>|\0]/g, "_") : "";
  let mimeExt = MIME_EXT[(media.mimeType ?? "").split(";")[0].trim().toLowerCase()] ?? "";
  if (!mimeExt && !extname(orig)) mimeExt = await sniffExt(media.filePath).catch(() => "");
  let name = orig || `${media.type}${mimeExt || ".bin"}`;
  if (!extname(name) && mimeExt) name += mimeExt;
  const dest = join(dir, `${now}-${name}`);
  await copyFile(media.filePath, dest);
  return dest;
}

function run(cmd, args) {
  return new Promise((resolve, reject) =>
    execFile(cmd, args, { timeout: 60_000 }, (err, _out, stderr) => (err ? reject(new Error(stderr || err.message)) : resolve())));
}

/**
 * agy 无头模式不能随意执行命令，所以把它读不了的老格式提前转成文本。
 * 返回转换后的文本路径；不需要转换或转换失败返回 null。
 */
export async function convertForAgy(path) {
  const ext = extname(path).toLowerCase();
  const dest = `${path}.txt`;
  try {
    if (ext === ".xls") await run(VENV_PY, [XLS2TXT, path, dest]);
    else if ([".doc", ".rtf", ".odt"].includes(ext)) await run("textutil", ["-convert", "txt", "-encoding", "UTF-8", "-output", dest, path]);
    else return null;
    return (await stat(dest)).size > 0 ? dest : null;
  } catch (e) {
    console.error(`[attach] 转换 ${ext} 失败:`, e.message.slice(0, 300));
    return null;
  }
}
