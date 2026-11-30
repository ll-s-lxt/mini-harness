import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Agent } from "../src/core/agent/index.js";
import { createBuiltinPlugins } from "../src/core/plugins/index.js";
import type { HarnessPlugin } from "../src/core/plugins/index.js";
import {
  loadPresets,
  mergePresetBundles,
  parsePresetBundle,
  PresetError,
  PresetRegistry,
} from "../src/core/preset/index.js";
import type {
  PresetBinding,
  PresetBundle,
  PresetTarget,
} from "../src/core/preset/index.js";
import type { Message, ModelProvider } from "../src/core/agent/types.js";

function toolPlugin(
  name: string,
  tools: string[],
  options: { label?: string; fail?: string; duplicate?: string } = {}
): HarnessPlugin {
  return {
    name,
    label: name,
    description: name,
    create(_ctx, config = {}) {
      if (options.fail) throw new Error(options.fail);
      const label = (config.label as string | undefined) ?? options.label ?? name;
      return {
        tools: tools.map((tool) => ({
          name: options.duplicate ?? tool,
          description: `${tool}:${label}`,
          parameters: { type: "object" as const, properties: {}, required: [] },
          handler: async () => `${tool}:${label}`,
        })),
        promptSections: [
          { id: name, title: name, body: `plugin ${name} (${label})` },
        ],
      };
    },
  };
}

class Target implements PresetTarget {
  blank = true;
  binding?: PresetBinding;
  get presetSelectable(): boolean {
    return this.blank;
  }
  applyPreset(binding: PresetBinding): void {
    this.binding = binding;
  }
}

function registryFor(
  plugins: HarnessPlugin[],
  options: { env?: Record<string, string>; warn?: (message: string) => void } = {}
): PresetRegistry {
  return new PresetRegistry({
    plugins: new Map(plugins.map((plugin) => [plugin.name, plugin])),
    pluginContext: { cwd: process.cwd(), commandTimeout: 1000, env: options.env ?? {} },
    ...(options.warn ? { onWarning: options.warn } : {}),
  });
}

function bundle(presets: PresetBundle["presets"], defaultId = presets[0]?.id ?? ""): PresetBundle {
  return { default: defaultId, presets };
}

test("registry：eager 激活、排序、默认项与 per-preset 工具隔离", async () => {
  const registry = registryFor([
    toolPlugin("files", ["read_file"]),
    toolPlugin("shell", ["execute_command"]),
  ]);
  await registry.load(
    bundle([
      { id: "standard", name: "标准", order: 10, plugins: [{ name: "files" }, { name: "shell" }] },
      {
        id: "research",
        name: "调研",
        order: 20,
        plugins: [{ name: "files", config: { label: "readonly" } }],
      },
    ])
  );

  const rows = await registry.list();
  assert.deepEqual(rows.map((row) => row.id), ["standard", "research"]);
  assert.equal(rows[0]?.isDefault, true);
  assert.deepEqual(rows[0]?.toolNames, ["read_file", "execute_command"]);
  assert.deepEqual(rows[1]?.toolNames, ["read_file"]);

  const target = new Target();
  const binding = await registry.select(target, "research");
  assert.deepEqual(binding.tools.map((tool) => tool.name), ["read_file"]);
  assert.equal(target.binding?.presetId, "research");
  assert.equal(binding.tools[0]?.description, "read_file:readonly");

  target.blank = false;
  await assert.rejects(() => registry.select(target, "standard"), (error: unknown) => {
    assert.ok(error instanceof PresetError);
    assert.equal(error.code, "locked");
    return true;
  });

  const fresh = new Target();
  const standard = await registry.select(fresh, "standard");
  assert.deepEqual(standard.tools.map((tool) => tool.name), ["read_file", "execute_command"]);
});

test("registry：未知插件只让该 preset broken，不阻断其它 preset", async () => {
  const warnings: string[] = [];
  const registry = registryFor([toolPlugin("files", ["read_file"])], {
    warn: (message) => warnings.push(message),
  });
  const summary = await registry.load(
    bundle([
      { id: "good", plugins: [{ name: "files" }] },
      { id: "bad", plugins: [{ name: "does-not-exist" }] },
    ])
  );

  assert.deepEqual(summary.broken.map((item) => item.id), ["bad"]);
  assert.match(warnings.join("\n"), /未知插件/);
  const rows = await registry.list();
  assert.equal(rows.find((row) => row.id === "bad")?.broken?.includes("does-not-exist"), true);
  assert.equal(rows.find((row) => row.id === "good")?.broken, undefined);

  await assert.rejects(() => registry.select(new Target(), "bad"), /不可用/);
  const binding = await registry.select(new Target(), "good");
  assert.equal(binding.presetId, "good");
});

