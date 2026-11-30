import type { PresetRow } from "../core/preset/types.js";
import {
  codePointWidth,
  padEndWidth,
  stringWidth,
  stripAnsi,
  truncateWidth,
  wrapText,
} from "./text.js";

export type EntryKind = "user" | "assistant" | "tool" | "system" | "error";

export interface ToolEntry {
  id: number;
  kind: "tool";
  name: string;
  args: Record<string, unknown>;
  status: "running" | "ok" | "error";
  durationMs?: number;
  output?: string;
}

export interface TextEntry {
  id: number;
  kind: "user" | "assistant" | "system" | "error";
  text: string;
}

export type Entry = ToolEntry | TextEntry;

export interface ToolInfo {
  name: string;
  description: string;
  dangerous?: boolean;
}

export type Overlay =
  | { kind: "presets" }
  | { kind: "tools" }
  | { kind: "help" }
  | { kind: "confirm"; question: string };

export interface TuiView {
  entries: Entry[];
  input: string;
  cursor: number;
  busy: boolean;
  activity: string;
  spinner: string;
  scroll: number;
  overlay: Overlay | null;
  overlayScroll: number;
  presetRows: PresetRow[];
  selectedPresetIndex: number;
  currentPreset: { id: string; name?: string; revision?: number } | null;
  modelLabel: string;
  cwd: string;
  notice?: string;
  width: number;
  height: number;
  color: boolean;
  sessionMessages: number;
  toolCount: number;
  tools: ToolInfo[];
}

const STYLE = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  inverse: "\x1b[7m",
  dim: "\x1b[38;5;244m",
  border: "\x1b[38;5;240m",
  accent: "\x1b[38;5;45m",
  user: "\x1b[38;5;51m",
  assistant: "\x1b[38;5;114m",
  tool: "\x1b[38;5;221m",
  ok: "\x1b[38;5;114m",
  warn: "\x1b[38;5;214m",
  error: "\x1b[38;5;203m",
} as const;

type StyleName = keyof Omit<typeof STYLE, "reset">;

function paint(color: boolean, style: StyleName, text: string): string {
  if (!color || text === "") return text;
  return `${STYLE[style]}${text}${STYLE.reset}`;
}

function paintRaw(color: boolean, prefix: string, text: string): string {
  if (!color || text === "") return text;
  return `${prefix}${text}${STYLE.reset}`;
}

function topBorder(width: number, color: boolean): string {
  const title = " MiniHarness ";
  const remaining = Math.max(0, width - 3 - stringWidth(title));
  return (
    paint(color, "border", "╭─") +
    paintRaw(color, `${STYLE.bold}${STYLE.accent}`, title) +
    paint(color, "border", `${"─".repeat(remaining)}╮`)
  );
}

function rule(width: number, color: boolean, left = "├", right = "┤"): string {
  return paint(color, "border", `${left}${"─".repeat(Math.max(0, width - 2))}${right}`);
}

function framed(content: string, width: number, color: boolean): string {
  const inner = width - 4;
  // 兜底：任何一行都不允许超出边框。超宽时去掉该行的颜色再截断，
  // 避免不同 renderer 忘记处理长标题/长工具名。
  const fitted = stringWidth(content) > inner ? truncateWidth(stripAnsi(content), inner) : content;
  const body = padEndWidth(fitted, inner);
  return `${paint(color, "border", "│ ")}${body}${paint(color, "border", " │")}`;
}

function entryLines(entry: Entry, width: number, color: boolean): string[] {
  if (entry.kind === "tool") {
    const running = entry.status === "running";
    const marker = running ? "◌" : entry.status === "ok" ? "✓" : "✖";
    const style: StyleName = running ? "tool" : entry.status === "ok" ? "ok" : "error";
    const duration = entry.durationMs === undefined ? "" : ` · ${(entry.durationMs / 1000).toFixed(entry.durationMs >= 1000 ? 1 : 2)}s`;
    const head = `${marker} ${entry.name}${duration}${running ? " · 执行中" : ""}`;
    const lines: string[] = [paint(color, style, head)];

    let args = "";
    try {
      args = JSON.stringify(entry.args ?? {});
    } catch {
      args = "{}";
    }
    if (args && args !== "{}") {
      lines.push(paint(color, "dim", `  ${truncateWidth(args, Math.max(4, width - 2))}`));
    }

    if (entry.output) {
      const output = stripAnsi(entry.output);
      const outputLines: string[] = [];
      for (const rawLine of output.split("\n")) {
        for (const wrapped of wrapText(rawLine, Math.max(8, width - 4))) {
          outputLines.push(wrapped);
          if (outputLines.length >= 4) break;
        }
        if (outputLines.length >= 4) break;
      }
      outputLines.forEach((line, index) => {
        const prefix = index === 0 ? "  │ " : "    ";
        lines.push(paint(color, "dim", `${prefix}${line}`));
      });
      if (outputLines.length >= 4 && output.length > outputLines.join("").length) {
        lines.push(paint(color, "dim", "    …"));
      }
    }
    return lines;
  }

  const marker =
    entry.kind === "user"
      ? "❯"
      : entry.kind === "assistant"
        ? "◆"
        : entry.kind === "error"
          ? "✖"
          : "·";
  const style: StyleName =
    entry.kind === "user"
      ? "user"
      : entry.kind === "assistant"
        ? "assistant"
        : entry.kind === "error"
          ? "error"
          : "dim";
  const text = stripAnsi(entry.text);
  const wrapped = wrapText(text, Math.max(4, width - 2));
  return wrapped.map(
    (line, index) => paint(color, style, `${index === 0 ? marker : " "} ${line}`)
  );
}

