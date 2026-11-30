import type { Message, ToolDef } from "./types.js";

/**
 * projection：把内部 Session 消息投影成模型 API 需要的格式。
 * 换模型时只改这一层，会话存储层完全不用动。
 */

export interface ChatToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: ChatToolCall[];
  tool_call_id?: string;
}

export function projectMessages(messages: Message[]): ChatMessage[] {
  return messages.map((m) => {
    if (m.role === "system") {
      return { role: "system" as const, content: m.content ?? "" };
    }

    if (m.role === "assistant" && m.toolCall) {
      return {
        role: "assistant" as const,
        content: m.content ?? null,
        tool_calls: [
          {
            id: m.toolCall.id,
            type: "function" as const,
            function: {
              name: m.toolCall.name,
              arguments: JSON.stringify(m.toolCall.arguments ?? {}),
            },
          },
        ],
      };
    }

    if (m.role === "tool_result" && m.toolResult) {
      return {
        role: "tool" as const,
        tool_call_id: m.toolResult.toolCallId,
        content: m.toolResult.content,
      };
    }

    if (m.role === "assistant" || m.role === "user") {
      return { role: m.role, content: m.content ?? "" };
    }

    // 兜底：未知角色当作用户输入，避免整轮请求失败
    return { role: "user" as const, content: m.content ?? "" };
  });
}

export function projectTools(tools: ToolDef[]) {
  return tools.map((t) => ({
    type: "function" as const,
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    },
  }));
}
