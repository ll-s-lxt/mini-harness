import test from "node:test";
import assert from "node:assert/strict";
import { Agent } from "../src/core/agent/index.js";
import { createMockProvider } from "../src/core/llm/mock.js";
import { ToolRegistry } from "../src/core/tools/registry.js";
import { createDefaultTools } from "../src/core/tools/index.js";
import type { ModelProvider } from "../src/core/agent/types.js";

test("Agent 装配后 system prompt 包含工具说明", () => {
  const agent = new Agent({ model: createMockProvider(), cwd: process.cwd() });
  agent.registerTools(createDefaultTools({ withCrawler: false }));
  const sys = agent.history()[0];
  assert.equal(sys.role, "system");
  assert.match(sys.content ?? "", /execute_command/);
  assert.match(sys.content ?? "", /安全红线/);
});

test("mock 模型驱动完整 ReAct 循环并给出答案", async () => {
  const agent = new Agent({ model: createMockProvider(), cwd: process.cwd() });
  agent.registerTools(createDefaultTools({ withCrawler: false }));

  const result = await agent.chatDetailed("看看当前目录");
  assert.ok(result.stats.turns >= 2, "至少两轮：工具调用 + 收尾");
  assert.equal(result.stats.toolCalls, 1);
  assert.match(result.answer, /mock/);

  // 历史里应该有 assistant(toolCall) 与 tool_result 配对
  const roles = agent.history().map((m) => m.role);
  assert.ok(roles.includes("tool_result"));
});

test("工具调用钩子被触发", async () => {
  const calls: string[] = [];
  const agent = new Agent({
    model: createMockProvider(),
    cwd: process.cwd(),
    onToolCall: (name) => calls.push(name),
  });
  agent.registerTools(createDefaultTools({ withCrawler: false }));
  await agent.chat("随便看看");
  assert.deepEqual(calls, ["list_dir"]);
});

test("达到最大轮次时返回截断提示", async () => {
  // 永远要求调工具的模型
  const greedy: ModelProvider = {
    name: "greedy",
    complete: async () => ({ toolCall: { name: "list_dir", arguments: { path: process.cwd() } } }),
  };
  const agent = new Agent({ model: greedy, maxTurns: 3, cwd: process.cwd() });
  agent.registerTools(createDefaultTools({ withCrawler: false }));

  const result = await agent.chatDetailed("无限循环");
  assert.equal(result.truncated, true);
  assert.match(result.answer, /最大轮次/);
  assert.equal(result.stats.turns, 3);
});

test("registry 拒绝重复注册同名工具", () => {
  const registry = new ToolRegistry();
  const [tool] = createDefaultTools({ withCrawler: false });
  registry.register(tool);
  assert.throws(() => registry.register(tool), /已注册/);
});