function welcomeLines(view: TuiView, width: number): string[] {
  const color = view.color;
  const preset = view.currentPreset
    ? `${view.currentPreset.name ?? view.currentPreset.id}（${view.currentPreset.id}）` +
      (view.currentPreset.revision ? ` · rev ${view.currentPreset.revision}` : "")
    : "未绑定（运行 /presets 选择）";
  const lines = [
    paintRaw(color, `${STYLE.bold}${STYLE.accent}`, "MiniHarness · 可插拔的 Agent Harness"),
    paint(color, "dim", `预设：${preset}`),
    paint(color, "dim", `模型：${view.modelLabel} · 工具 ${view.toolCount} 个`),
    paint(color, "dim", `目录：${truncateWidth(view.cwd, Math.max(8, width - 4))}`),
    "",
    paint(color, "bold", "试试："),
    ...wrapText(
      "· 搜索一下 DeepSeek Harness 的最新消息，并给出来源链接\n" +
        "· /presets 切换能力组合（决定挂载哪些插件）\n" +
        "· @src/main.ts 解释这个文件\n" +
        "· /help 查看全部命令",
      Math.max(8, width - 2)
    ).map((line) => paint(color, "dim", `  ${line}`)),
  ];
  return lines;
}

function renderTranscript(view: TuiView, width: number, height: number): string[] {
  const color = view.color;
  let all: string[] = [];
  if (view.entries.length === 0) {
    all = welcomeLines(view, width);
  } else {
    for (const entry of view.entries) {
      if (all.length > 0) all.push("");
      all.push(...entryLines(entry, width, color));
    }
  }

  const maxScroll = Math.max(0, all.length - height);
  const scroll = Math.min(Math.max(0, view.scroll), maxScroll);
  const start = Math.max(0, all.length - height - scroll);
  const visible = all.slice(start, start + height);
  while (visible.length < height) visible.push("");
  return visible;
}

function badges(row: PresetRow): string {
  const parts: string[] = [];
  if (row.isDefault) parts.push("默认");
  if (row.revision !== undefined) parts.push(`rev ${row.revision}`);
  if (row.broken) parts.push("BROKEN");
  return parts.length > 0 ? `  [${parts.join(" · ")}]` : "";
}

function renderPresets(view: TuiView, width: number, height: number): string[] {
  const color = view.color;
  const lines: string[] = [
    paint(color, "accent", "选择 preset · 切换会整体替换当前 Agent 的工具与 prompt"),
  ];

  if (view.presetRows.length === 0) {
    lines.push(paint(color, "dim", "（没有可用 preset）"));
    return lines;
  }

  const blocks: string[][] = [];
  for (const [index, row] of view.presetRows.entries()) {
    const selected = index === view.selectedPresetIndex;
    const marker = selected ? "▶" : row.broken ? "✖" : " ";
    const title = `${marker} ${row.name ?? row.id} (${row.id})${badges(row)}`;
    const block: string[] = [
      paint(color, selected ? "accent" : row.broken ? "error" : "assistant", title),
    ];
    if (row.description) {
      for (const line of wrapText(row.description, Math.max(8, width - 5))) {
        block.push(paint(color, "dim", `    ${line}`));
      }
    }
    if (row.broken) {
      for (const line of wrapText(row.broken, Math.max(8, width - 5))) {
        block.push(paint(color, "error", `    ${line}`));
      }
    } else if (selected && row.toolNames && row.toolNames.length > 0) {
      block.push(
        paint(color, "dim", `    工具：${truncateWidth(row.toolNames.join(", "), Math.max(8, width - 10))}`)
      );
    }
    blocks.push(block);
  }

  // 让选中项进入视口
  let startBlock = 0;
  const heightBetween = (from: number, to: number): number =>
    blocks.slice(from, to).reduce((sum, block) => sum + block.length, 0);
  while (
    startBlock < view.selectedPresetIndex &&
    heightBetween(startBlock, view.selectedPresetIndex + 1) > height - 1
  ) {
    startBlock++;
  }
  const available = height - lines.length;
  for (let index = startBlock; index < blocks.length; index++) {
    if (lines.length >= height) break;
    if (index > startBlock) lines.push("");
    for (const line of blocks[index] ?? []) {
      if (lines.length >= height) break;
      lines.push(line);
    }
  }
  return lines.slice(0, height);
}

