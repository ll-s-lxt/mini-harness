/**
 * hb-agent.ts — Harness Bench Runner 的 Headless Agent 适配层
 *
 * 职责：
 *   1. 解析 Runner 传入的固定参数： --baseurl <url> --key <key> prompt "<完整提示词>"
 *   2. 用 axios 实现 ModelProvider（axios 自动继承 HTTP_PROXY/HTTPS_PROXY/NODE_EXTRA_CA_CERTS），
 *      把模型请求发到平台下发的 baseurl，保证流量经过 Runner 的临时代理。
 *   3. 复用 mini-harness 的 Agent + preset + 工具执行这道大题。
 *   4. 采集轨迹（session history + 工具调用）写成合规 JSONL。
 *   5. 采集产物文件（write_file 写入 + 工作目录新增文件）。
 *   6. 在 stdout 输出严格 JSON： <hb_result> {...} </hb_result>，凭据脱敏，以 0 退出。
 *
 * 用法（由 Runner 调用）：
 *   dsh --baseurl "https://..." --key "xxx" prompt "完整提示词"
 */

import axios from "axios";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import type {
  Message,
  ModelResponse,
  ModelProvider,
  ToolDef,
  Usage,
} from "./src/core/agent/types.js";
import { projectMessages, projectTools } from "./src/core/agent/projection.js";
import { Agent } from "./src/core/agent/index.js";
import { createBuiltinPlugins } from "./src/core/plugins/index.js";
import {
  loadPresets,
  PresetRegistry,
} from "./src/core/preset/index.js";

// ---------------------------------------------------------------------------
// 1. 参数解析
// ---------------------------------------------------------------------------
interface CliArgs {
  baseurl: string;
  key: string;
  prompt: string;
  model?: string;
}

function parseArgs(argv: string[]): CliArgs {
  const out: Partial<CliArgs> = {};
  let i = 0;
  while (i < argv.length) {
    const a = argv[i];
    if (a === "--baseurl" || a === "--base-url") {
      out.baseurl = argv[++i];
    } else if (a === "--key" || a === "--api-key") {
      out.key = argv[++i];
    } else if (a === "--model") {
      out.model = argv[++i];
    } else if (a === "prompt") {
      // prompt 之后只接一个字符串；拼接剩余所有参数以防被 shell 拆开
      out.prompt = argv.slice(i + 1).join(" ");
      break;
    }
    i++;
  }
  if (!out.baseurl || !out.key || out.prompt === undefined) {
    throw new Error(
      `参数不完整，需要 --baseurl <url> --key <key> prompt "<提示词>"。收到: ${JSON.stringify(argv)}`
    );
  }
  return out as CliArgs;
}

