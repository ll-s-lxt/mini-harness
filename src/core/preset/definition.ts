import type { PluginEntry } from "./types.js";

/**
 * 校验一个 entry list（含嵌套 group）。返回第一个问题，或 undefined。
 * 这是 DSH `entryListProblem` 的精简移植：只做结构校验，插件自己的 config 由插件校验。
 */
export function entryListProblem(rows: unknown, at = ""): string | undefined {
  if (!Array.isArray(rows)) {
    return at === ""
      ? "plugins 必须是顶层插件行数组"
      : `group ${at} 的 plugins 必须是数组`;
  }
  for (const [index, row] of rows.entries()) {
    const label = at === "" ? `第 ${index + 1} 行` : `${at} 的第 ${index + 1} 行`;
    if (typeof row !== "object" || row === null || Array.isArray(row)) {
      return `${label} 不是插件行（需要带 name 的对象）`;
    }
    const entry = row as Partial<PluginEntry>;
    if (typeof entry.name !== "string" || entry.name.trim() === "") {
      return `${label} 缺少非空的 name`;
    }
    if (entry.id !== undefined && typeof entry.id !== "string") {
      return `${label} 的 id 必须是字符串`;
    }
    if (entry.disabled !== undefined && typeof entry.disabled !== "boolean") {
      return `${label} 的 disabled 必须是布尔值（当前版本不支持表达式）`;
    }
    if (entry.group === true) {
      const nested = entryListProblem(entry.plugins, entry.id ?? entry.name);
      if (nested !== undefined) return nested;
      continue;
    }
    if (entry.group !== undefined && entry.group !== false) {
      return `${label} 的 group 必须是布尔值`;
    }
    if (
      entry.config !== undefined &&
      (typeof entry.config !== "object" || entry.config === null || Array.isArray(entry.config))
    ) {
      return `${label} 的 config 必须是对象`;
    }
  }
  return undefined;
}

export interface FlatEntry {
  /** 稳定的诊断键，例如 web-search 或 io/read */
  key: string;
  name: string;
  config?: Record<string, unknown>;
  /** group 被禁用时，其下所有行都视为禁用 */
  disabled: boolean;
  depth: number;
}

/** 把嵌套 group 展开成按声明顺序排列的叶子插件行。 */
export function flattenEntries(rows: PluginEntry[], prefix = "", depth = 0): FlatEntry[] {
  const result: FlatEntry[] = [];
  for (const row of rows) {
    const key = `${prefix}${row.id ?? row.name}`;
    if (row.group === true) {
      result.push(
        ...flattenEntries(row.plugins ?? [], `${key}/`, depth + 1).map((entry) => ({
          ...entry,
          disabled: entry.disabled || row.disabled === true,
        }))
      );
      continue;
    }
    result.push({
      key,
      name: row.name,
      ...(row.config !== undefined ? { config: row.config } : {}),
      disabled: row.disabled === true,
      depth,
    });
  }
  return result;
}