function renderTools(view: TuiView, width: number, height: number): string[] {
  const color = view.color;
  const all: string[] = [
    paint(
      color,
      "accent",
      `当前工具（${view.tools.length}）· preset ${view.currentPreset?.name ?? view.currentPreset?.id ?? "未绑定"}`
    ),
  ];
  for (const tool of view.tools) {
    all.push("");
    all.push(
      paint(color, "tool", `${tool.dangerous ? "⚠" : "⚙"} ${tool.name}${tool.dangerous ? "（危险，需确认）" : ""}`)
    );
    for (const line of wrapText(tool.description, Math.max(8, width - 4))) {
      all.push(paint(color, "dim", `  ${line}`));
    }
  }
  const maxScroll = Math.max(0, all.length - height);
  const start = Math.min(Math.max(0, view.overlayScroll), maxScroll);
  const visible = all.slice(start, start + height);
  while (visible.length < height) visible.push("");
  return visible;
}

function renderHelp(width: number, height: number, color: boolean, scroll: number): string[] {
  const text = `命令
  /presets          打开预设选择器（仅会话未开始时）
  /preset <id>      直接切换 preset
  /tools            查看当前 preset 注册的工具
  /reload           重新读取 presets.json / presets.local.json
  /history          查看会话消息统计
  /reset            清空对话（保留 preset，并解锁切换）
  /clear            只清屏，不清对话
  exit / Ctrl+C     退出

快捷键
  Enter 发送 · ↑/↓ 历史 · PgUp/PgDn 滚动 · Ctrl+P 预设 · Ctrl+T 工具
  Ctrl+U 清空输入 · Ctrl+W 删除单词 · Esc 关闭面板

关于 preset
  preset 只是在声明「挂载哪些插件」；每个插件拥有自己的工具和 prompt section。
  切换 preset 会整体替换工具集与提示词。会话开始后 preset 锁定，/reset 后可重新选择。`;
  const all = [paint(color, "accent", "帮助"), ""];
  for (const line of wrapText(text, Math.max(8, width - 2))) all.push(line);
  const maxScroll = Math.max(0, all.length - height);
  const start = Math.min(Math.max(0, scroll), maxScroll);
  const visible = all.slice(start, start + height);
  while (visible.length < height) visible.push("");
  return visible;
}

function renderConfirm(question: string, width: number, height: number, color: boolean): string[] {
  const lines: string[] = [paint(color, "warn", "需要人工确认")];
  for (const line of wrapText(stripAnsi(question), Math.max(8, width - 2))) {
    lines.push(paint(color, "warn", `  ${line}`));
  }
  lines.push("");
  lines.push(
    `${paint(color, "ok", "[y] 允许执行")}    ${paint(color, "error", "[n] / Esc 取消")}`
  );
  while (lines.length < height) lines.push("");
  return lines.slice(0, height);
}

function renderInput(view: TuiView, inner: number): string {
  const color = view.color;
  const active = view.overlay === null;
  const prompt = paint(color, active ? "accent" : "dim", "❯ ");
  const avail = Math.max(1, inner - 2);
  const chars = [...view.input];
  const cursor = Math.min(Math.max(0, view.cursor), chars.length);

  const cursorCell = (char: string): string =>
    color ? paintRaw(color, STYLE.inverse, char) : "▏";

  if (chars.length === 0) {
    if (!active) return `${prompt}${paint(color, "dim", "（面板打开中，Esc 关闭）")}`;
    return `${prompt}${cursorCell(" ")}${paint(color, "dim", "输入消息，/help 查看命令")}`;
  }

  if (!active) {
    const text = truncateWidth(chars.join(""), avail);
    return `${prompt}${paint(color, "dim", text)}`;
  }

  // 以光标为中心做水平窗口，保证光标始终可见。
  let start = 0;
  const widthOf = (from: number, to: number): number =>
    chars.slice(from, to).reduce((sum, char) => sum + codePointWidth(char.codePointAt(0) ?? 0), 0);
  while (start < cursor && widthOf(start, cursor) > Math.max(1, avail - (start > 0 ? 1 : 0) - 1)) {
    start++;
  }

  let used = 0;
  let text = "";
  if (start > 0) {
    text += "…";
    used += 1;
  }
  for (let index = start; index < chars.length; index++) {
    const char = chars[index] ?? "";
    const charWidth = codePointWidth(char.codePointAt(0) ?? 0);
    if (used + charWidth > avail) break;
    text += index === cursor ? cursorCell(char) : char;
    used += charWidth;
  }
  if (cursor === chars.length && used < avail) {
    text += cursorCell(" ");
  }
  return `${prompt}${text}`;
}

