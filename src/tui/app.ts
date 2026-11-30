import readline from "node:readline";
import type { ReadStream, WriteStream } from "node:tty";
import type { Agent } from "../core/agent/index.js";
import type { Env } from "../utils/env.js";
import { resolveAttachments } from "../attachment/index.js";
import { loadPresets, PresetError, type PresetRegistry, type PresetRow } from "../core/preset/index.js";
import type { Entry, Overlay, ToolEntry, ToolInfo, TuiView } from "./render.js";
import { render } from "./render.js";
import { stringWidth } from "./text.js";

const ALT_SCREEN_ON = "\x1b[?1049h\x1b[?25l\x1b[?7l\x1b[2J\x1b[H";
const ALT_SCREEN_OFF = "\x1b[?7h\x1b[?25h\x1b[?1049l";
const SYNC_ON = "\x1b[?2026h";
const SYNC_OFF = "\x1b[?2026l";
const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

export interface TuiOptions {
  agent: Agent;
  presets: PresetRegistry;
  modelLabel: string;
  cwd: string;
  env: Env;
  stdin?: ReadStream;
  stdout?: WriteStream;
  color?: boolean;
}

interface CurrentPreset {
  id: string;
  name?: string;
  revision?: number;
}

/**
 * 无依赖全屏 TUI：
 * - 备用屏 + raw mode + 定时 spinner
 * - 输入区（历史、光标、CJK 宽度）
 * - preset picker / 工具面板 / 帮助 / 危险命令确认
 * - Agent 的 tool hook 实时渲染工具调用与结果
 */
export class TuiApp {
  private readonly agent: Agent;
  private readonly presets: PresetRegistry;
  private readonly stdin: ReadStream;
  private readonly stdout: WriteStream;
  private readonly env: Env;
  private readonly cwd: string;
  private readonly modelLabel: string;
  private readonly color: boolean;

  private entries: Entry[] = [];
  private entrySeq = 0;
  private inputChars: string[] = [];
  private cursor = 0;
  private history: string[] = [];
  private historyIndex = -1;
  private historyDraft = "";
  private busy = false;
  private activity = "";
  private spinnerIndex = 0;
  private scroll = 0;
  private overlay: Overlay | null = null;
  private overlayScroll = 0;
  private presetRows: PresetRow[] = [];
  private selectedPresetIndex = 0;
  private currentPreset: CurrentPreset | null = null;
  private notice?: string;
  private noticeTimer?: NodeJS.Timeout;
  private spinnerTimer?: NodeJS.Timeout;
  private confirmResolver?: (ok: boolean) => void;
  private toolStack: number[] = [];
  private stopped = false;
  private lastBusyInterrupt = 0;
  private doneResolve!: () => void;
  private readonly donePromise: Promise<void>;

  constructor(options: TuiOptions) {
    this.agent = options.agent;
    this.presets = options.presets;
    this.stdin = options.stdin ?? process.stdin;
    this.stdout = options.stdout ?? process.stdout;
    this.env = options.env;
    this.cwd = options.cwd;
    this.modelLabel = options.modelLabel;
    this.color =
      options.color ?? (!process.env.NO_COLOR && Boolean(this.stdout.isTTY));
    this.syncCurrentPreset();
    this.donePromise = new Promise<void>((resolve) => {
      this.doneResolve = resolve;
    });
  }

  /** 启动 TUI，直到用户退出。 */
  async start(): Promise<void> {
    if (!this.stdout.isTTY || typeof this.stdin.setRawMode !== "function") {
      throw new Error("TUI 需要交互式 TTY；可以设置 MH_UI=repl 使用传统 REPL");
    }
    // 只有确认 TUI 真能启动后才接管危险命令确认，避免启动失败回退 REPL 时挂起。
    this.agent.setConfirm((question) => this.askConfirm(question));
    this.stdin.setRawMode(true);
    this.stdin.resume();
    this.stdin.setEncoding("utf8");
    readline.emitKeypressEvents(this.stdin);
    this.stdin.on("keypress", this.onKeypress);
    process.on("SIGWINCH", this.onResize);
    process.on("SIGINT", this.onSignal);
    this.stdout.write(ALT_SCREEN_ON);
    await this.refreshPresets();
    this.spinnerTimer = setInterval(() => {
      if (!this.busy || this.stopped) return;
      this.spinnerIndex = (this.spinnerIndex + 1) % SPINNER.length;
      this.draw();
    }, 100);
    this.draw();
    return this.donePromise;
  }

