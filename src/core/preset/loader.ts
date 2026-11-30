import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Env } from "../../utils/env.js";
import { FALLBACK_PRESET_BUNDLE } from "./builtin.js";
import type { PresetBundle, PresetDefinition } from "./types.js";

export interface LoadPresetOptions {
  cwd: string;
  env?: Env;
  /** 显式覆盖基础文件路径 */
  baseFile?: string;
  /** 显式覆盖用户覆盖文件路径；传 null 关闭 */
  overlayFile?: string | null;
}

export interface LoadPresetResult {
  bundle: PresetBundle;
  warnings: string[];
  sources: string[];
}

function asPreset(value: unknown, source: string, warnings: string[]): PresetDefinition | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    warnings.push(`${source}: preset 行不是对象，已忽略`);
    return undefined;
  }
  const record = value as Record<string, unknown>;
  if (typeof record.id !== "string" || record.id.trim() === "") {
    warnings.push(`${source}: 有 preset 缺少非空 id，已忽略`);
    return undefined;
  }
  // plugins 的结构问题交给 registry 的 entryListProblem 统一报告，
  // 这样 broken 原因和运行时校验保持一致。
  return {
    id: record.id,
    ...(typeof record.name === "string" ? { name: record.name } : {}),
    ...(typeof record.description === "string" ? { description: record.description } : {}),
    ...(typeof record.order === "number" ? { order: record.order } : {}),
    plugins: record.plugins as PresetDefinition["plugins"],
  };
}

/** 解析一个 preset bundle 的 JSON 文本；顶层结构错误直接抛。 */
export function parsePresetBundle(text: string, source: string, warnings: string[] = []): PresetBundle {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new Error(`${source} 不是合法 JSON：${(error as Error).message}`);
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error(`${source} 顶层必须是对象`);
  }
  const record = raw as Record<string, unknown>;
  if (!Array.isArray(record.presets)) {
    throw new Error(`${source} 缺少 presets 数组`);
  }
  const presets: PresetDefinition[] = [];
  for (const item of record.presets) {
    const preset = asPreset(item, source, warnings);
    if (preset) presets.push(preset);
  }
  return {
    default: typeof record.default === "string" ? record.default : presets[0]?.id ?? "",
    presets,
  };
}

/** 用户覆盖语义：同 id 整体替换 child 列表，不做插件级 merge（与 DSH 一致）。 */
export function mergePresetBundles(base: PresetBundle, overlay: PresetBundle): PresetBundle {
  const merged = new Map(base.presets.map((preset) => [preset.id, preset]));
  for (const preset of overlay.presets) merged.set(preset.id, preset);
  return {
    default: overlay.default || base.default,
    presets: [...merged.values()],
  };
}

async function readBundle(
  file: string,
  warnings: string[]
): Promise<PresetBundle | undefined> {
  if (!existsSync(file)) return undefined;
  try {
    return parsePresetBundle(await readFile(file, "utf-8"), file, warnings);
  } catch (error) {
    warnings.push(`${file}: ${(error as Error).message}，已忽略`);
    return undefined;
  }
}

/**
 * 读取基础 presets.json 与 presets.local.json，合并后返回。
 * 文件缺失/损坏只警告并回退，不影响 Agent 启动（DSH 的 broken-visible 思路）。
 */
export async function loadPresets(options: LoadPresetOptions): Promise<LoadPresetResult> {
  const warnings: string[] = [];
  const sources: string[] = [];
  const baseFile =
    options.baseFile ??
    options.env?.AGENT_PRESETS_FILE?.trim() ??
    path.resolve(options.cwd, "presets.json");
  const overlaySetting = options.overlayFile;
  const overlayFile =
    overlaySetting === null
      ? undefined
      : overlaySetting ??
        options.env?.AGENT_PRESETS_OVERLAY?.trim() ??
        path.resolve(options.cwd, "presets.local.json");

  let bundle = await readBundle(baseFile, warnings);
  if (bundle) sources.push(baseFile);
  if (!bundle) {
    bundle = FALLBACK_PRESET_BUNDLE;
    warnings.push(`未读取到 ${baseFile}，使用内置兜底 preset`);
  }

  if (overlayFile) {
    const overlay = await readBundle(overlayFile, warnings);
    if (overlay) {
      bundle = mergePresetBundles(bundle, overlay);
      sources.push(overlayFile);
    }
  }

  if (bundle.presets.length === 0) {
    warnings.push("preset 列表为空，使用内置兜底 preset");
    bundle = FALLBACK_PRESET_BUNDLE;
  }

  return { bundle, warnings, sources };
}