/** 纯函数渲染：返回恰好 height 行，每行显示宽度不超过 width。 */
export function render(view: TuiView): string[] {
  const width = Math.max(40, view.width);
  const height = Math.max(12, view.height);
  const color = view.color;
  const inner = width - 4;
  const bodyHeight = height - 7;

  const lines: string[] = [];
  lines.push(topBorder(width, color));

  const presetLabel = view.currentPreset
    ? `${view.currentPreset.name ?? view.currentPreset.id} (${view.currentPreset.id})${
        view.currentPreset.revision ? ` · rev ${view.currentPreset.revision}` : ""
      }`
    : "未绑定 preset";
  const headerLeft = `MiniHarness  ${presetLabel}`;
  const headerRight = `${view.modelLabel} · ${view.toolCount} tools`;
  const rightText = truncateWidth(headerRight, Math.max(0, Math.floor(inner / 2)));
  const leftText = truncateWidth(
    headerLeft,
    Math.max(0, inner - stringWidth(rightText) - 1)
  );
  const gap = Math.max(1, inner - stringWidth(leftText) - stringWidth(rightText));
  lines.push(
    framed(
      `${paintRaw(color, `${STYLE.bold}${STYLE.accent}`, leftText)}${" ".repeat(gap)}${paint(
        color,
        "dim",
        rightText
      )}`,
      width,
      color
    )
  );

  lines.push(rule(width, color));

  let body: string[];
  if (view.overlay?.kind === "presets") {
    body = renderPresets(view, inner, bodyHeight);
  } else if (view.overlay?.kind === "tools") {
    body = renderTools(view, inner, bodyHeight);
  } else if (view.overlay?.kind === "help") {
    body = renderHelp(inner, bodyHeight, color, view.overlayScroll);
  } else if (view.overlay?.kind === "confirm") {
    body = renderConfirm(view.overlay.question, inner, bodyHeight, color);
  } else {
    body = renderTranscript(view, inner, bodyHeight);
  }
  while (body.length < bodyHeight) body.push("");
  for (const line of body.slice(0, bodyHeight)) lines.push(framed(line, width, color));

  lines.push(rule(width, color));
  lines.push(framed(renderInput(view, inner), width, color));

  const hint =
    view.overlay?.kind === "presets"
      ? "↑/↓ 选择 · Enter 应用 · Esc 取消 · 会话开始后需 /reset"
      : view.overlay?.kind === "tools" || view.overlay?.kind === "help"
        ? "PgUp/PgDn 滚动 · Esc / Enter 关闭"
        : view.overlay?.kind === "confirm"
          ? "y 允许 · n / Esc 拒绝"
          : view.busy
            ? "任务执行中 · PgUp/PgDn 滚动 · Ctrl+C 中断提示"
            : "Enter 发送 · /help 命令 · Ctrl+P 预设 · Ctrl+T 工具 · Ctrl+C 退出";
  const status = truncateWidth(
    view.busy ? `${view.spinner} ${view.activity}` : `${view.sessionMessages} 条消息 · 就绪`,
    Math.max(4, Math.floor(inner / 2))
  );
  const footerText = view.notice ? view.notice : hint;
  const footerLeft = paint(
    color,
    view.notice ? "warn" : "dim",
    truncateWidth(footerText, Math.max(4, inner - stringWidth(status) - 1))
  );
  lines.push(
    framed(
      footerLeft +
        " ".repeat(
          Math.max(0, inner - stringWidth(footerLeft) - stringWidth(status))
        ) +
        paint(color, view.busy ? "tool" : "dim", status),
      width,
      color
    )
  );

  lines.push(rule(width, color, "╰", "╯"));
  return lines.slice(0, height);
}