  /** 退出并恢复终端；允许重复调用。 */
  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.confirmResolver?.(false);
    this.confirmResolver = undefined;
    if (this.spinnerTimer) clearInterval(this.spinnerTimer);
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
    this.stdin.off("keypress", this.onKeypress);
    process.off("SIGWINCH", this.onResize);
    process.off("SIGINT", this.onSignal);
    if (typeof this.stdin.setRawMode === "function") this.stdin.setRawMode(false);
    this.stdin.pause();
    this.stdout.write(ALT_SCREEN_OFF);
    this.stdout.write("再见。\n");
    this.doneResolve();
  }

  private onResize = (): void => {
    this.draw();
  };

  private onSignal = (): void => {
    this.stop();
  };

  private syncCurrentPreset(): void {
    this.currentPreset = this.agent.presetId
      ? {
          id: this.agent.presetId,
          ...(this.agent.presetName ? { name: this.agent.presetName } : {}),
          ...(this.agent.presetRevision !== undefined
            ? { revision: this.agent.presetRevision }
            : {}),
        }
      : null;
  }

  private get toolCount(): number {
    return this.agent.registry.size;
  }

  private get sessionMessages(): number {
    return this.agent.history().filter((message) => message.role !== "system").length;
  }

  private get tools(): ToolInfo[] {
    return this.agent.registry.list().map((tool) => ({
      name: tool.name,
      description: tool.description,
      ...(tool.dangerous ? { dangerous: true } : {}),
    }));
  }

  private view(): TuiView {
    return {
      entries: this.entries,
      input: this.inputChars.join(""),
      cursor: this.cursor,
      busy: this.busy,
      activity: this.activity,
      spinner: SPINNER[this.spinnerIndex] ?? SPINNER[0]!,
      scroll: this.scroll,
      overlay: this.overlay,
      overlayScroll: this.overlayScroll,
      presetRows: this.presetRows,
      selectedPresetIndex: this.selectedPresetIndex,
      currentPreset: this.currentPreset,
      modelLabel: this.modelLabel,
      cwd: this.cwd,
      ...(this.notice ? { notice: this.notice } : {}),
      width: this.stdout.columns || 80,
      height: this.stdout.rows || 24,
      color: this.color,
      sessionMessages: this.sessionMessages,
      toolCount: this.toolCount,
      tools: this.tools,
    };
  }

  private draw(): void {
    if (this.stopped) return;
    const lines = render(this.view());
    const frame =
      SYNC_ON +
      "\x1b[H" +
      lines
        .map((line, index) => `${line}\x1b[K${index < lines.length - 1 ? "\r\n" : ""}`)
        .join("") +
      SYNC_OFF;
    this.stdout.write(frame);
  }

  private setNotice(message: string, ms = 4000): void {
    this.notice = message;
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => {
      this.notice = undefined;
      this.draw();
    }, ms);
    this.noticeTimer.unref?.();
  }

  private addText(kind: "user" | "assistant" | "system" | "error", text: string): void {
    if (!text) return;
    this.entries.push({ id: ++this.entrySeq, kind, text });
    this.draw();
  }

  private addTool(name: string, args: Record<string, unknown>): number {
    const id = ++this.entrySeq;
    const entry: ToolEntry = {
      id,
      kind: "tool",
      name,
      args,
      status: "running",
    };
    this.entries.push(entry);
    this.toolStack.push(id);
    this.activity = `执行 ${name}…`;
    this.draw();
    return id;
  }

  private finishTool(output: string, durationMs: number): void {
    const id = this.toolStack.pop();
    const entry =
      (id === undefined
        ? undefined
        : this.entries.find((item) => item.id === id)) ??
      [...this.entries].reverse().find((item) => item.kind === "tool" && item.status === "running");
    if (entry && entry.kind === "tool") {
      const failed = output.startsWith("【错误】") || output.startsWith("【已拦截】");
      entry.status = failed ? "error" : "ok";
      entry.output = output;
      entry.durationMs = durationMs;
    }
    this.activity = "思考中…";
    this.draw();
  }

  private askConfirm(question: string): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      this.confirmResolver = (ok) => {
        this.confirmResolver = undefined;
        this.overlay = null;
        this.draw();
        resolve(ok);
      };
      this.overlay = { kind: "confirm", question };
      this.overlayScroll = 0;
      this.draw();
    });
  }

  private onKeypress = (str: string, key: readline.Key): void => {
    if (this.stopped) return;
    const name = key.name ?? "";
    const ctrl = key.ctrl === true;

    if (ctrl && name === "c") {
      if (this.overlay?.kind === "confirm") {
        this.confirmResolver?.(false);
        return;
      }
      if (this.busy) {
        const now = Date.now();
        if (now - this.lastBusyInterrupt < 1500) {
          this.stop();
          return;
        }
        this.lastBusyInterrupt = now;
        this.setNotice("任务仍在执行：再按一次 Ctrl+C 强制退出");
        this.draw();
        return;
      }
      if (this.inputChars.length > 0) {
        this.inputChars = [];
        this.cursor = 0;
        this.draw();
        return;
      }
      this.stop();
      return;
    }
    if (ctrl && name === "d") {
      this.stop();
      return;
    }

    if (name === "escape") {
      if (this.overlay?.kind === "confirm") {
        this.confirmResolver?.(false);
        return;
      }
      if (this.overlay) {
        this.overlay = null;
        this.notice = undefined;
        this.draw();
        return;
      }
      this.notice = undefined;
      this.draw();
      return;
    }

    if (this.overlay?.kind === "confirm") {
      if (str === "y" || str === "Y") {
        this.confirmResolver?.(true);
        return;
      }
      if (str === "n" || str === "N" || name === "return" || name === "enter") {
        this.confirmResolver?.(false);
        return;
      }
      return;
    }

    if (this.overlay?.kind === "presets") {
      this.handlePresetPickerKeys(str, key);
      return;
    }

    if (this.overlay?.kind === "tools" || this.overlay?.kind === "help") {
      this.handlePanelKeys(key);
      return;
    }

    if (name === "return" || name === "enter") {
      void this.submit();
      return;
    }
    if (name === "backspace") {
      if (this.cursor > 0) {
        this.inputChars.splice(this.cursor - 1, 1);
        this.cursor--;
        this.draw();
      }
      return;
    }
    if (name === "delete") {
      if (this.cursor < this.inputChars.length) {
        this.inputChars.splice(this.cursor, 1);
        this.draw();
      }
      return;
    }
    if (name === "left") {
      this.cursor = Math.max(0, this.cursor - 1);
      this.draw();
      return;
    }
    if (name === "right") {
      this.cursor = Math.min(this.inputChars.length, this.cursor + 1);
      this.draw();
      return;
    }
    if (name === "home") {
      this.cursor = 0;
      this.draw();
      return;
    }
    if (name === "end") {
      this.cursor = this.inputChars.length;
      this.draw();
      return;
    }
    if (name === "up") {
      this.historyPrev();
      return;
    }
    if (name === "down") {
      this.historyNext();
      return;
    }
    if (name === "pageup") {
      this.scroll += Math.max(1, (this.stdout.rows || 24) - 10);
      this.draw();
      return;
    }
    if (name === "pagedown") {
      this.scroll = Math.max(0, this.scroll - Math.max(1, (this.stdout.rows || 24) - 10));
      this.draw();
      return;
    }
    if (name === "tab") return;

    if (ctrl) {
      if (name === "u") {
        this.inputChars.splice(0, this.cursor);
        this.cursor = 0;
        this.draw();
        return;
      }
      if (name === "w") {
        this.deleteWordBeforeCursor();
        return;
      }
      if (name === "p") {
        void this.openPresetPicker();
        return;
      }
      if (name === "t") {
        this.openTools();
        return;
      }
      if (name === "l") {
        this.notice = undefined;
        this.draw();
        return;
      }
      if (name === "a") {
        this.cursor = 0;
        this.draw();
        return;
      }
      if (name === "e") {
        this.cursor = this.inputChars.length;
        this.draw();
        return;
      }
      return;
    }

    if (str && !str.startsWith("\x1b")) {
      const clean = str
        .replace(/\r?\n/g, " ")
        .split("")
        .filter((char) => char >= " " && char !== "\x7f")
        .join("");
      if (clean) {
        const chars = [...clean];
        this.inputChars.splice(this.cursor, 0, ...chars);
        this.cursor += chars.length;
        this.notice = undefined;
        this.draw();
      }
    }
  };

  private deleteWordBeforeCursor(): void {
    let end = this.cursor;
    while (end > 0 && this.inputChars[end - 1] === " ") end--;
    while (end > 0 && this.inputChars[end - 1] !== " ") end--;
    this.inputChars.splice(end, this.cursor - end);
    this.cursor = end;
    this.draw();
  }

  private historyPrev(): void {
    if (this.history.length === 0) return;
    if (this.historyIndex === -1) {
      this.historyDraft = this.inputChars.join("");
      this.historyIndex = this.history.length - 1;
    } else if (this.historyIndex > 0) {
      this.historyIndex--;
    }
    this.setInput(this.history[this.historyIndex] ?? "");
  }

  private historyNext(): void {
    if (this.historyIndex === -1) return;
    if (this.historyIndex < this.history.length - 1) {
      this.historyIndex++;
      this.setInput(this.history[this.historyIndex] ?? "");
      return;
    }
    this.historyIndex = -1;
    this.setInput(this.historyDraft);
  }

  private setInput(text: string): void {
    this.inputChars = [...text];
    this.cursor = this.inputChars.length;
    this.draw();
  }

  private handlePresetPickerKeys(str: string, key: readline.Key): void {
    const name = key.name ?? "";
    const last = this.presetRows.length - 1;
    if (name === "up" || str === "k") {
      this.selectedPresetIndex = Math.max(0, this.selectedPresetIndex - 1);
    } else if (name === "down" || str === "j") {
      this.selectedPresetIndex = Math.min(last, this.selectedPresetIndex + 1);
    } else if (name === "home") {
      this.selectedPresetIndex = 0;
    } else if (name === "end") {
      this.selectedPresetIndex = Math.max(0, last);
    } else if (name === "pageup") {
      this.selectedPresetIndex = Math.max(0, this.selectedPresetIndex - 5);
    } else if (name === "pagedown") {
      this.selectedPresetIndex = Math.min(last, this.selectedPresetIndex + 5);
    } else if (name === "return" || name === "enter") {
      const row = this.presetRows[this.selectedPresetIndex];
      if (row) void this.applyPreset(row.id);
      return;
    } else if (name === "escape") {
      this.overlay = null;
      this.notice = undefined;
    }
    this.draw();
  }

  private handlePanelKeys(key: readline.Key): void {
    const name = key.name ?? "";
    if (name === "escape" || name === "return" || name === "enter" || name === "q") {
      this.overlay = null;
      this.overlayScroll = 0;
      this.draw();
      return;
    }
    if (name === "up") this.overlayScroll = Math.max(0, this.overlayScroll - 1);
    else if (name === "down") this.overlayScroll++;
    else if (name === "pageup") this.overlayScroll = Math.max(0, this.overlayScroll - 10);
    else if (name === "pagedown") this.overlayScroll += 10;
    else return;
    this.draw();
  }

  private async submit(): Promise<void> {
    if (this.busy) {
      this.setNotice("当前任务执行中，请等待完成");
      this.draw();
      return;
    }
    const text = this.inputChars.join("").trim();
    if (!text) return;
    if (text === "exit" || text === "quit") {
      this.stop();
      return;
    }
    this.inputChars = [];
    this.cursor = 0;
    this.historyIndex = -1;
    this.historyDraft = "";
    if (this.history[this.history.length - 1] !== text) this.history.push(text);
    this.scroll = 0;
    this.overlay = null;
    this.overlayScroll = 0;

    if (text.startsWith("/")) {
      await this.runCommand(text);
      return;
    }
    await this.runPrompt(text);
  }

  private async runPrompt(raw: string): Promise<void> {
    if (!this.agent.presetId) {
      this.addText("error", "当前没有绑定 preset，请先用 /presets 选择一个。");
      return;
    }

    this.addText("user", raw);
    this.busy = true;
    this.activity = "思考中…";
    this.spinnerIndex = 0;

    try {
      const resolved = await resolveAttachments(raw, this.cwd);
      for (const error of resolved.errors) this.addText("error", `附件读取失败：${error}`);
      if (resolved.attachments.length > 0) {
        this.addText("system", `已附加 ${resolved.attachments.length} 个文件作为上下文`);
      }

      const result = await this.agent.chatDetailed(resolved.prompt, {
        onToolCall: (name, args) => {
          this.addTool(name, args);
        },
        onToolResult: (_name, output, durationMs) => {
          this.finishTool(output, durationMs);
        },
      });

      for (const entry of [...this.entries].filter((item) => item.kind === "tool")) {
        if (entry.kind === "tool" && entry.status === "running") {
          entry.status = "error";
          entry.output = "工具调用未返回结果";
        }
      }
      // 先结束 busy，保证最终回答与 stats 在“就绪”状态下一起出现。
      this.busy = false;
      this.activity = "";
      this.addText("assistant", result.answer || "（模型没有返回内容）");
      const seconds = ((result.stats.endedAt - result.stats.startedAt) / 1000).toFixed(1);
      const tokens = result.stats.usage.totalTokens
        ? ` · ${result.stats.usage.totalTokens} tokens`
        : "";
      this.addText(
        "system",
        `轮次 ${result.stats.turns} · 工具调用 ${result.stats.toolCalls} 次 · ${seconds}s${tokens}${
          result.truncated ? " · 已达到 maxTurns" : ""
        }`
      );
    } catch (error) {
      this.addText("error", `执行出错：${(error as Error).message}`);
    } finally {
      this.busy = false;
      this.activity = "";
      this.draw();
    }
  }

  private async runCommand(text: string): Promise<void> {
    const [command = "", ...args] = text.split(/\s+/);
    switch (command) {
      case "/help":
        this.overlay = { kind: "help" };
        this.overlayScroll = 0;
        this.draw();
        return;
      case "/presets":
        await this.openPresetPicker();
        return;
      case "/preset":
        if (args[0]) await this.applyPreset(args[0]);
        else await this.openPresetPicker();
        return;
      case "/tools":
        this.openTools();
        return;
      case "/history": {
        const history = this.agent.history();
        const counts = new Map<string, number>();
        for (const message of history) {
          counts.set(message.role, (counts.get(message.role) ?? 0) + 1);
        }
        this.addText(
          "system",
          `会话消息 ${history.length} 条（system ${counts.get("system") ?? 0} · user ${
            counts.get("user") ?? 0
          } · assistant ${counts.get("assistant") ?? 0} · tool_result ${
            counts.get("tool_result") ?? 0
          }）`
        );
        return;
      }
      case "/reset":
        this.agent.reset();
        this.addText("system", `会话已清空；预设「${this.agent.presetName ?? this.agent.presetId}」保持不变，现在可以切换 preset。`);
        return;
      case "/reload":
        await this.reloadPresets();
        return;
      case "/clear":
        this.entries = [];
        this.scroll = 0;
        this.draw();
        return;
      case "/quit":
      case "/exit":
        this.stop();
        return;
      default:
        this.addText("error", `未知命令 ${command}，输入 /help 查看帮助`);
    }
  }

  private async refreshPresets(): Promise<void> {
    this.presetRows = await this.presets.list();
    const index = this.presetRows.findIndex((row) => row.id === this.agent.presetId);
    if (index >= 0) this.selectedPresetIndex = index;
    else this.selectedPresetIndex = Math.min(this.selectedPresetIndex, Math.max(0, this.presetRows.length - 1));
  }

  private async openPresetPicker(): Promise<void> {
    await this.refreshPresets();
    this.overlay = { kind: "presets" };
    this.overlayScroll = 0;
    this.notice = undefined;
    this.draw();
  }

  private openTools(): void {
    this.overlay = { kind: "tools" };
    this.overlayScroll = 0;
    this.notice = undefined;
    this.draw();
  }

  private async applyPreset(id: string): Promise<void> {
    try {
      const binding = await this.presets.select(this.agent, id);
      this.syncCurrentPreset();
      this.overlay = null;
      this.notice = undefined;
      this.addText(
        "system",
        `已切换到 preset「${binding.presetName}」（${binding.presetId} · rev ${binding.revision}）` +
          `，工具：${this.agent.toolNames.join(", ") || "（无）"}`
      );
      await this.refreshPresets();
      this.draw();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (error instanceof PresetError) {
        // locked / broken 都留在 picker 里提示，不要把错误塞到被遮住的 transcript。
        this.setNotice(message);
        this.draw();
        return;
      }
      this.addText("error", `切换 preset 失败：${message}`);
    }
  }

  private async reloadPresets(): Promise<void> {
    const loaded = await loadPresets({ cwd: this.cwd, env: this.env });
    for (const warning of loaded.warnings) this.addText("system", `preset 警告：${warning}`);
    const summary = await this.presets.load(loaded.bundle);
    await this.refreshPresets();
    const broken = summary.broken.length
      ? `；broken ${summary.broken.map((item) => item.id).join(", ")}`
      : "";
    this.addText(
      "system",
      `preset 已重载：新增 ${summary.added.length}、变更 ${summary.changed.length}、移除 ${summary.removed.length}${broken}。` +
        `当前会话仍持有 rev ${this.agent.presetRevision ?? "?"}；/reset 后可切换到新 revision。`
    );
  }
}