test("registry：插件失败与工具重名都会进入 broken", async () => {
  const registry = registryFor([
    toolPlugin("a", ["same"]),
    toolPlugin("b", ["same"]),
    toolPlugin("boom", [], { fail: "factory exploded" }),
  ]);
  await registry.load(
    bundle([
      { id: "dup", plugins: [{ name: "a" }, { name: "b" }] },
      { id: "failure", plugins: [{ name: "boom" }] },
    ])
  );
  const rows = await registry.list();
  assert.match(rows.find((row) => row.id === "dup")?.broken ?? "", /工具 same 同时被插件 a 与 b 注册/);
  assert.match(rows.find((row) => row.id === "failure")?.broken ?? "", /factory exploded/);
});

test("registry：嵌套 group 与 disabled 行", async () => {
  const registry = registryFor([
    toolPlugin("files", ["read_file", "write_file"]),
    toolPlugin("shell", ["execute_command"]),
  ]);
  await registry.load(
    bundle([
      {
        id: "nested",
        plugins: [
          {
            name: "io",
            group: true,
            plugins: [
              { name: "files", disabled: false },
              { name: "shell", disabled: true },
            ],
          },
        ],
      },
    ])
  );
  const binding = await registry.select(new Target(), "nested");
  assert.deepEqual(binding.tools.map((tool) => tool.name), ["read_file", "write_file"]);

  const registry2 = registryFor([toolPlugin("files", ["read_file"])]);
  await registry2.load(
    bundle([
      {
        id: "disabled-group",
        plugins: [{ name: "io", group: true, disabled: true, plugins: [{ name: "files" }] }],
      },
    ])
  );
  const empty = await registry2.select(new Target(), "disabled-group");
  assert.deepEqual(empty.tools, []);
});

test("registry：非法 entry list 保持可见并给出原因", async () => {
  const registry = registryFor([toolPlugin("files", ["read_file"])]);
  await registry.load(
    bundle([
      {
        id: "invalid",
        plugins: [
          { name: "files", config: 42 as unknown as Record<string, unknown> },
        ],
      },
    ])
  );
  const row = (await registry.list())[0];
  assert.match(row?.broken ?? "", /config 必须是对象/);
});

test("revision 保留：reload 后旧 Agent 继续用旧 revision，释放后才回收", async () => {
  const registry = registryFor([toolPlugin("p", ["t"])]);
  await registry.load(bundle([{ id: "one", plugins: [{ name: "p", config: { label: "v1" } }] }]));

  const oldTarget = new Target();
  const oldBinding = await registry.select(oldTarget, "one");
  assert.equal(oldBinding.tools[0]?.description, "t:v1");
  assert.equal(oldBinding.revision, 1);

  const summary = await registry.load(
    bundle([{ id: "one", plugins: [{ name: "p", config: { label: "v2" } }] }])
  );
  assert.deepEqual(summary.changed, ["one"]);
  assert.equal(summary.defaultId, "one");

  // 旧 revision 仍被 oldBinding 持有
  const inspections = registry.inspect();
  assert.equal(inspections.length, 2);
  assert.equal(inspections[0]?.revision, 1);
  assert.equal(inspections[0]?.retired, true);
  assert.equal(inspections[0]?.users, 1);
  assert.equal(oldBinding.tools[0]?.description, "t:v1");

  const newBinding = await registry.select(new Target(), "one");
  assert.equal(newBinding.revision, 2);
  assert.equal(newBinding.tools[0]?.description, "t:v2");

  oldBinding.release();
  assert.deepEqual(
    registry.inspect().map((item) => item.revision),
    [2]
  );

  // 未变更的 reload 复用 revision
  const reuse = await registry.load(
    bundle([{ id: "one", plugins: [{ name: "p", config: { label: "v2" } }] }])
  );
  assert.deepEqual(reuse.reused, ["one"]);
});

test("preset 被移除后旧 binding 仍可用，新选择返回 not-found", async () => {
  const registry = registryFor([toolPlugin("p", ["t"])]);
  await registry.load(bundle([{ id: "gone", plugins: [{ name: "p" }] }]));
  const binding = await registry.select(new Target(), "gone");

  const summary = await registry.load(bundle([], ""));
  assert.deepEqual(summary.removed, ["gone"]);
  assert.equal(await binding.tools[0]?.handler({}), "t:p");

  await assert.rejects(() => registry.select(new Target(), "gone"), (error: unknown) => {
    assert.ok(error instanceof PresetError);
    assert.equal(error.code, "not-found");
    return true;
  });
  binding.release();
  assert.equal(registry.inspect().length, 0);
});

