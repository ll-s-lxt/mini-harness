import type { Message, ModelProvider, ModelResponse, ToolDef } from "../agent/types.js";

export type MockScript = (messages: Message[], tools: ToolDef[]) => ModelResponse;

/**
 * mock 适配器：没有 API Key 时也能完整跑通 ReAct 循环。
 * 默认剧本：第一轮调一次 list_dir，拿到结果后直接收尾。
 */
export function createMockProvider(script?: MockScript): ModelProvider {
  const defaultScript: MockScript = (messages, tools) => {
    const lastUser = [...messages].reverse().find((m) => m.role === "user");
    const toolResults = messages.filter((m) => m.role === "tool_result");

    if (toolResults.length === 0) {
      const names = tools.map((t) => t.name);
      const target = names.includes("list_dir") ? "list_dir" : names[0];
      if (!target) return { content: "（mock）当前没有注册任何工具。" };
      const prompt = lastUser?.content?.trim() || "mock query";
      const args =
        target === "list_dir"
          ? { path: process.cwd() }
          : target === "web_crawler"
            ? { url: "https://example.com" }
            : target === "web_search"
              ? { queries: [prompt] }
              : target === "read_file"
                ? { path: "package.json" }
                : { command: "echo mock" };
      return { toolCall: { name: target, arguments: args } };
    }

    const last = toolResults[toolResults.length - 1];
    return {
      content: `（mock 模式）已完成一轮工具调用，用户请求是「${lastUser?.content ?? ""}」。\n工具返回摘要：\n${(last.toolResult?.content ?? "").slice(0, 600)}\n\n提示：在 .env 里配置 DEEPSEEK_API_KEY 即可切换到真实模型。`,
    };
  };

  return {
    name: "mock",
    async complete(messages, tools) {
      // 模拟一点网络延迟，方便观察循环节奏
      await new Promise((r) => setTimeout(r, 50));
      return (script ?? defaultScript)(messages, tools);
    },
  };
}
