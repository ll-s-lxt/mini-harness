import { promises as fs } from "node:fs";
import path from "node:path";

/**
 * attachment：把用户 prompt 里的 @文件 引用解析成上下文。
 * 支持文本文件（直接内联）和图片/二进制（只报元信息，交给模型判断）。
 */

export interface Attachment {
  path: string;
  bytes: number;
  kind: "text" | "image" | "binary";
  content?: string;
}

const TEXT_EXT = new Set([
  ".txt", ".md", ".json", ".yaml", ".yml", ".toml", ".ini", ".csv", ".tsv",
  ".ts", ".js", ".tsx", ".jsx", ".py", ".go", ".java", ".rs", ".c", ".h",
  ".css", ".html", ".xml", ".sh", ".sql", ".env", ".log", ".conf",
]);

const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".svg"]);

const MAX_TEXT_BYTES = 200 * 1024;

export async function loadAttachment(file: string): Promise<Attachment> {
  const abs = path.isAbsolute(file) ? file : path.resolve(process.cwd(), file);
  const st = await fs.stat(abs);
  const ext = path.extname(abs).toLowerCase();

  if (IMAGE_EXT.has(ext)) {
    return { path: abs, bytes: st.size, kind: "image" };
  }
  if (!TEXT_EXT.has(ext) && st.size > MAX_TEXT_BYTES) {
    return { path: abs, bytes: st.size, kind: "binary" };
  }
  if (st.size > MAX_TEXT_BYTES) {
    const fd = await fs.open(abs, "r");
    try {
      const buf = Buffer.alloc(MAX_TEXT_BYTES);
      const { bytesRead } = await fd.read(buf, 0, MAX_TEXT_BYTES, 0);
      const text = buf.subarray(0, bytesRead).toString("utf-8");
      return {
        path: abs,
        bytes: st.size,
        kind: "text",
        content: `${text}\n...[文件过大，仅读取前 ${Math.round(MAX_TEXT_BYTES / 1024)}KB]`,
      };
    } finally {
      await fd.close();
    }
  }
  return { path: abs, bytes: st.size, kind: "text", content: await fs.readFile(abs, "utf-8") };
}

/** 把 prompt 中的 @path 替换成附件内容，返回增强后的 prompt */
export async function resolveAttachments(
  prompt: string,
  cwd = process.cwd()
): Promise<{ prompt: string; attachments: Attachment[]; errors: string[] }> {
  const matches = [...prompt.matchAll(/(?:^|\s)@([^\s"'`]+)/g)];
  if (matches.length === 0) return { prompt, attachments: [], errors: [] };

  const attachments: Attachment[] = [];
  const errors: string[] = [];
  const blocks: string[] = [];

  for (const m of matches) {
    const raw = m[1];
    const file = path.isAbsolute(raw) ? raw : path.resolve(cwd, raw);
    try {
      const att = await loadAttachment(file);
      attachments.push(att);
      if (att.kind === "text" && att.content !== undefined) {
        blocks.push(`<attachment path="${att.path}" bytes="${att.bytes}">\n${att.content}\n</attachment>`);
      } else {
        blocks.push(
          `<attachment path="${att.path}" bytes="${att.bytes}" kind="${att.kind}" />`
        );
      }
    } catch (e) {
      errors.push(`@${raw}: ${(e as Error).message}`);
    }
  }

  const stripped = prompt.replace(/(?:^|\s)@([^\s"'`]+)/g, (s) => s.replace(/@[^\s"'`]+/, "")).trim();
  const augmented = blocks.length
    ? `${stripped}\n\n## 用户附加的参考文件\n${blocks.join("\n\n")}`
    : stripped;

  return { prompt: augmented, attachments, errors };
}
