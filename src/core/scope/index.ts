import type { ToolDef } from "../agent/types.js";
import type { ConfirmFn } from "../agent/runtime-types.js";

/**
 * scope：工具调用的风控层。
 * 目标不是「禁止一切」，而是把不可逆操作拦下来，交给人确认。
 */

export interface ScopePolicy {
  /** 是否允许危险命令直接执行（默认 false，需人工确认或显式开启） */
  allowDangerous: boolean;
  /** 允许读写的根目录白名单，为空表示不限制 */
  allowedRoots: string[];
}

export const DEFAULT_POLICY: ScopePolicy = {
  allowDangerous: false,
  allowedRoots: [],
};

interface DangerRule {
  pattern: RegExp;
  reason: string;
}

/** 系统关键目录：删这些基本等于重装 */
const CRITICAL_ROOT = /^\/(bin|boot|etc|lib|lib64|usr|var|opt|srv|home|root|dev|proc|sys)(\/|$)/;

/** 除了 rm 组合判断外的破坏性命令 */
export const DANGER_RULES: DangerRule[] = [
  { pattern: /\bmkfs(\.\w+)?\b/, reason: "格式化文件系统" },
  { pattern: /\bdd\b[^|;]*\bof=\/dev\/(sd|nvme|vd|hd)/, reason: "直接写入磁盘设备" },
  { pattern: /\b(shutdown|reboot|halt|poweroff)\b|\binit\s+0\b/, reason: "关机/重启" },
  { pattern: /:\s*\(\s*\)\s*\{.*\}\s*;\s*:/, reason: "fork 炸弹" },
  { pattern: /\bchmod\s+(-{1,2}[a-zA-Z]+\s+)*777\s+\/(\s|$)/, reason: "把根目录权限改成 777" },
  { pattern: /\b(chown|chattr)\s+-R\b[^;]*\s\/(\s|$)/, reason: "递归修改根目录属主/属性" },
  { pattern: />\s*\/dev\/(sd|nvme|vd|hd)/, reason: "覆盖磁盘设备" },
  { pattern: /\b(curl|wget)\b[^|]*\|\s*(sudo\s+)?(ba|z)?sh\b/, reason: "下载脚本直接执行（供应链风险）" },
  { pattern: /\biptables\s+-F\b/, reason: "清空防火墙规则" },
  { pattern: /\b(userdel|passwd\s+root)\b/, reason: "删除用户/修改 root 密码" },
  { pattern: /\b(history\s+-c|shred)\b/, reason: "清除痕迹类操作" },
];

export class ScopeDenied extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ScopeDenied";
  }
}

export interface InspectResult {
  dangerous: boolean;
  reason?: string;
}

/**
 * rm 需要组合判断：只有「递归 + 强制 + 关键路径」才算危险。
 * rm -rf ./node_modules、rm -rf /tmp/xxx 属于正常操作，不应被拦。
 */
function inspectRm(command: string): InspectResult {
  for (const hit of command.matchAll(/\brm\s+((?:-{1,2}[^\s]+\s+)*)([^\s;|&]+)/g)) {
    const flags = hit[1] ?? "";
    const rawTarget = hit[2] ?? "";
    const recursive = /-{1,2}[a-zA-Z-]*r/i.test(flags) || /--recursive/.test(flags);
    const force = /-{1,2}[a-zA-Z-]*f/i.test(flags) || /--force/.test(flags);
    if (!recursive || !force) continue;

    const target = rawTarget.replace(/\/+$/, "") || "/";
    const critical =
      target === "/" ||
      target === "/*" ||
      target === "~" ||
      target === "$HOME" ||
      target === "${HOME}" ||
      CRITICAL_ROOT.test(target);

    if (critical) {
      return { dangerous: true, reason: `递归强制删除关键路径（${rawTarget}）` };
    }
  }
  return { dangerous: false };
}

/** 判断命令是否命中危险规则 */
export function inspectCommand(command: string): InspectResult {
  const rm = inspectRm(command);
  if (rm.dangerous) return rm;

  for (const rule of DANGER_RULES) {
    if (rule.pattern.test(command)) {
      return { dangerous: true, reason: rule.reason };
    }
  }
  return { dangerous: false };
}

export interface GuardContext {
  policy: ScopePolicy;
  confirm?: ConfirmFn;
}

/**
 * 工具调用前校验：
 * - 命中危险规则 → 需要人工确认（没有确认入口则直接拒绝）
 * - 路径类工具 → 校验是否在白名单内
 * 通过则返回；不通过抛 ScopeDenied，由 dispatch 捕获并回填给模型。
 */
export async function guardToolCall(
  tool: ToolDef,
  args: Record<string, unknown>,
  ctx: GuardContext
): Promise<void> {
  if (tool.name === "execute_command") {
    const command = String(args.command ?? "");
    const verdict = inspectCommand(command);
    if (verdict.dangerous) {
      if (ctx.policy.allowDangerous) return;
      if (!ctx.confirm) {
        throw new ScopeDenied(
          `命令被风控拦截（${verdict.reason}），当前没有可用的确认通道。如确需执行，请设置 AGENT_ALLOW_DANGEROUS=true 或用交互模式手动确认。`
        );
      }
      const ok = await ctx.confirm(
        `⚠️  检测到危险操作：${verdict.reason}\n    命令：${command}\n    确认执行吗？(y/N) `
      );
      if (!ok) throw new ScopeDenied(`用户拒绝执行该命令（${verdict.reason}）`);
    }
    return;
  }

  if (ctx.policy.allowedRoots.length === 0) return;

  const target = (args.path ?? args.dir) as string | undefined;
  if (!target) return;

  const abs = target.startsWith("/") ? target : `${process.cwd()}/${target}`;
  const normalized = abs.replace(/\/+/g, "/").replace(/\/$/, "");
  const allowed = ctx.policy.allowedRoots.some((root) => {
    const r = root.replace(/\/$/, "");
    return normalized === r || normalized.startsWith(`${r}/`);
  });
  if (!allowed) {
    throw new ScopeDenied(
      `路径 ${normalized} 不在允许范围内（白名单：${ctx.policy.allowedRoots.join(", ")}）`
    );
  }
}
