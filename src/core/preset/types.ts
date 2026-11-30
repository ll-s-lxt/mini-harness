import type { ToolDef } from "../agent/types.js";
import type { PromptSection } from "../plugins/types.js";

/**
 * preset 里的一行插件声明，直接仿照 DSH 的 Cordis entry list：
 *   { "name": "web-search", "config": { "maxResults": 8 } }
 *   { "name": "readonly", "group": true, "plugins": [...] }
 * `name` 是插件标识，`id` 只是这一行的诊断标识。
 */
export interface PluginEntry {
  id?: string;
  name: string;
  group?: boolean;
  disabled?: boolean;
  config?: Record<string, unknown>;
  plugins?: PluginEntry[];
}

/** 一个 preset 的声明。plugins 是完整子列表，user override 会整体替换。 */
export interface PresetDefinition {
  id: string;
  name?: string;
  description?: string;
  order?: number;
  plugins: PluginEntry[];
}

/** preset 文件 / 内置 bundle 的顶层结构。 */
export interface PresetBundle {
  default: string;
  presets: PresetDefinition[];
}

/** 面向 UI 的 preset 行，包含激活失败信息。 */
export interface PresetRow {
  id: string;
  name?: string;
  description?: string;
  order?: number;
  isDefault: boolean;
  broken?: string;
  revision?: number;
  pluginNames?: string[];
  toolNames?: string[];
}

/**
 * 一次绑定拿到的 revision 租约。
 * 旧 revision 即使被 reload 退役，只要还有 binding 引用就保持可用；release 后回收。
 */
export interface PresetBinding {
  presetId: string;
  presetName: string;
  description?: string;
  revision: number;
  tools: ToolDef[];
  promptSections: PromptSection[];
  pluginNames: string[];
  createdAt: number;
  release(): void;
}

/** registry 绑定的目标（Agent 实现它；registry 不依赖 Agent 具体类型）。 */
export interface PresetTarget {
  /** 会话尚未开始时才允许切换，对应 DSH 的 blank-session 检查。 */
  readonly presetSelectable: boolean;
  applyPreset(binding: PresetBinding): void;
}

export interface PresetInspection {
  presetId: string;
  revision: number;
  users: number;
  retired: boolean;
  pluginNames: string[];
  toolNames: string[];
}

export type PresetErrorCode = "not-found" | "invalid" | "locked";

export class PresetError extends Error {
  constructor(
    readonly code: PresetErrorCode,
    message: string,
    readonly details: Record<string, unknown> = {}
  ) {
    super(message);
    this.name = "PresetError";
  }
}

export interface ReloadSummary {
  added: string[];
  changed: string[];
  removed: string[];
  reused: string[];
  broken: Array<{ id: string; reason: string }>;
  defaultId: string;
}
