import readline from "node:readline";
import path from "node:path";
import { Agent, selectModelProvider } from "./core/agent/index.js";
import { createBuiltinPlugins } from "./core/plugins/index.js";
import {
  loadPresets,
  PresetError,
  PresetRegistry,
  type PresetRow,
} from "./core/preset/index.js";
import { runTui } from "./tui/run.js";
import { loadEnvFile, envInt, envBool, log, type Env } from "./utils/index.js";
import { resolveAttachments } from "./attachment/index.js";

/**
 * 入口：env / model / plugin catalog / preset registry / agent 装配，然后进入 TUI 或 REPL。
 *   npm start                       → 优先 TUI（非 TTY 自动回退 REPL）
 *   npm start -- "帮我看看磁盘占用"  → 单次执行
 *   MH_UI=repl npm start            → 强制传统 REPL
 *   MH_PRESET=research npm start    → 指定初始 preset
 */

const env: Env = loadEnvFile(path.resolve(process.cwd(), ".env"));
const cwd = process.cwd();

const selection = selectModelProvider(env);
const maxTurns = envInt(env, "AGENT_MAX_TURNS", 15);
const commandTimeout = envInt(env, "AGENT_COMMAND_TIMEOUT", 30_000);
const allowDangerous = envBool(env, "AGENT_ALLOW_DANGEROUS", false);

// ---- 交互式确认：REPL 模式下复用同一个 readline，避免 stdin 争抢 ----
let pendingConfirm: ((ok: boolean) => void) | null = null;

function makeConfirm(): (question: string) => Promise<boolean> {
  return (question) =>
    new Promise<boolean>((resolve) => {
      process.stdout.write(`\n${question}`);
      pendingConfirm = resolve;
    });
}

// ---- preset registry：声明式插件组合 ----
const plugins = createBuiltinPlugins();
const presets = new PresetRegistry({
  plugins,
  pluginContext: { cwd, commandTimeout, env },
  onWarning: (message) => log.warn(message),
});
const loaded = await loadPresets({ cwd, env });
for (const warning of loaded.warnings) log.warn(warning);
const loadSummary = await presets.load(loaded.bundle);
if (loadSummary.broken.length > 0) {
  log.warn(
    `有 ${loadSummary.broken.length} 个 preset 激活失败（仍保留在列表中）：` +
      loadSummary.broken.map((item) => item.id).join(", ")
  );
}

const agent = new Agent({
  model: selection.provider,
  maxTurns,
  cwd,
  policy: { allowDangerous, allowedRoots: [] },
  confirm: makeConfirm(),
  extraPrompt: env.AGENT_EXTRA_PROMPT,
  onToolCall: (name, args) => {
    const brief = JSON.stringify(args);
    log.tool(`⚙️  ${name}  ${brief.length > 160 ? brief.slice(0, 160) + "…" : brief}`);
  },
  onToolResult: (_name, _out, ms) => {
    log.dim(`   ↳ 完成，用时 ${ms}ms`);
  },
});

/** 选择初始 preset：MH_PRESET → 默认 → 第一个健康项。 */
async function bindInitialPreset(): Promise<void> {
  const wanted = env.MH_PRESET?.trim();
  const attempts = [...new Set([wanted, presets.defaultId, presets.firstHealthyId()].filter(Boolean))];
  for (const id of attempts) {
    try {
      const binding = await presets.select(agent, id as string);
      log.ok(`preset：${binding.presetName}（${binding.presetId} · rev ${binding.revision}）`);
      return;
    } catch (error) {
      if (error instanceof PresetError) {
        log.warn(`preset ${id} 不可用：${error.message}`);
      } else {
        throw error;
      }
    }
  }
  log.error("没有可用的 preset；Agent 将以无工具状态启动，可用 /reload 重新加载。");
}

await bindInitialPreset();

const presetLabel = agent.presetId
  ? `${agent.presetName} (${agent.presetId}) · rev ${agent.presetRevision ?? "?"}`
  : "未绑定";

const banner = `MiniHarness Agent v0.3
模型：${selection.label}
预设：${presetLabel}
工具：${agent.toolNames.join(" / ") || "（无）"}
工作目录：${cwd}
风控：${allowDangerous ? "危险命令已放开" : "危险命令需确认"}
命令：/help /presets /tools /history /reset /reload   exit 退出`;

async function runOnce(input: string): Promise<void> {
  const resolved = await resolveAttachments(input, cwd);
  if (resolved.errors.length) {
    for (const e of resolved.errors) log.warn(`附件读取失败 ${e}`);
  }
  if (resolved.attachments.length) {
    log.info(`已附加 ${resolved.attachments.length} 个文件作为上下文`);
  }

  const result = await agent.chatDetailed(resolved.prompt);
  console.log(`\n${result.answer}\n`);
  log.dim(
    `轮次 ${result.stats.turns} · 工具调用 ${result.stats.toolCalls} 次 · 耗时 ${(
      (result.stats.endedAt - result.stats.startedAt) / 1000
    ).toFixed(1)}s${result.stats.usage.totalTokens ? ` · tokens ${result.stats.usage.totalTokens}` : ""}`
  );
}

