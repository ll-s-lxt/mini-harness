# core/agent

Agent 门面与协议层。这个目录回答两个问题：**一次对话由什么驱动**、**模型和工具之间用什么协议说话**。

## 文件职责

| 文件 | 职责 |
| --- | --- |
| `index.ts` | `Agent` 类：组装 Session / ToolRegistry / AgentLoop，对外只暴露 `chat()` / `chatDetailed()` / `registerTools()` |
| `types.ts` | 协议类型：`Message`、`ToolDef`、`ModelResponse`、`ModelProvider` |
| `runtime-types.ts` | 运行时类型：`RunOptions`、`RunStats`、`RunResult`、`ConfirmFn` |
| `projection.ts` | 内部消息投影成 OpenAI/DeepSeek chat 格式，工具定义投影成 function schema |
| `dispatch.ts` | 单次工具调用生命周期：查表 → 风控 → 执行 → 异常兜底 |
| `model-selection.ts` | 按环境变量选模型适配器（有 key 走 DeepSeek，无 key 降级 mock） |

## 设计约定

1. `Agent` 不直接碰 `fetch`，也不直接碰 `child_process`，所有外部副作用都在 `llm/` 和 `tools/` 里。
2. `ModelResponse` 的 `content` 与 `toolCall` 互斥：有 toolCall 就继续循环，有 content 就收尾。
3. `dispatch` 永不抛异常，失败一定变成字符串回填，让模型自己纠正。
4. 新增模型只实现 `ModelProvider`；新增工具只实现 `ToolDef`。

## 扩展点

```ts
// 加一个新模型
const myModel: ModelProvider = {
  name: "my-model",
  async complete(messages, tools) { /* 返回 ModelResponse */ },
};

// 加一个新工具
agent.registerTool({
  name: "git_status",
  description: "查看 git 状态",
  parameters: { type: "object", properties: { repo: { type: "string", description: "仓库路径" } }, required: ["repo"] },
  handler: async ({ repo }) => `【git】${repo}`,
});
```
