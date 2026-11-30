import * as cheerio from "cheerio";

/**
 * 轻量 HTML → Markdown 转换器。
 *
 * 目标不是完整还原页面，而是把正文以模型友好的形式交给 Agent：
 * - 去掉脚本、样式、表单、隐藏节点和常见导航/页脚；
 * - 保留标题、段落、列表、代码块、表格、链接、引用；
 * - 链接/图片解析成绝对 URL，只保留 http(s)。
 */

interface DomNode {
  type: string;
  name?: string;
  data?: string;
  attribs?: Record<string, string>;
  children?: DomNode[];
}

interface RenderContext {
  baseUrl: string;
  inPre: boolean;
}

function attr(node: DomNode, name: string): string | undefined {
  return node.attribs?.[name];
}

function children(node: DomNode): DomNode[] {
  return node.children ?? [];
}

function rawText(node: DomNode): string {
  if (node.type === "text") return node.data ?? "";
  return children(node).map(rawText).join("");
}

function resolveHttpUrl(value: string | undefined, baseUrl: string): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.startsWith("#")) return undefined;
  try {
    const url = new URL(trimmed, baseUrl);
    return /^https?:$/i.test(url.protocol) ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

function renderChildren(nodes: DomNode[], ctx: RenderContext): string {
  return nodes.map((node) => renderNode(node, ctx)).join("");
}

function inline(nodes: DomNode[], ctx: RenderContext): string {
  return renderChildren(nodes, ctx).replace(/\s+/g, " ").trim();
}

function codeFence(text: string): string {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  return "`".repeat(longest + 1);
}

function renderNode(node: DomNode, ctx: RenderContext): string {
  if (node.type === "text") {
    const data = node.data ?? "";
    return ctx.inPre ? data : data.replace(/\s+/g, " ");
  }
  if (node.type !== "tag") return "";

  const name = (node.name ?? "").toLowerCase();
  const kids = children(node);
  const inlineCtx: RenderContext = { ...ctx, inPre: false };

  switch (name) {
    case "h1":
    case "h2":
    case "h3":
    case "h4":
    case "h5":
    case "h6": {
      const text = inline(kids, inlineCtx);
      return text ? `\n\n${"#".repeat(Number(name[1]))} ${text}\n\n` : "";
    }
    case "p":
    case "figure":
    case "figcaption":
    case "address":
    case "summary":
    case "details": {
      const text = renderChildren(kids, inlineCtx).trim();
      return text ? `\n\n${text}\n\n` : "";
    }
    case "div":
    case "section":
    case "article":
    case "main":
    case "body":
    case "header":
    case "hgroup":
      return `\n\n${renderChildren(kids, inlineCtx)}\n\n`;
    case "br":
      return "\n";
    case "hr":
      return "\n\n---\n\n";
    case "strong":
    case "b": {
      const text = inline(kids, inlineCtx);
      return text ? `**${text}**` : "";
    }
    case "em":
    case "i":
    case "cite": {
      const text = inline(kids, inlineCtx);
      return text ? `*${text}*` : "";
    }
    case "del":
    case "s":
    case "strike": {
      const text = inline(kids, inlineCtx);
      return text ? `~~${text}~~` : "";
    }
    case "code": {
      if (ctx.inPre) return rawText(node);
      const text = rawText(node);
      if (!text.trim()) return "";
      const fence = codeFence(text);
      return `${fence}${text}${fence}`;
    }
    case "pre": {
      const codeNode = kids.find((child) => child.name === "code") ?? node;
      const text = rawText(codeNode).replace(/\n+$/, "");
      const className = attr(codeNode, "class") ?? "";
      const language = /(?:^|\s)language-([\w+#.-]+)/.exec(className)?.[1] ?? "";
      const fence = codeFence(text);
      return `\n\n${fence}${language}\n${text}\n${fence}\n\n`;
    }
    case "blockquote": {
      const text = renderChildren(kids, inlineCtx).trim();
      if (!text) return "";
      return `\n\n${text
        .split("\n")
        .map((line) => (line.trim() ? `> ${line}` : ">"))
        .join("\n")}\n\n`;
    }
    case "ul":
    case "ol":
      return renderList(node, inlineCtx, name === "ol");
    case "li": {
      const text = renderChildren(kids, inlineCtx).trim();
      return text ? `\n- ${text}\n` : "";
    }
    case "a": {
      const text = inline(kids, inlineCtx);
      const href = resolveHttpUrl(attr(node, "href"), ctx.baseUrl);
      if (!href) return text;
      if (!text) return href;
      return `[${text.replace(/]/g, "\\]")}](${href})`;
    }
    case "img": {
      const src = resolveHttpUrl(attr(node, "src"), ctx.baseUrl);
      if (!src) return "";
      const alt = (attr(node, "alt") ?? "").replace(/\s+/g, " ").trim();
      const width = Number.parseInt(attr(node, "width") ?? "", 10);
      const height = Number.parseInt(attr(node, "height") ?? "", 10);
      if (!alt && width <= 1 && height <= 1) return "";
      return `![${alt.replace(/]/g, "\\]")}](${src})`;
    }
    case "table":
      return renderTable(node, inlineCtx);
    case "dl": {
      let output = "\n\n";
      for (const child of kids) {
        if (child.name === "dt") output += `**${inline(children(child), inlineCtx)}**\n`;
        else if (child.name === "dd") output += `${renderChildren(children(child), inlineCtx).trim()}\n\n`;
      }
      return output;
    }
    case "tr":
    case "td":
    case "th":
    case "tbody":
    case "thead":
    case "tfoot":
      // 表格由 renderTable 统一处理；这里只作为独立节点的兜底。
      return inline(kids, inlineCtx);
    case "sup":
    case "sub":
    case "time":
    case "mark":
    case "span":
    case "small":
    case "u":
    case "abbr":
    case "kbd":
    case "var":
    case "samp":
    default:
      return renderChildren(kids, inlineCtx);
  }
}

function renderList(node: DomNode, ctx: RenderContext, ordered: boolean): string {
  const items = children(node).filter((child) => child.name === "li");
  const lines: string[] = [];
  items.forEach((item, index) => {
    const marker = ordered ? `${index + 1}. ` : "- ";
    const body = renderChildren(children(item), ctx)
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    if (!body) return;
    const [first = "", ...rest] = body.split("\n");
    lines.push(`${marker}${first}`);
    for (const line of rest) lines.push(line.trim() ? `${" ".repeat(marker.length)}${line}` : "");
  });
  return lines.length > 0 ? `\n\n${lines.join("\n")}\n\n` : "";
}

function collectRows(node: DomNode): DomNode[] {
  const rows: DomNode[] = [];
  const walk = (current: DomNode, depth: number): void => {
    if (depth > 4) return;
    for (const child of children(current)) {
      if (child.name === "tr") rows.push(child);
      else if (["thead", "tbody", "tfoot"].includes(child.name ?? "")) walk(child, depth + 1);
    }
  };
  walk(node, 0);
  return rows;
}

function cellText(node: DomNode, ctx: RenderContext): string {
  return renderChildren(children(node), ctx)
    .replace(/\s+/g, " ")
    .replace(/\|/g, "\\|")
    .trim();
}

function renderTable(node: DomNode, ctx: RenderContext): string {
  const rows = collectRows(node);
  if (rows.length === 0) return "";
  const matrix = rows.map((row) =>
    children(row)
      .filter((cell) => cell.name === "td" || cell.name === "th")
      .map((cell) => cellText(cell, ctx))
  );
  const width = Math.max(...matrix.map((row) => row.length));
  if (width === 0) return "";

  const normalized = matrix.map((row) =>
    Array.from({ length: width }, (_value, index) => row[index] ?? "")
  );
  const header = normalized[0] ?? [];
  const body = normalized.slice(1);
  const lines = [
    `| ${header.join(" | ")} |`,
    `| ${header.map(() => "---").join(" | ")} |`,
    ...body.map((row) => `| ${row.join(" | ")} |`),
  ];
  return `\n\n${lines.join("\n")}\n\n`;
}

export interface RenderedHtml {
  title?: string;
  markdown: string;
}

/** 把 HTML 转成模型可读的 Markdown，同时提取页面标题。 */
export function renderHtml(html: string, baseUrl: string): RenderedHtml {
  const $ = cheerio.load(html);
  const title = $("head title").first().text().replace(/\s+/g, " ").trim() || undefined;

  // 活动/不可见内容先移除，避免它们进入上下文。
  $("script, style, noscript, template, iframe, object, embed, svg, canvas, form, input, select, textarea, button, link, meta, nav, footer, aside").remove();
  $("[hidden], [aria-hidden='true']").remove();
  const hidden: DomNode[] = [];
  $("*").each((_index, element) => {
    const candidate = element as unknown as DomNode;
    const style = (attr(candidate, "style") ?? "").toLowerCase();
    if (/display\s*:\s*none|visibility\s*:\s*hidden/.test(style)) hidden.push(candidate);
  });
  for (const element of hidden) $(element as never).remove();

  const candidates = $("main, article, [role='main']").toArray() as unknown as DomNode[];
  candidates.sort((left, right) => rawText(right).length - rawText(left).length);
  const body = $("body").get(0) as unknown as DomNode | undefined;
  let root: DomNode | undefined = candidates[0];
  if (!root || rawText(root).trim().length < 200) root = body;
  if (!root) return { ...(title ? { title } : {}), markdown: "" };

  const markdown = tidyMarkdown(
    renderChildren(children(root), {
      baseUrl,
      inPre: false,
    })
  );
  return { ...(title ? { title } : {}), markdown };
}

/** 合并多余空行、去掉行尾空白。 */
export function tidyMarkdown(input: string): string {
  const output: string[] = [];
  let blank = 0;
  for (const rawLine of input.split("\n")) {
    const line = rawLine.replace(/[ \t]+$/g, "");
    if (!line.trim()) {
      blank++;
      if (blank > 1) continue;
      output.push("");
      continue;
    }
    blank = 0;
    output.push(line);
  }
  return output.join("\n").trim();
}

/** Content-Type 不足以判断时，用正文前部嗅探 HTML。 */
export function looksLikeHtml(contentType: string, text: string): boolean {
  if (/html|xhtml/i.test(contentType)) return true;
  if (contentType && !/text\/plain|application\/(json|xml)/i.test(contentType)) return false;
  return /^\s*(<!doctype\s+html|<html[\s>])/i.test(text.slice(0, 2048));
}