function printPresetRows(rows: PresetRow[]): void {
  for (const row of rows) {
    const marks = [
      row.isDefault ? "默认" : "",
      row.revision !== undefined ? `rev ${row.revision}` : "",
      row.broken ? "BROKEN" : "",
    ].filter(Boolean);
    console.log(
      `  ${row.id.padEnd(16)} ${row.name ?? ""}${marks.length ? `  [${marks.join(" · ")}]` : ""}`
    );
    if (row.description) console.log(`    ${row.description}`);
    if (row.broken) console.log(`    ✖ ${row.broken}`);
    if (row.toolNames) console.log(`    工具：${row.toolNames.join(", ")}`);
  }
}

function help(): void {
  console.log(`命令列表
  /help              显示帮助
  /presets           查看所有 preset（含 broken 状态）
  /preset <id>       切换 preset（仅会话未开始时；/reset 可解锁）
  /tools             查看当前 preset 注册的工具
  /history           查看当前会话消息数
  /reset             清空对话（保留 preset）
  /reload            重新读取 presets.json / presets.local.json
  exit               退出

提示：输入里可以用 @相对路径 引用文件作为上下文，例如：@src/main.ts 帮我解释这段代码`);
}

function repl(): Promise<void> {
  console.log(banner + "\n");
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    prompt: "你 > ",
  });

  // 串行队列：用户快速连输时依次执行，避免并发抢上下文
  let queue: Promise<void> = Promise.resolve();
  let closing = false;
  const enqueue = (task: () => Promise<void>) => {
    queue = queue
      .then(task)
      .catch((e) => log.error(`执行出错：${(e as Error).message}`))
      .finally(() => prompt());
  };
  const prompt = () => {
    if (!closing) rl.prompt();
  };

  rl.prompt();

  return new Promise<void>((resolve) => {
    rl.on("line", (line) => {
      // 有危险命令在等确认，优先消费这一行
      if (pendingConfirm) {
        const resolver = pendingConfirm;
        pendingConfirm = null;
        resolver(/^(y|yes|是|确认)$/i.test(line.trim()));
        return;
      }

      const input = line.trim();
      if (!input) {
        rl.prompt();
        return;
      }
      if (input === "exit" || input === "quit") return rl.close();

      if (input.startsWith("/")) {
        if (input === "/help") {
          help();
          rl.prompt();
        } else if (input === "/presets") {
          enqueue(async () => {
            printPresetRows(await presets.list());
          });
        } else if (input.startsWith("/preset ")) {
          const id = input.slice("/preset ".length).trim();
          enqueue(async () => {
            try {
              const binding = await presets.select(agent, id);
              log.ok(`已切换：${binding.presetName}（${binding.presetId} · rev ${binding.revision}）`);
              log.dim(`工具：${agent.toolNames.join(", ") || "（无）"}`);
            } catch (error) {
              log.warn(`切换失败：${(error as Error).message}`);
            }
          });
        } else if (input === "/tools") {
          for (const t of agent.registry.list()) {
            console.log(`  ${t.name}${t.dangerous ? " ⚠️" : ""}  ${t.description}`);
          }
          rl.prompt();
        } else if (input === "/history") {
          console.log(`  当前会话共 ${agent.history().length} 条消息`);
          rl.prompt();
        } else if (input === "/reset") {
          agent.reset();
          log.ok("会话已清空；preset 保持不变，现在可以切换");
          rl.prompt();
        } else if (input === "/reload") {
          enqueue(async () => {
            const next = await loadPresets({ cwd, env });
            for (const warning of next.warnings) log.warn(warning);
            const summary = await presets.load(next.bundle);
            log.ok(
              `preset 已重载：新增 ${summary.added.length} · 变更 ${summary.changed.length} · 移除 ${summary.removed.length}` +
                (summary.broken.length ? ` · broken ${summary.broken.map((x) => x.id).join(", ")}` : "")
            );
            log.dim(`当前会话仍持有 rev ${agent.presetRevision ?? "?"}，/reset 后可切换`);
          });
        } else {
          log.warn(`未知命令 ${input}，输入 /help 查看帮助`);
          rl.prompt();
        }
        return;
      }

      enqueue(async () => {
        await runOnce(input);
      });
    });

    rl.on("close", async () => {
      closing = true;
      await queue; // 等手头的任务跑完再退出
      console.log("\n再见 👋");
      resolve();
    });
  });
}

const cliPrompt = process.argv.slice(2).join(" ").trim();
const requestedUi = (env.MH_UI ?? "").trim().toLowerCase();
const canTui = Boolean(process.stdout.isTTY && process.stdin.isTTY);
const ui = requestedUi === "repl" ? "repl" : requestedUi === "tui" ? (canTui ? "tui" : "repl") : canTui ? "tui" : "repl";

if (cliPrompt) {
  log.info(`单次执行模式：${cliPrompt}`);
  try {
    await runOnce(cliPrompt);
  } catch (error) {
    log.error(`执行失败：${(error as Error).message}`);
    agent.releasePreset();
    presets.dispose();
    process.exit(1);
  }
} else if (ui === "tui") {
  try {
    await runTui({
      agent,
      presets,
      modelLabel: selection.label,
      cwd,
      env,
    });
  } catch (error) {
    log.error(`TUI 启动失败：${(error as Error).message}`);
    log.info("已回退到传统 REPL（MH_UI=repl 可显式指定）");
    agent.setConfirm(makeConfirm());
    await repl();
  }
} else {
  await repl();
}

agent.releasePreset();
presets.dispose();
process.exit(0);
