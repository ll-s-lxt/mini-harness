import type { Message, ModelProvider, ModelResponse, ToolDef, Usage } from "../agent/types.js";
import { projectMessages, projectTools } from "../agent/projection.js";

export interface DeepSeekConfig {
  apiKey: string;
  baseUrl?: string;
  model?: string;
  temperature?: number;
  /** 单次请求超时（毫秒） */
  timeout?: number;
}

interface ChatCompletionResponse {
  choices?: Array<{
    message?: {
      content?: string | null;
      tool_calls?: Array<{
        id?: string;
        function?: { name?: string; arguments?: string };
      }>;
    };
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
}

/** DeepSeek（OpenAI 兼容）适配器 */
export function createDeepSeekProvider(cfg: DeepSeekConfig): ModelProvider {
  const baseUrl = (cfg.baseUrl ?? "https://api.deepseek.com").replace(/\/$/, "");
  const model = cfg.model ?? "deepseek-chat";
  const timeout = cfg.timeout ?? 90_000;

  return {
    name: `deepseek:${model}`,

    async complete(messages: Message[], tools: ToolDef[]): Promise<ModelResponse> {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeout);

      try {
        const resp = await fetch(`${baseUrl}/chat/completions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${cfg.apiKey}`,
          },
          body: JSON.stringify({
            model,
            messages: projectMessages(messages),
            tools: projectTools(tools),
            tool_choice: "auto",
            ...(cfg.temperature !== undefined ? { temperature: cfg.temperature } : {}),
          }),
          signal: controller.signal,
        });

        if (!resp.ok) {
          const text = await resp.text().catch(() => "");
          throw new Error(`DeepSeek API ${resp.status}: ${text.slice(0, 500)}`);
        }

        const data = (await resp.json()) as ChatCompletionResponse;
        const msg = data.choices?.[0]?.message;
        if (!msg) return { content: "" };

        const usage: Usage | undefined = data.usage
          ? {
              promptTokens: data.usage.prompt_tokens,
              completionTokens: data.usage.completion_tokens,
              totalTokens: data.usage.total_tokens,
            }
          : undefined;

        const call = msg.tool_calls?.[0];
        if (call?.function?.name) {
          let args: Record<string, unknown> = {};
          try {
            const parsed = JSON.parse(call.function.arguments || "{}");
            if (parsed && typeof parsed === "object") args = parsed as Record<string, unknown>;
          } catch {
            args = {};
          }
          return { toolCall: { name: call.function.name, arguments: args }, usage };
        }

        return { content: msg.content ?? "", usage };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
