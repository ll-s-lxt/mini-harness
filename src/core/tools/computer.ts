import { exec } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { ToolDef } from "../agent/types.js";
import { truncate } from "../../utils/truncate.js";

export interface ComputerToolsOptions {
  /** 默认工作目录 */
  cwd?: string;
  /** 单条命令超时（毫秒） */
  commandTimeout?: number;
  /** 单次输出上限 */
  maxOutput?: number;
}

interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

function runShell(command: string, cwd: string, timeout: number): Promise<ExecResult> {
  return new Promise((resolve) => {
    exec(
      command,
      { cwd, timeout, maxBuffer: 10 * 1024 * 1024, shell: "/bin/bash" },
      (err, stdout, stderr) => {
        const timedOut = Boolean(err && (err as { killed?: boolean }).killed);
        const code = err ? ((err as any).code ?? 1) : 0;
        resolve({
          code: typeof code === "number" ? code : 1,
          stdout: stdout ?? "",
          stderr: stderr ?? "",
          timedOut,
        });
      }
    );
  });
}

/** 进程启动时刻（hb-agent 每题独立进程），用于计算任务级剩余时间预算 */
const taskStartedAt = Date.now();

/**
 * 命令模式检查：给命令中每个未显式设置超时的 curl 调用补上
 * --connect-timeout 8 -m 15，防止某个网络请求卡死直到吃满整条命令超时。
 */
function addCurlTimeouts(command: string): string {
  // 按 shell 分隔符切分（保留分隔符），逐段处理
  const parts = command.split(/(\|\||&&|[;|\n])/);
  return parts
    .map((seg) => {
      if (!/\bcurl\b/.test(seg)) return seg;
      const tokens = seg.split(/(\s+)/);
      const out: string[] = [];
      for (let i = 0; i < tokens.length; i++) {
        const tok = tokens[i];
        out.push(tok);
        if (tok === "curl") {
          const rest = tokens.slice(i + 1).join("");
          if (!/(^|\s)(-m|--max-time)\s/.test(rest) && !/--connect-timeout\s/.test(rest)) {
            out.push(" --connect-timeout 8 -m 15");
          }
        }
      }
      return out.join("");
    })
    .join("");
}

/**
 * 电脑操控工具集：命令执行 + 文件读写检索。
 * 注意：这里不做风控，风控统一在 core/scope 里，由 dispatch 层调用。
 */
