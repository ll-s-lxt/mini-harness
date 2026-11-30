import type { ModelProvider, Usage } from "./types.js";

/** 单次 run 的可覆盖参数 */
export interface RunOptions {
  maxTurns?: number;
  /** 每次工具调用前的钩子（日志/审计/进度） */
  onToolCall?: (name: string, args: Record<string, unknown>) => void;
  /** 工具执行完成后的钩子 */
  onToolResult?: (name: string, output: string, durationMs: number) => void;
}

export interface RunStats {
  turns: number;
  toolCalls: number;
  usage: Usage;
  startedAt: number;
  endedAt: number;
}

export interface RunResult {
  answer: string;
  stats: RunStats;
  /** 是否因为达到 maxTurns 而截断 */
  truncated: boolean;
}

/** Agent 构造时需要的运行时依赖 */
export interface AgentRuntime {
  model: ModelProvider;
  systemPrompt: string;
  maxTurns: number;
  onToolCall?: RunOptions["onToolCall"];
  onToolResult?: RunOptions["onToolResult"];
}

/** 危险命令的人工确认入口 */
export type ConfirmFn = (question: string) => Promise<boolean>;
