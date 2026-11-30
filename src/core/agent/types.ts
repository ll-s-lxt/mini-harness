/**
 * Agent 核心类型：会话消息、工具定义、模型返回。
 * 这一层不依赖任何具体模型/工具实现，只描述协议。
 */

export type MessageRole = "system" | "user" | "assistant" | "tool_result";

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface ToolResult {
  toolCallId: string;
  content: string;
}

export interface Message {
  role: MessageRole;
  content?: string;
  toolCall?: ToolCall;
  toolResult?: ToolResult;
}

export interface ToolParameter {
  type: string;
  description: string;
  enum?: string[];
  /** 数组参数的子项描述（OpenAI JSON Schema 的 items） */
  items?: { type: string; description?: string; enum?: string[] };
}

export interface ToolParameters {
  type: "object";
  properties: Record<string, ToolParameter>;
  required: string[];
}

export interface ToolDef {
  name: string;
  description: string;
  parameters: ToolParameters;
  /** 标记可能造成破坏的工具，供 scope 层做风控 */
  dangerous?: boolean;
  handler: (args: Record<string, unknown>) => Promise<string>;
}

export interface Usage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

/** 模型单次返回：要么给最终文本，要么发起一次工具调用 */
export interface ModelResponse {
  content?: string;
  toolCall?: { name: string; arguments: Record<string, unknown> };
  usage?: Usage;
}

/** 模型适配器协议：DeepSeek / mock / 未来的其它模型都实现它 */
export interface ModelProvider {
  readonly name: string;
  complete(messages: Message[], tools: ToolDef[]): Promise<ModelResponse>;
}
