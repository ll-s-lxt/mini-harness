import type { Message, ModelProvider, ToolDef } from "./types.js";
import type { ConfirmFn, RunOptions, RunResult } from "./runtime-types.js";
import type { PresetBinding, PresetTarget } from "../preset/types.js";
import type { PromptSection } from "../plugins/types.js";
import { Session } from "../session/index.js";
import { ToolRegistry } from "../tools/registry.js";
import { AgentLoop } from "../agent-loop/index.js";
import { buildSystemPrompt } from "../system-prompt/index.js";
import { DEFAULT_POLICY, type ScopePolicy } from "../scope/index.js";

export interface AgentOptions {
  /** 模型适配器（由 model-selection 决定） */
  model: ModelProvider;
  /** 最大轮次，默认 15 */
  maxTurns?: number;
  /** 工作目录，用于 system prompt 和默认命令 cwd */
  cwd?: string;
  /** 工具风控策略 */
  policy?: ScopePolicy;
  /** 危险命令确认入口；不传则危险命令一律拒绝 */
  confirm?: ConfirmFn;
  /** 额外 system 指令 */
  extraPrompt?: string;
  onToolCall?: RunOptions["onToolCall"];
  onToolResult?: RunOptions["onToolResult"];
}

/**
 * Agent 门面：
 *   session + registry + loop + system-prompt + scope 组装成一个可用对象。
 * 业务侧只需要 new Agent(...) → 绑定 preset → chat(...)
 *
 * preset 绑定由 PresetRegistry.select() 驱动；Agent 只负责应用一次 revision
 * 的工具与 prompt section，并释放上一份租约。
 */
export class Agent implements PresetTarget {
  readonly session = new Session();
  readonly registry = new ToolRegistry();
  private loop: AgentLoop;
  private readonly cwd: string;
  private readonly policy: ScopePolicy;
  private readonly extraPrompt?: string;
  private readonly maxTurns: number;
  private confirmFn?: ConfirmFn;
  private binding?: PresetBinding;
  private presetSections: PromptSection[] = [];

  constructor(opts: AgentOptions) {
    this.cwd = opts.cwd ?? process.cwd();
    this.maxTurns = opts.maxTurns ?? 15;
    this.policy = opts.policy ?? DEFAULT_POLICY;
    this.extraPrompt = opts.extraPrompt;
    this.confirmFn = opts.confirm;

    this.loop = new AgentLoop({
      session: this.session,
      registry: this.registry,
      model: opts.model,
      maxTurns: this.maxTurns,
      policy: this.policy,
      // 用包装函数，允许 TUI 在 Agent 构造之后注入确认通道
      confirm: (question) =>
        this.confirmFn ? this.confirmFn(question) : Promise.resolve(false),
      onToolCall: opts.onToolCall,
      onToolResult: opts.onToolResult,
    });

    this.refreshSystemPrompt();
  }

  /** 运行时替换确认入口（TUI / REPL 启动后接管）。 */
  setConfirm(confirm: ConfirmFn | undefined): void {
    this.confirmFn = confirm;
  }

  registerTool(tool: ToolDef): this {
    this.registry.register(tool);
    this.refreshSystemPrompt();
    return this;
  }

  registerTools(tools: ToolDef[]): this {
    this.registry.registerAll(tools);
    this.refreshSystemPrompt();
    return this;
  }

  /** PresetTarget：会话还没有任何对话时才允许换 preset。 */
  get presetSelectable(): boolean {
    return this.session.isEmpty;
  }

  /** 应用 registry 给出的 revision 租约；旧租约在这里释放。 */
  applyPreset(binding: PresetBinding): void {
    const previous = this.binding;
    this.registry.replaceAll(binding.tools);
    this.presetSections = [...binding.promptSections];
    this.binding = binding;
    this.session.setPreset(binding.presetId);
    previous?.release();
    this.refreshSystemPrompt();
  }

  /** 进程退出 / Agent 销毁时释放当前 preset revision。 */
  releasePreset(): void {
    this.binding?.release();
    this.binding = undefined;
  }

  get presetId(): string | undefined {
    return this.binding?.presetId;
  }

  get presetName(): string | undefined {
    return this.binding?.presetName;
  }

  get presetRevision(): number | undefined {
    return this.binding?.revision;
  }

  /** 工具列表变了，system prompt 里的工具说明跟着刷新（不影响已有对话） */
  private refreshSystemPrompt(): void {
    const prompt = buildSystemPrompt({
      cwd: this.cwd,
      tools: this.registry.list(),
      dangerousAllowed: this.policy.allowDangerous,
      extra: this.extraPrompt,
      ...(this.binding
        ? {
            preset: {
              id: this.binding.presetId,
              ...(this.binding.presetName ? { name: this.binding.presetName } : {}),
              ...(this.binding.description ? { description: this.binding.description } : {}),
            },
          }
        : {}),
      sections: this.presetSections,
    });
    this.session.replaceSystemPrompt(prompt);
  }

  async chat(prompt: string, opts: RunOptions = {}): Promise<string> {
    const { answer } = await this.chatDetailed(prompt, opts);
    return answer;
  }

  chatDetailed(prompt: string, opts: RunOptions = {}): Promise<RunResult> {
    return this.loop.run(prompt, { maxTurns: this.maxTurns, ...opts });
  }

  history(): Message[] {
    return this.session.getHistory();
  }

  reset(): void {
    this.session.clear();
  }

  get toolNames(): string[] {
    return this.registry.names();
  }
}

export * from "./types.js";
export * from "./runtime-types.js";
export { projectMessages, projectTools } from "./projection.js";
export { dispatchToolCall } from "./dispatch.js";
export type { DispatchContext, DispatchOutcome } from "./dispatch.js";
export { selectModelProvider } from "./model-selection.js";
export type { ModelSelection } from "./model-selection.js";
