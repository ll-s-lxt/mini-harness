import type { ToolCall, ToolResult } from "./types.js";
import type { ConfirmFn } from "./runtime-types.js";
import { ToolRegistry } from "../tools/registry.js";
import { guardToolCall, ScopeDenied, type ScopePolicy } from "../scope/index.js";

export interface DispatchContext {
  registry: ToolRegistry;
  policy: ScopePolicy;
  confirm?: ConfirmFn;
}

export interface DispatchOutcome {
  result: ToolResult;
  ok: boolean;
  durationMs: number;
}

/**
 * dispatch：一次工具调用的完整生命周期
 * 查表 → 风控 → 执行 → 异常兜底 → 统一成 ToolResult
 * 任何失败都不抛出，而是转成文本回填给模型，让模型自己决定下一步。
 */
export async function dispatchToolCall(
  ctx: DispatchContext,
  call: ToolCall
): Promise<DispatchOutcome> {
  const startedAt = Date.now();
  const finish = (content: string, ok: boolean): DispatchOutcome => ({
    result: { toolCallId: call.id, content },
    ok,
    durationMs: Date.now() - startedAt,
  });

  const tool = ctx.registry.get(call.name);
  if (!tool) {
    return finish(
      `【错误】工具 ${call.name} 不存在。可用工具：${ctx.registry.names().join(", ")}`,
      false
    );
  }

  try {
    await guardToolCall(tool, call.arguments, {
      policy: ctx.policy,
      confirm: ctx.confirm,
    });
  } catch (e) {
    if (e instanceof ScopeDenied) return finish(`【已拦截】${e.message}`, false);
    return finish(`【错误】风控校验异常：${(e as Error).message}`, false);
  }

  try {
    const output = await tool.handler(call.arguments);
    return finish(output, true);
  } catch (e) {
    return finish(`【错误】工具 ${call.name} 执行异常：${(e as Error).message}`, false);
  }
}