export function createComputerTools(opts: ComputerToolsOptions = {}): ToolDef[] {
  const defaultCwd = opts.cwd ?? process.cwd();
  const timeout = opts.commandTimeout ?? 30_000;
  const maxOutput = opts.maxOutput ?? 6000;

  const execute_command: ToolDef = {
    name: "execute_command",
    description:
      "在服务器上执行一条 bash 命令，返回退出码与 stdout/stderr。可用于安装依赖、管理进程、查看系统状态、运行脚本等任意操作。",
    dangerous: true,
    parameters: {
      type: "object",
      properties: {
        command: { type: "string", description: "要执行的 bash 命令" },
        cwd: { type: "string", description: "可选，命令的工作目录" },
      },
      required: ["command"],
    },
    handler: async (args) => {
      const rawCommand = String(args.command ?? "").trim();
      if (!rawCommand) return "【错误】command 不能为空";
      // 方法2：命令模式检查——给无超时的 curl 补 -m 15，避免单个请求卡死 90s
      const command = addCurlTimeouts(rawCommand);
      // Harness Bench 沙箱加固：Runner 审计所有 HTTPS，联网安装软件会被判定违规并终止本题。
      // 在 Runner 代理环境下禁止包管理器安装命令；所需工具（tesseract/PIL 等）已预先装好。
      const inRunner = /runner:/i.test(process.env.HTTPS_PROXY || process.env.HTTP_PROXY || "");
      if (inRunner && /\b(apt(-get)?\s+(install|update)|aptitude\s+install|yum\s+install|dnf\s+install|apk\s+add|pip3?\s+install|npm\s+install\s+-g|gem\s+install)\b/i.test(command)) {
        return "【已拦截】当前评测沙箱禁止联网安装软件（会触发网络安全审计违规）。所需工具已预装：tesseract(含chi_sim中文)、pytesseract、Pillow、numpy。请直接使用已安装的工具完成任务，不要再尝试 apt/pip 安装。";
      }
      const cwd = (args.cwd as string) || defaultCwd;
      // 方法2：单条命令强制短超时——网络抓取类最多 30s、其他最多 60s，
      // 且不超过"任务 170s 预算 - 已耗时 - 15s 收尾余量"，避免一条命令吃满 90s。
      const TASK_BUDGET_MS = Number(process.env.HB_TASK_BUDGET_MS) || 170_000;
      const isNetCmd = /\b(curl|wget)\b/i.test(command);
      const hardCap = isNetCmd ? 30_000 : 60_000;
      const remaining = TASK_BUDGET_MS - (Date.now() - taskStartedAt);
      const effTimeout = Math.max(5_000, Math.min(timeout, hardCap, remaining - 15_000));
      const r = await runShell(command, cwd, effTimeout);

      const parts = [`【命令】${rawCommand}`, `【工作目录】${cwd}`, `【退出码】${r.code}`];
      if (r.timedOut) parts.push(`【超时】超过 ${effTimeout}ms 被终止`);
      if (r.stdout.trim()) parts.push(`【stdout】\n${r.stdout.trim()}`);
      if (r.stderr.trim()) parts.push(`【stderr】\n${r.stderr.trim()}`);
      if (!r.stdout.trim() && !r.stderr.trim()) parts.push("【输出】空");
      return truncate(parts.join("\n"), maxOutput);
    },
  };

  const read_file: ToolDef = {
    name: "read_file",
    description: "读取指定路径的文本文件，支持按行分页（offset 从 1 开始）",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "文件路径（建议绝对路径）" },
        offset: { type: "string", description: "可选，起始行号，默认 1" },
        limit: { type: "string", description: "可选，读取行数，默认 300" },
      },
      required: ["path"],
    },
    handler: async (args) => {
      const file = String(args.path ?? "");
      try {
        const raw = await fs.readFile(file, "utf-8");
        const lines = raw.split("\n");
        const offset = Math.max(1, Number.parseInt(String(args.offset ?? "1"), 10) || 1);
        const limit = Math.min(
          2000,
          Math.max(1, Number.parseInt(String(args.limit ?? "300"), 10) || 300)
        );
        const slice = lines.slice(offset - 1, offset - 1 + limit);
        const body = slice.map((l, i) => `${offset + i}: ${l}`).join("\n");
        return truncate(
          `【文件】${file}（共 ${lines.length} 行，显示 ${offset}-${offset - 1 + slice.length} 行）\n${body}`,
          maxOutput
        );
      } catch (e) {
        return `【错误】读取失败：${(e as Error).message}`;
      }
    },
  };

  const write_file: ToolDef = {
    name: "write_file",
    description: "把内容写入指定文件（覆盖写；父目录会自动创建）",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "目标文件路径" },
        content: { type: "string", description: "要写入的完整内容" },
      },
      required: ["path", "content"],
    },
    handler: async (args) => {
      const file = String(args.path ?? "");
      const content = String(args.content ?? "");
      try {
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(file, content, "utf-8");
        return `【成功】已写入 ${file}（${content.length} 字符）`;
      } catch (e) {
        return `【错误】写入失败：${(e as Error).message}`;
      }
    },
  };

  const list_dir: ToolDef = {
    name: "list_dir",
    description: "列出目录内容，标注类型与大小",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "目录路径" },
      },
      required: ["path"],
    },
    handler: async (args) => {
      const dir = String(args.path ?? ".");
      try {
        const entries = await fs.readdir(dir, { withFileTypes: true });
        const rows = await Promise.all(
          entries.map(async (e) => {
            if (e.isDirectory()) return `${e.name}/  [目录]`;
            let size = "";
            try {
              const st = await fs.stat(path.join(dir, e.name));
              size = `  ${st.size}B`;
            } catch {
              /* 符号链接失效等，忽略 */
            }
            return `${e.name}  [文件]${size}`;
          })
        );
        return truncate(`【目录】${dir}（${entries.length} 项）\n${rows.join("\n")}`, maxOutput);
      } catch (e) {
        return `【错误】${(e as Error).message}`;
      }
    },
  };

  const search_files: ToolDef = {
    name: "search_files",
    description:
      "递归搜索目录：可按文件名关键字或文件内容关键字匹配（最多 5 层，自动跳过 node_modules/.git 等）",
    parameters: {
      type: "object",
      properties: {
        dir: { type: "string", description: "搜索起始目录" },
        name: { type: "string", description: "可选，文件名包含的关键字" },
        content: { type: "string", description: "可选，文件内容包含的关键字" },
      },
      required: ["dir"],
    },
    handler: async (args) => {
      const dir = String(args.dir ?? ".");
      const nameKw = args.name ? String(args.name) : undefined;
      const contentKw = args.content ? String(args.content) : undefined;
      if (!nameKw && !contentKw) return "【错误】name 与 content 至少提供一个";

      const SKIP = new Set(["node_modules", ".git", "dist", "build", ".cache", ".venv"]);
      const hits: string[] = [];

      async function walk(current: string, depth: number): Promise<void> {
        if (depth > 5 || hits.length >= 50) return;
        let entries;
        try {
          entries = await fs.readdir(current, { withFileTypes: true });
        } catch {
          return;
        }
        for (const e of entries) {
          if (hits.length >= 50) return;
          if (SKIP.has(e.name)) continue;
          const full = path.join(current, e.name);
          if (e.isDirectory()) {
            await walk(full, depth + 1);
            continue;
          }
          if (nameKw && !e.name.includes(nameKw)) continue;
          if (contentKw) {
            try {
              const st = await fs.stat(full);
              if (st.size > 1024 * 1024) continue;
              const text = await fs.readFile(full, "utf-8");
              const idx = text.split("\n").findIndex((l) => l.includes(contentKw));
              if (idx === -1) continue;
              hits.push(`${full}:${idx + 1}`);
            } catch {
              continue;
            }
          } else {
            hits.push(full);
          }
        }
      }

      await walk(dir, 0);
      return truncate(
        hits.length
          ? `【搜索结果】${hits.length} 条（目录：${dir}）\n${hits.join("\n")}`
          : `【搜索结果】无匹配（目录：${dir}）`,
        maxOutput
      );
    },
  };

  return [execute_command, read_file, write_file, list_dir, search_files];
}
