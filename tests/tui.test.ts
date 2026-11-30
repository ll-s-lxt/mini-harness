import test from "node:test";
import assert from "node:assert/strict";
import { render, type TuiView } from "../src/tui/render.js";
import { stringWidth, stripAnsi, truncateWidth, wrapText } from "../src/tui/text.js";

function baseView(overrides: Partial<TuiView> = {}): TuiView {
  return {
    entries: [
      { id: 1, kind: "user", text: "搜索一下 DeepSeek Harness 是什么" },
      {
        id: 2,
        kind: "tool",
        name: "web_search",
        args: { queries: ["DeepSeek Harness"] },
        status: "ok",
        durationMs: 820,
        output: "来源：\n- [DeepSeek Harness](https://www.deepseek.com/harness/) — preview",
      },
      {
        id: 3,
        kind: "assistant",
        text: "DeepSeek Harness 是 DeepSeek 开源的 Agent 框架，核心理念是万物皆插件。",
      },
      { id: 4, kind: "system", text: "轮次 2 · 工具调用 1 次 · 1.2s" },
    ],
    input: "下一句",
    cursor: 2,
    busy: false,
    activity: "",
    spinner: "⠋",
    scroll: 0,
    overlay: null,
    overlayScroll: 0,
    presetRows: [
      {
        id: "standard",
        name: "标准助手",
        description: "命令执行 + 文件读写 + 网页搜索",
        order: 10,
        isDefault: true,
        revision: 1,
        toolNames: ["execute_command", "web_search"],
      },
      {
        id: "broken",
        name: "坏掉的预设",
        description: "演示 broken",
        order: 20,
        isDefault: false,
        broken: "未知插件 nope，可用插件：shell, files",
      },
    ],
    selectedPresetIndex: 0,
    currentPreset: { id: "standard", name: "标准助手", revision: 1 },
    modelLabel: "deepseek-chat",
    cwd: "/root/mini-harness",
    width: 80,
    height: 24,
    color: false,
    sessionMessages: 4,
    toolCount: 2,
    tools: [
      { name: "web_search", description: "联网搜索" },
      { name: "execute_command", description: "执行命令", dangerous: true },
    ],
    ...overrides,
  };
}

test("文本宽度与换行：CJK 按 2 列、行宽不超限", () => {
  assert.equal(stringWidth("abc"), 3);
  assert.equal(stringWidth("中文"), 4);
  assert.equal(stringWidth("a中b"), 4);
  assert.equal(stringWidth("🙂"), 2);

  const text = "这是一段很长的中文，mixed with English words, 用来验证换行不会超过指定宽度。";
  for (const width of [8, 12, 20, 33]) {
    const lines = wrapText(text, width);
    for (const line of lines) {
      assert.ok(stringWidth(line) <= width, `line too wide (${stringWidth(line)} > ${width}): ${line}`);
    }
  }
  assert.equal(truncateWidth("abcdef", 4), "abc…");
});

test("render：恰好 height 行，任意宽度都不溢出，包含角色与工具信息", () => {
  for (const width of [40, 60, 80, 120]) {
    for (const height of [12, 18, 24, 40]) {
      const lines = render(baseView({ width, height }));
      assert.equal(lines.length, height, `${width}x${height} 行数`);
      for (const line of lines) {
        assert.ok(
          stringWidth(line) <= width,
          `${width}x${height} 行超宽 ${stringWidth(line)}: ${stripAnsi(line)}`
        );
      }
    }
  }
  const text = render(baseView({ color: false })).map(stripAnsi).join("\n");
  assert.match(text, /MiniHarness/);
  assert.match(text, /标准助手/);
  assert.match(text, /web_search/);
  assert.match(text, /DeepSeek Harness 是 DeepSeek 开源的 Agent 框架/);
  assert.match(text, /轮次 2/);
});

test("render：空 transcript 与超长标题在窄终端也不溢出", () => {
  for (const width of [40, 45, 52]) {
    const lines = render(
      baseView({
        entries: [],
        width,
        height: 12,
        currentPreset: { id: "very-long-preset-id-that-keeps-going", name: "超长的预设名称".repeat(3) },
        modelLabel: "deepseek-chat @ https://api.deepseek.com/v1/very/long/path",
      })
    );
    assert.equal(lines.length, 12);
    for (const line of lines) {
      assert.ok(stringWidth(line) <= width, `超宽 ${stringWidth(line)} > ${width}: ${stripAnsi(line)}`);
    }
  }
});

test("render：preset picker 展示默认项、选中项和 broken 原因", () => {
  const lines = render(
    baseView({ overlay: { kind: "presets" }, selectedPresetIndex: 1, height: 26 })
  )
    .map(stripAnsi)
    .join("\n");
  assert.match(lines, /选择 preset/);
  assert.match(lines, /标准助手 \(standard\)/);
  assert.match(lines, /\[默认 · rev 1\]/);
  assert.match(lines, /▶ 坏掉的预设/);
  assert.match(lines, /未知插件 nope/);
  assert.match(lines, /Enter 应用/);
});

test("render：工具面板、帮助与确认弹层", () => {
  const tools = render(baseView({ overlay: { kind: "tools" } })).map(stripAnsi).join("\n");
  assert.match(tools, /当前工具（2）/);
  assert.match(tools, /⚠ execute_command/);
  assert.match(tools, /PgUp\/PgDn 滚动/);

  const help = render(baseView({ overlay: { kind: "help" }, height: 34 })).map(stripAnsi).join("\n");
  assert.match(help, /\/preset <id>/);
  assert.match(help, /会话开始后 preset 锁定/);

  const confirm = render(
    baseView({
      overlay: { kind: "confirm", question: "检测到危险操作\n命令：rm -rf /" },
    })
  )
    .map(stripAnsi)
    .join("\n");
  assert.match(confirm, /需要人工确认/);
  assert.match(confirm, /rm -rf \//);
  assert.match(confirm, /\[y\] 允许执行/);
});

test("render：滚动窗口与空输入光标", () => {
  const entries = Array.from({ length: 40 }, (_value, index) => ({
    id: index + 1,
    kind: "system" as const,
    text: `第 ${index + 1} 条消息`,
  }));
  const bottom = render(baseView({ entries, scroll: 0, height: 16 })).map(stripAnsi).join("\n");
  assert.match(bottom, /第 40 条消息/);

  const top = render(baseView({ entries, scroll: 9999, height: 16 })).map(stripAnsi).join("\n");
  assert.match(top, /第 1 条消息/);
  assert.doesNotMatch(top, /第 40 条消息/);

  const input = render(baseView({ input: "", cursor: 0, height: 12, color: false }))
    .map(stripAnsi)
    .join("\n");
  assert.match(input, /▏/);

  const colored = render(baseView({ input: "abc", cursor: 1, color: true }))
    .join("\n");
  assert.match(colored, /\x1b\[7m/);
});

test("render：busy 时 footer 显示 spinner 与活动", () => {
  const text = render(
    baseView({ busy: true, spinner: "⠹", activity: "执行 web_search…" })
  )
    .map(stripAnsi)
    .join("\n");
  assert.match(text, /⠹ 执行 web_search…/);
});
