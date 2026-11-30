import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

export type Env = Record<string, string | undefined>;

/**
 * 读取 .env（不引入 dotenv 依赖）。
 * 已存在的进程环境变量优先，不会被 .env 覆盖。
 */
export function loadEnvFile(file = path.resolve(process.cwd(), ".env")): Env {
  const env: Env = { ...process.env };
  if (!existsSync(file)) return env;

  for (const rawLine of readFileSync(file, "utf-8").split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const idx = line.indexOf("=");
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim();
    let value = line.slice(idx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (env[key] === undefined || env[key] === "") env[key] = value;
  }
  return env;
}

export function envInt(env: Env, key: string, fallback: number): number {
  const n = Number.parseInt(env[key] ?? "", 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function envBool(env: Env, key: string, fallback = false): boolean {
  const v = (env[key] ?? "").toLowerCase();
  if (["1", "true", "yes", "on"].includes(v)) return true;
  if (["0", "false", "no", "off"].includes(v)) return false;
  return fallback;
}