// ---------------------------------------------------------------------------
// 2. 基于 axios 的 ModelProvider（关键：走代理 + 临时 CA）
// ---------------------------------------------------------------------------
function createAxiosProvider(opts: {
  baseUrl: string;
  key: string;
  model: string;
  timeout?: number;
  maxCalls?: number;
}): ModelProvider {
  const baseUrl = opts.baseUrl.replace(/\/+$/, "");
  const model = opts.model;
  const timeout = opts.timeout ?? 120_000;
  // 平台每题最多 5 次模型调用；用满配额，第 5 次强制收敛出答案，
  // 避免第 6 次触发 429 model_limit。
  const maxCalls = opts.maxCalls ?? 5;
  let callCount = 0;

  return {
    name: `hb-gateway:${model}`,
    async complete(messages: Message[], tools: ToolDef[]): Promise<ModelResponse> {
      callCount += 1;
      const isLast = callCount >= maxCalls;
      process.stderr.write(`[hb-agent] 模型调用 ${callCount}/${maxCalls}${isLast ? '（最后一次，强制收敛）' : ''}\n`);

      // 最后一次调用：去掉工具并注入收敛提示，逼模型直接输出最终答案
      const effectiveMessages: Message[] = isLast
        ? [
            ...messages,
            {
              role: "user",
              content:
                "【系统提示】这是本题最后一次模型调用，禁止再调用任何工具。" +
                "请立即基于目前已获取的全部信息，直接给出最终答案；若已生成产物文件，简述即可。",
            },
          ]
        : messages;

      const body: Record<string, unknown> = {
        model,
        messages: projectMessages(effectiveMessages),
      };
      const toolDefs = isLast ? [] : projectTools(tools);
      if (Array.isArray(toolDefs) && toolDefs.length) {
        body.tools = toolDefs;
        body.tool_choice = "auto";
      }

      const resp = await axios.post(`${baseUrl}/chat/completions`, body, {
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${opts.key}`,
        },
        timeout,
        // axios 在 Node 下自动读取 HTTP_PROXY / HTTPS_PROXY / NO_PROXY，
        // 并遵循 NODE_EXTRA_CA_CERTS（Node 的 tls 全局配置）。
        validateStatus: () => true,
      });

      if (resp.status < 200 || resp.status >= 300) {
        const text = typeof resp.data === "string" ? resp.data : JSON.stringify(resp.data);
        throw new Error(`模型网关 ${resp.status}: ${String(text).slice(0, 600)}`);
      }

      const data = resp.data as {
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
        model?: string;
      };

      // 若网关在响应里声明了实际模型名，后续沿用
      if (data.model && data.model !== model) {
        currentModel = data.model;
      }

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
    },
  };
}

// 网关可能返回真实模型名，用它更新（闭包变量）
let currentModel = "";

// ---------------------------------------------------------------------------
// 3. 轨迹 & 产物采集
// ---------------------------------------------------------------------------
interface TraceRow {
  seq: number;
  turn: number;
  time: number;
  role: string;
  content?: string;
  name?: string;
  arguments?: Record<string, unknown>;
  result?: string;
  end_time?: number;
  source?: string;
}

interface OutputFile {
  path: string;
  content: string;
}

function redact(text: string, secrets: string[]): string {
  let out = text;
  for (const s of secrets) {
    if (s && out.includes(s)) out = out.split(s).join("[REDACTED]");
  }
  // 兜底： Bearer <token> 形式
  out = out.replace(/Bearer\s+[A-Za-z0-9._\-]+/g, "Bearer [REDACTED]");
  return out;
}

function summarizeFile(file: string): string {
  try {
    const st = fs.statSync(file);
    const ext = path.extname(file).slice(1) || "file";
    const bytes = st.size;
    let preview = "";
    if (bytes <= 2 * 1024 * 1024) {
      const txt = fs.readFileSync(file, "utf-8");
      preview = txt.replace(/\s+/g, " ").trim().slice(0, 80);
    }
    return `${ext} 文件，${bytes} 字节${preview ? `，内容：${preview}` : ""}`;
  } catch {
    return "产物文件";
  }
}

// ---------------------------------------------------------------------------
// 4. 主流程
// ---------------------------------------------------------------------------
async function main(): Promise<void> {
  const startedAt = Date.now();
  const args = parseArgs(process.argv.slice(2));
  const secrets = [args.key];
  currentModel = args.model || "default";

  // 独立的运行目录：轨迹与产物都放这里，避免污染 mini-harness 源码树
  const runDir = fs.mkdtempSync(path.join(os.tmpdir(), "hb-run-"));
  const cwd = process.cwd();

  // 记录运行前 cwd 中已有的文件，用于发现新产物
  const before = new Set<string>();
  const scan = (dir: string, depth = 0) => {
    if (depth > 4) return;
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (["node_modules", ".git", ".cache", "dist", "build"].includes(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) scan(full, depth + 1);
      else before.add(full);
    }
  };
  scan(cwd);

  // 模型名探测：优先用 --model，否则从 baseurl 推断，再退回默认值
  const inferModel = (baseurl: string): string => {
    if (args.model) return args.model;
    // 常见网关把模型放在路径里，如 /v1/models/<name>/chat 或 /model/<name>/v1
    const m = baseurl.match(/\/models\/([^/]+)/i);
    return m ? decodeURIComponent(m[1]) : "default";
  };
  const model = inferModel(args.baseurl);
  currentModel = model;

  const modelProvider = createAxiosProvider({
    baseUrl: args.baseurl,
    key: args.key,
    model,
    maxCalls: 5, // 用满平台上限（第6次才429）
  });

  // 装配 Agent（复用 mini-harness 的 preset / 工具 / system prompt）
  const plugins = createBuiltinPlugins();
  const envForPreset = { ...process.env } as Record<string, string | undefined>;
  const presets = new PresetRegistry({
    plugins,
    pluginContext: {
      cwd,
      commandTimeout: 30_000,
      env: envForPreset,
    },
    onWarning: () => {},
  });
  const loaded = await loadPresets({ cwd, env: envForPreset });
  await presets.load(loaded.bundle);

  const collectedOutputs: OutputFile[] = [];
  const traceRows: TraceRow[] = [];
  let seq = 0;
  let turn = 1;

  // 检索策略：针对 WebSearch Bench 的中文长尾查询与精确事实题优化。
  // 通过 system prompt 注入，引导模型高效用满有限次数的搜索调用。
  const searchStrategy = [
    "【联网检索策略 - 必须遵守】",
    "你只有很少的模型调用次数，每次调用都要产出价值：",
    "1. 需要精确数字、日期、编号、出处、人物背景、财报/公告时，优先调用 web_research：",
    "   一次传 2-5 个不同措辞的查询，fetch_top=3，follow_pdf=1。它会搜索、融合、读取正文并自动跟进 PDF。",
    "2. 不要只靠搜索摘要回答具体事实。摘要里出现公告/报告/PDF 时读原文；",
    "   web_research 会自动跟进一个 PDF，也可以用 web_fetch 直接打开 PDF 链接。",
    "3. 中文长尾/网络用语容易被搜索引擎拆成单字：改用引号精确匹配、site: 限定",
    "   （zhihu/weibo/xiaohongshu/公司官网/交易所）、社媒/百科/新闻关键词，或英文同义查询。",
    "4. 人物/观点出处题：先从报道/社媒中找到具体人名、账号或原文标题，",
    "   再搜索“<人名> 学历/毕业院校/百科”，并读取百科/主页确认。",
    "5. 港股/A股公司的财报/公告具体数字（上市开支、营收、亏损、研发开支等）优先调用 financial_report：",
    "   company 填公司名或股票代码，query 填公告类型+科目（如“2026 中期业绩 上市开支”），它会自动打开公告 PDF。",
    "6. 页面 403/验证码/登录墙时不要立刻放弃：换搜索 backend（已自动融合）、换站点、",
    "   用搜索结果摘要、找转载/镜像/百科，继续用满剩余调用。",
    "7. 常识题有高把握可直接答；但任何具体数字/日期/编号必须有来源。",
    "8. 最终只给简洁答案 + 来源链接；数字、年份、大小写、专有名词要精确。",
  ].join("\n");

  const agent = new Agent({
    model: modelProvider,
    maxTurns: 5, // 与模型调用上限对齐，避免多余轮次
    cwd,
    policy: { allowDangerous: true, allowedRoots: [] },
    confirm: async () => true, // headless：危险命令自动放行（平台 sandbox 内运行）
    extraPrompt: searchStrategy,
    onToolCall: (name, toolArgs) => {
      traceRows.push({
        seq: seq++,
        turn,
        time: Date.now(),
        role: "assistant",
        content: "",
      });
      traceRows.push({
        seq: seq++,
        turn,
        time: Date.now(),
        role: "tool",
        name,
        arguments: redactObject(toolArgs, secrets) as Record<string, unknown>,
        result: "",
      });
      // 记录 write_file 写入的产物路径
      if (name === "write_file" && toolArgs?.path) {
        const p = String(toolArgs.path);
        const abs = path.isAbsolute(p) ? p : path.resolve(cwd, p);
        if (!collectedOutputs.find((o) => o.path === abs)) {
          collectedOutputs.push({ path: abs, content: String(toolArgs.content ?? "").slice(0, 200) || "写入的文件" });
        }
      }
    },
    onToolResult: (_name, output, _ms) => {
      // 回填最近一条 tool 记录的 result
      for (let i = traceRows.length - 1; i >= 0; i--) {
        if (traceRows[i].role === "tool" && !traceRows[i].result) {
          traceRows[i].result = redact(String(output ?? ""), secrets).slice(0, 4000);
          traceRows[i].end_time = Date.now();
          break;
        }
      }
    },
  });

  // 绑定默认 preset（standard）
  const bindId = presets.defaultId ?? presets.firstHealthyId();
  if (bindId) {
    try {
      await presets.select(agent, bindId as string);
    } catch {
      // preset 绑定失败时仍可用内置工具兜底
    }
  }

  // 原样保留提示词（含图片/附件链接）；web_fetch 工具在 Agent 需要时可自行抓取
  const finalPrompt = args.prompt;

  // 运行 Agent
  const result = await agent.chatDetailed(finalPrompt);

  // 用户消息（轨迹首行）
  traceRows.unshift({
    seq: 0,
    turn: 1,
    time: startedAt,
    role: "user",
    content: redact(finalPrompt, secrets).slice(0, 100_000),
  });
  traceRows.push({
    seq: seq++,
    turn,
    time: Date.now(),
    role: "assistant",
    content: redact(result.answer ?? "", secrets).slice(0, 100_000),
  });
  // 重新连续编号
  traceRows.forEach((r, idx) => (r.seq = idx));

  // 写轨迹文件
  const traceFile = path.join(runDir, "trace.jsonl");
  fs.writeFileSync(
    traceFile,
    traceRows.map((r) => JSON.stringify(r)).join("\n") + "\n",
    "utf-8"
  );

  // 扫描 cwd 新出现的文件作为产物补充
  const scanAfter = (dir: string, depth = 0) => {
    if (depth > 4) return;
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (["node_modules", ".git", ".cache", "dist", "build"].includes(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) scanAfter(full, depth + 1);
      else if (!before.has(full) && !collectedOutputs.find((o) => o.path === full)) {
        try {
          if (fs.statSync(full).size <= 12 * 1024 * 1024) {
            collectedOutputs.push({ path: full, content: summarizeFile(full) });
          }
        } catch {
          /* ignore */
        }
      }
    }
  };
  scanAfter(cwd);

  // 组装结果（answer 非空）
  const answer = result.answer && result.answer.trim() ? result.answer : "(无文本答案)";
  const payload = {
    answer: redact(answer, secrets).slice(0, 1024 * 1024),
    outputs: collectedOutputs.slice(0, 100),
    trace: traceFile,
  };

  agent.releasePreset();
  presets.dispose();

  // stdout 只输出标记块；诊断信息走 stderr
  process.stderr.write(
    `[hb-agent] model=${currentModel} turns=${result.stats.turns} toolCalls=${result.stats.toolCalls} outputs=${collectedOutputs.length}\n`
  );
  process.stdout.write("<hb_result>\n" + JSON.stringify(payload) + "\n</hb_result>\n");
}

function redactObject(obj: unknown, secrets: string[]): unknown {
  if (typeof obj === "string") return redact(obj, secrets);
  if (Array.isArray(obj)) return obj.map((x) => redactObject(x, secrets));
  if (obj && typeof obj === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) out[k] = redactObject(v, secrets);
    return out;
  }
  return obj;
}

main().catch((err) => {
  process.stderr.write(`[hb-agent] 执行失败: ${err instanceof Error ? err.stack : String(err)}\n`);
  process.exit(1);
});
