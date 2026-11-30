import test from "node:test";
import assert from "node:assert/strict";
import { dispatchToolCall } from "../src/core/agent/dispatch.js";
import { ToolRegistry } from "../src/core/tools/registry.js";
import { createComputerTools } from "../src/core/tools/computer.js";
import { DEFAULT_POLICY } from "../src/core/scope/index.js";

function makeCtx() {
  const registry = new ToolRegistry();
  registry.registerAll(createComputerTools({ cwd: process.cwd() }));
  return { registry, policy: DEFAULT_POLICY };
}

test("未知工具不抛错，回填可用工具列表", async () => {
  const ctx = makeCtx();
  const out = await dispatchToolCall(ctx, { id: "c1", name: "not_exist", arguments: {} });
  assert.equal(out.ok, false);
  assert.match(out.result.content, /不存在/);
  assert.match(out.result.content, /execute_command/);
});

test("工具抛异常被捕获成错误文本", async () => {
  const registry = new ToolRegistry();
  registry.register({
    name: "boom",
    description: "",
    parameters: { type: "object", properties: {}, required: [] },
    handler: async () => {
      throw new Error("炸了");
    },
  });
  const out = await dispatchToolCall({ registry, policy: DEFAULT_POLICY }, { id: "c2", name: "boom", arguments: {} });
  assert.equal(out.ok, false);
  assert.match(out.result.content, /炸了/);
});

test("危险命令被风控拦截", async () => {
  const ctx = makeCtx();
  const out = await dispatchToolCall(ctx, {
    id: "c3",
    name: "execute_command",
    arguments: { command: "rm -rf /" },
  });
  assert.equal(out.ok, false);
  assert.match(out.result.content, /已拦截/);
});

test("安全命令正常执行", async () => {
  const ctx = makeCtx();
  const out = await dispatchToolCall(ctx, {
    id: "c4",
    name: "execute_command",
    arguments: { command: "echo mini-harness-ok" },
  });
  assert.equal(out.ok, true);
  assert.match(out.result.content, /mini-harness-ok/);
});

test("确认后危险命令可放行", async () => {
  const ctx = { ...makeCtx(), confirm: async () => true };
  const out = await dispatchToolCall(ctx, {
    id: "c5",
    name: "execute_command",
    arguments: { command: "rm -rf /tmp/mini-harness-should-not-exist" },
  });
  assert.equal(out.ok, true);
  assert.equal(out.result.toolCallId, "c5");
});
