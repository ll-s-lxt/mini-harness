import type { ModelProvider, ToolDef } from "../agent/types.js";
import type { RunOptions, RunStats } from "../agent/runtime-types.js";
import { Session } from "../session/index.js";
import { ToolRegistry } from "../tools/registry.js";
import { dispatchToolCall, type DispatchContext } from "../agent/dispatch.js";

export interface AgentLoopOptions extends DispatchContext {
  session: Session;
  model: ModelProvider;
  maxTurns: number;
  onToolCall?: RunOptions["onToolCall"];
  onToolResult?: RunOptions["onToolResult"];
}

/**
 * agent-loop：ReAct 主循环（Think → Act → Observe）。
 * 只负责「推进轮次」，工具执行细节交给 dispatch，消息格式交给 projection。
 */
export class AgentLoop {
  constructor(private opts: AgentLoopOptions) {}

  async run(userPrompt: string, runOpts: RunOptions = {}): Promise<{
    answer: string;
    stats: RunStats;
    truncated: boolean;
  }> {
    const { session, model } = this.opts;
    const maxTurns = runOpts.maxTurns ?? this.opts.maxTurns;
    const onToolCall = runOpts.onToolCall ?? this.opts.onToolCall;
    const onToolResult = runOpts.onToolResult ?? this.opts.onToolResult;

    const startedAt = Date.now();
    const stats: RunStats = {
      turns: 0,
      toolCalls: 0,
      usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      startedAt,
      endedAt: startedAt,
    };

    session.appendUser(userPrompt);

    let answer = "";
    let truncated = false;

    while (stats.turns < maxTurns) {
      stats.turns++;

      const response = await model.complete(session.getHistory(), this.opts.registry.list());

      if (response.usage) {
        stats.usage.promptTokens = (stats.usage.promptTokens ?? 0) + (response.usage.promptTokens ?? 0);
        stats.usage.completionTokens =
          (stats.usage.completionTokens ?? 0) + (response.usage.completionTokens ?? 0);
        stats.usage.totalTokens = (stats.usage.totalTokens ?? 0) + (response.usage.totalTokens ?? 0);
      }

      // 情况一：模型给出最终答案
      if (!response.toolCall) {
        answer = response.content ?? "";
        session.append({ role: "assistant", content: answer });
        break;
      }

      // 情况二：模型发起工具调用
      const call = {
        id: `call_${Date.now()}_${stats.turns}`,
        name: response.toolCall.name,
        arguments: response.toolCall.arguments,
      };

      session.append({ role: "assistant", toolCall: call });
      onToolCall?.(call.name, call.arguments);

      const outcome = await dispatchToolCall(this.opts, call);
      stats.toolCalls++;

      session.append({ role: "tool_result", toolResult: outcome.result });
      onToolResult?.(call.name, outcome.result.content, outcome.durationMs);
    }

    if (!answer) {
      truncated = true;
      answer =
        `已达到最大轮次（${maxTurns}），任务可能未完成。` +
        `可以输入「继续」让它接着做，或提高 AGENT_MAX_TURNS。`;
      session.append({ role: "assistant", content: answer });
    }

    stats.endedAt = Date.now();
    return { answer, stats, truncated };
  }
}

export type { ToolDef };