test("loader：base + user override 整体替换，损坏文件回退", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "mh-preset-"));
  try {
    await writeFile(
      path.join(dir, "presets.json"),
      JSON.stringify({
        default: "base",
        presets: [
          { id: "base", plugins: [{ name: "a" }] },
          { id: "shared", plugins: [{ name: "a" }] },
        ],
      })
    );
    await writeFile(
      path.join(dir, "presets.local.json"),
      JSON.stringify({
        default: "shared",
        presets: [{ id: "shared", plugins: [{ name: "b" }, { name: "c" }] }],
      })
    );

    const loaded = await loadPresets({ cwd: dir, env: {} });
    assert.equal(loaded.bundle.default, "shared");
    const shared = loaded.bundle.presets.find((preset) => preset.id === "shared");
    assert.deepEqual(shared?.plugins.map((entry) => entry.name), ["b", "c"]);
    assert.equal(loaded.sources.length, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }

  const missing = await loadPresets({ cwd: path.join(os.tmpdir(), "mh-preset-none"), env: {} });
  assert.ok(missing.bundle.presets.length > 0);
  assert.match(missing.warnings.join("\n"), /兜底 preset/);
});

test("loader：顶层结构错误抛错，merge 按 id 整体替换", () => {
  assert.throws(() => parsePresetBundle("{", "x"), /不是合法 JSON/);
  assert.throws(() => parsePresetBundle("[]", "x"), /顶层必须是对象/);
  assert.throws(() => parsePresetBundle("{}", "x"), /缺少 presets/);

  const merged = mergePresetBundles(
    {
      default: "a",
      presets: [
        { id: "a", name: "A", plugins: [{ name: "x" }] },
        { id: "b", name: "B", plugins: [{ name: "y" }] },
      ],
    },
    {
      default: "b",
      presets: [{ id: "a", name: "A2", plugins: [{ name: "z" }] }],
    }
  );
  assert.equal(merged.default, "b");
  assert.equal(merged.presets.find((preset) => preset.id === "a")?.name, "A2");
  assert.deepEqual(merged.presets.find((preset) => preset.id === "a")?.plugins, [{ name: "z" }]);
});

test("Agent 集成：preset 装配 web_search，会话后锁定，reset 后可换工具集", async () => {
  const registry = registryFor([...createBuiltinPlugins().values()], {
    env: { SEARCH_PROVIDER: "mock" },
  });
  await registry.load(
    bundle([
      {
        id: "research",
        name: "调研",
        plugins: [
          { name: "files", config: { tools: ["read_file"] } },
          { name: "web-search" },
        ],
      },
      {
        id: "minimal",
        name: "极简",
        plugins: [{ name: "files", config: { tools: ["list_dir"] } }],
      },
    ])
  );

  let turn = 0;
  const calls: string[] = [];
  const model: ModelProvider = {
    name: "scripted",
    async complete(messages: Message[]) {
      turn++;
      if (turn === 1) {
        return { toolCall: { name: "web_search", arguments: { queries: ["deepseek harness"] } } };
      }
      const lastTool = [...messages].reverse().find((message) => message.role === "tool_result");
      return { content: `总结：${lastTool?.toolResult?.content.slice(0, 400) ?? ""}` };
    },
  };

  const agent = new Agent({ model, cwd: process.cwd(), onToolCall: (name) => calls.push(name) });
  const binding = await registry.select(agent, "research");
  assert.deepEqual(agent.toolNames.sort(), ["read_file", "web_search"]);
  assert.equal(agent.presetId, "research");
  assert.equal(agent.presetRevision, binding.revision);

  const result = await agent.chatDetailed("搜索 DeepSeek Harness");
  assert.equal(result.stats.toolCalls, 1);
  assert.deepEqual(calls, ["web_search"]);
  assert.match(result.answer, /Mock result/);
  assert.equal(agent.session.presetId, "research");

  await assert.rejects(() => registry.select(agent, "minimal"), /会话已经开始/);

  agent.reset();
  await registry.select(agent, "minimal");
  assert.deepEqual(agent.toolNames, ["list_dir"]);
  assert.equal(agent.presetId, "minimal");
});
