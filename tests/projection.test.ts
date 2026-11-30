import test from "node:test";
import assert from "node:assert/strict";
import { projectMessages, projectTools } from "../src/core/agent/projection.js";
import type { Message, ToolDef } from "../src/core/agent/types.js";

test("普通消息原样投影", () => {
  const msgs: Message[] = [
    { role: "system", content: "sys" },
    { role: "user", content: "hi" },
    { role: "assistant", content: "hello" },
  ];
  const out = projectMessages(msgs);
  assert.deepEqual(out.map((m) => m.role), ["system", "user", "assistant"]);
});

test("工具调用投影成 tool_calls", () => {
  const out = projectMessages([
    { role: "assistant", toolCall: { id: "c1", name: "execute_command", arguments: { command: "ls" } } },
  ]);
  assert.equal(out[0].role, "assistant");
  assert.equal(out[0].tool_calls?.[0].function.name, "execute_command");
  assert.equal(out[0].tool_calls?.[0].function.arguments, '{"command":"ls"}');
});

test("工具结果投影成 tool 消息并带上 tool_call_id", () => {
  const out = projectMessages([
    { role: "tool_result", toolResult: { toolCallId: "c1", content: "ok" } },
  ]);
  assert.equal(out[0].role, "tool");
  assert.equal(out[0].tool_call_id, "c1");
  assert.equal(out[0].content, "ok");
});

test("工具定义投影成 OpenAI function 格式", () => {
  const tool: ToolDef = {
    name: "read_file",
    description: "读文件",
    parameters: {
      type: "object",
      properties: { path: { type: "string", description: "路径" } },
      required: ["path"],
    },
    handler: async () => "",
  };
  const out = projectTools([tool]);
  assert.equal(out[0].type, "function");
  assert.equal(out[0].function.name, "read_file");
  assert.deepEqual(out[0].function.parameters.required, ["path"]);
});
