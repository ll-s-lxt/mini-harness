import test from "node:test";
import assert from "node:assert/strict";
import { Session } from "../src/core/session/index.js";

test("Session 追加与读取保持顺序", () => {
  const s = new Session("你是助手");
  s.appendUser("你好");
  s.append({ role: "assistant", content: "在的" });

  const history = s.getHistory();
  assert.equal(history.length, 3);
  assert.equal(history[0].role, "system");
  assert.equal(history[2].content, "在的");
});

test("clear 保留 system prompt，丢弃对话", () => {
  const s = new Session("你是助手");
  s.appendUser("任务一");
  s.clear();
  assert.equal(s.length, 1);
  assert.equal(s.systemPrompt(), "你是助手");
});

test("replaceSystemPrompt 不丢历史", () => {
  const s = new Session("旧提示");
  s.appendUser("任务一");
  s.replaceSystemPrompt("新提示");
  assert.equal(s.length, 2);
  assert.equal(s.systemPrompt(), "新提示");
  assert.equal(s.lastMessage("user")?.content, "任务一");
});

test("countBy 统计角色数量", () => {
  const s = new Session();
  s.appendUser("a").appendUser("b").append({ role: "tool_result", toolResult: { toolCallId: "1", content: "x" } });
  assert.equal(s.countBy("user"), 2);
  assert.equal(s.countBy("tool_result"), 1);
});

test("fromJSON 可还原会话", () => {
  const s = new Session("sys");
  s.appendUser("hi");
  const restored = Session.fromJSON(s.toJSON());
  assert.equal(restored.length, 2);
  assert.equal(restored.systemPrompt(), "sys");
});
