/** 与 TUI 相关的纯文本工具：ANSI 剥离、CJK 宽度、换行、截断、补齐。 */

const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;

export function stripAnsi(input: string): string {
  return input.replace(ANSI_RE, "");
}

function isCombining(codePoint: number): boolean {
  return (
    (codePoint >= 0x0300 && codePoint <= 0x036f) ||
    (codePoint >= 0x1ab0 && codePoint <= 0x1aff) ||
    (codePoint >= 0x1dc0 && codePoint <= 0x1dff) ||
    (codePoint >= 0x20d0 && codePoint <= 0x20ff) ||
    (codePoint >= 0xfe20 && codePoint <= 0xfe2f) ||
    codePoint === 0x200d ||
    (codePoint >= 0xfe00 && codePoint <= 0xfe0f)
  );
}

/** 近似的东亚宽度：全角/宽字符占 2 列，组合字符占 0 列。 */
export function codePointWidth(codePoint: number): number {
  if (codePoint === 0) return 0;
  if (codePoint < 32 || (codePoint >= 0x7f && codePoint < 0xa0)) return 0;
  if (isCombining(codePoint)) return 0;
  if (
    (codePoint >= 0x1100 && codePoint <= 0x115f) ||
    (codePoint >= 0x2e80 && codePoint <= 0x303e) ||
    (codePoint >= 0x3041 && codePoint <= 0x33ff) ||
    (codePoint >= 0x3400 && codePoint <= 0x4dbf) ||
    (codePoint >= 0x4e00 && codePoint <= 0x9fff) ||
    (codePoint >= 0xa000 && codePoint <= 0xa4cf) ||
    (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0xfe10 && codePoint <= 0xfe19) ||
    (codePoint >= 0xfe30 && codePoint <= 0xfe6f) ||
    (codePoint >= 0xff00 && codePoint <= 0xff60) ||
    (codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
    (codePoint >= 0x1f300 && codePoint <= 0x1faff) ||
    (codePoint >= 0x20000 && codePoint <= 0x3fffd)
  ) {
    return 2;
  }
  return 1;
}

export function stringWidth(input: string): number {
  let width = 0;
  for (const char of stripAnsi(input)) {
    if (char === "\t") width += 4;
    else width += codePointWidth(char.codePointAt(0) ?? 0);
  }
  return width;
}

/** 按显示宽度截断纯文本（不含 ANSI；调用方在截断后再上色）。 */
export function truncateWidth(input: string, width: number, ellipsis = "…"): string {
  if (width <= 0) return "";
  if (stringWidth(input) <= width) return input;
  const ellipsisWidth = stringWidth(ellipsis);
  const budget = Math.max(0, width - ellipsisWidth);
  let out = "";
  let used = 0;
  for (const char of input) {
    const charWidth = char === "\t" ? 4 : codePointWidth(char.codePointAt(0) ?? 0);
    if (used + charWidth > budget) break;
    out += char;
    used += charWidth;
  }
  return `${out}${ellipsis}`;
}

export function padEndWidth(input: string, width: number): string {
  const missing = width - stringWidth(input);
  return missing > 0 ? `${input}${" ".repeat(missing)}` : input;
}

/** 贪心换行：优先在空格处断行，CJK 逐字断行，超长英文单词硬切。 */
export function wrapText(input: string, width: number): string[] {
  if (width <= 0) return [""];
  const result: string[] = [];
  const paragraphs = stripAnsi(input).replace(/\r\n?/g, "\n").split("\n");

  for (const paragraph of paragraphs) {
    if (paragraph === "") {
      result.push("");
      continue;
    }
    const chars = [...paragraph.replace(/\t/g, "    ")];
    let line: string[] = [];
    let lineWidth = 0;
    let lastSpace = -1;
    let widthAtSpace = 0;

    const flush = (): void => {
      result.push(line.join("").trimEnd());
      line = [];
      lineWidth = 0;
      lastSpace = -1;
      widthAtSpace = 0;
    };

    for (const char of chars) {
      const charWidth = codePointWidth(char.codePointAt(0) ?? 0);
      if (charWidth === 0) {
        if (line.length > 0) line.push(char);
        continue;
      }
      if (lineWidth + charWidth > width) {
        if (char === " ") {
          flush();
          continue;
        }
        if (lastSpace >= 0 && widthAtSpace >= width * 0.4) {
          const rest = line.slice(lastSpace + 1);
          line = line.slice(0, lastSpace);
          result.push(line.join("").trimEnd());
          line = rest;
          lineWidth = stringWidth(rest.join(""));
          lastSpace = -1;
          widthAtSpace = 0;
        } else {
          flush();
        }
      }
      line.push(char);
      lineWidth += charWidth;
      if (char === " ") {
        lastSpace = line.length - 1;
        widthAtSpace = lineWidth;
      }
    }
    if (line.length > 0) result.push(line.join("").trimEnd());
  }
  return result.length > 0 ? result : [""];
}
