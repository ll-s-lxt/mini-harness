import type { ToolDef } from "../agent/types.js";
import type { HarnessPlugin, PluginContext, PromptSection } from "../plugins/types.js";
import { entryListProblem, flattenEntries } from "./definition.js";
import type {
  PresetBinding,
  PresetBundle,
  PresetDefinition,
  PresetInspection,
  PresetRow,
  PresetTarget,
  ReloadSummary,
} from "./types.js";
import { PresetError } from "./types.js";

interface Generation {
  key: number;
  presetId: string;
  presetName: string;
  description?: string;
  revision: number;
  tools: ToolDef[];
  promptSections: PromptSection[];
  pluginNames: string[];
  users: number;
  retired: boolean;
}

interface DefinitionRecord {
  config: PresetDefinition;
  generation?: Generation;
  broken?: string;
}

export interface PresetRegistryOptions {
  plugins: Map<string, HarnessPlugin>;
  pluginContext: PluginContext;
  onWarning?: (message: string) => void;
}

function sameDefinition(left: PresetDefinition, right: PresetDefinition): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Preset registry：声明式 preset 的激活、失败可见、revision 保留与会话绑定。
 *
 * 对应 DSH 的 agent-preset-registry：
 * - definitions 一注册就 eager activate，失败只记录到 broken，不阻断启动；
 * - 每个成功激活的 definition 有一个 Generation，绑定按引用计数保留；
 * - reload 只替换 definition，旧 Generation 退役但已有 Agent 继续使用；
 * - 最后一次 release 才回收退役 revision。
 */
export class PresetRegistry {
  private readonly plugins: Map<string, HarnessPlugin>;
  private readonly pluginContext: PluginContext;
  private readonly onWarning?: (message: string) => void;
  private records = new Map<string, DefinitionRecord>();
  private generations = new Map<number, Generation>();
  private revisionSeq = 0;
  private generationSeq = 0;
  private currentDefault = "";

  constructor(options: PresetRegistryOptions) {
    this.plugins = options.plugins;
    this.pluginContext = options.pluginContext;
    this.onWarning = options.onWarning;
  }

  get defaultId(): string {
    return this.currentDefault;
  }

  get pluginNames(): string[] {
    return [...this.plugins.keys()].sort();
  }

  /** 首次装配或完整 reload。相同 definition 会复用原 revision。 */
  async load(bundle: PresetBundle): Promise<ReloadSummary> {
    const summary: ReloadSummary = {
      added: [],
      changed: [],
      removed: [],
      reused: [],
      broken: [],
      defaultId: "",
    };
    const oldRecords = this.records;
    const next = new Map<string, DefinitionRecord>();
    const seen = new Set<string>();

    for (const definition of bundle.presets) {
      const id = definition.id?.trim();
      if (!id) {
        const message = `忽略一个没有 id 的 preset：${definition.name ?? "(unnamed)"}`;
        this.warn(message);
        summary.broken.push({ id: definition.name ?? "?", reason: message });
        continue;
      }
      if (seen.has(id)) {
        const message = `preset id 重复：${id}`;
        this.warn(message);
        summary.broken.push({ id, reason: message });
        continue;
      }
      seen.add(id);

      const previous = oldRecords.get(id);
      if (previous && previous.generation && sameDefinition(previous.config, definition)) {
        next.set(id, previous);
        summary.reused.push(id);
        continue;
      }

      const record: DefinitionRecord = { config: { ...definition, id } };
      next.set(id, record);
      try {
        record.generation = await this.activate(record.config);
        (previous ? summary.changed : summary.added).push(id);
      } catch (error) {
        record.broken = errorMessage(error);
        summary.broken.push({ id, reason: record.broken });
        this.warn(`preset ${id} 激活失败（仍保留在列表中）：${record.broken}`);
        (previous ? summary.changed : summary.added).push(id);
      }

      // definition 变了或消失了，旧 revision 退役；已有 binding 继续持有它。
      if (previous?.generation) this.retire(previous.generation);
    }

    for (const [id, record] of oldRecords) {
      if (next.get(id) === record) continue;
      if (!next.has(id)) summary.removed.push(id);
      if (record.generation) this.retire(record.generation);
    }

    this.records = next;
    const requested = bundle.default?.trim() || "";
    if (requested && next.has(requested)) {
      this.currentDefault = requested;
    } else {
      const fallback = this.firstHealthyId() ?? [...next.keys()][0] ?? "";
      this.currentDefault = fallback;
      if (requested) {
        this.warn(`默认 preset ${requested} 不存在或不可用，回退到 ${fallback || "(空)"}`);
      }
    }
    summary.defaultId = this.currentDefault;
    return summary;
  }

  /** 当前 roster，包含 broken 行与 revision 信息。 */
  async list(): Promise<PresetRow[]> {
    return [...this.records.values()]
      .map((record) => {
        const generation = record.generation;
        return {
          id: record.config.id,
          ...(record.config.name !== undefined ? { name: record.config.name } : {}),
          ...(record.config.description !== undefined
            ? { description: record.config.description }
            : {}),
          ...(record.config.order !== undefined ? { order: record.config.order } : {}),
          isDefault: record.config.id === this.currentDefault,
          ...(record.broken !== undefined ? { broken: record.broken } : {}),
          ...(generation
            ? {
                revision: generation.revision,
                pluginNames: [...generation.pluginNames],
                toolNames: generation.tools.map((tool) => tool.name),
              }
            : {}),
        };
      })
      .sort(
        (left, right) =>
          (left.order ?? Number.MAX_SAFE_INTEGER) - (right.order ?? Number.MAX_SAFE_INTEGER) ||
          left.id.localeCompare(right.id)
      );
  }

  /** 当前是否有可用 preset（用于启动兜底）。 */
  firstHealthyId(): string | undefined {
    const healthy = [...this.records.values()]
      .filter((record) => record.generation && record.broken === undefined)
      .sort(
        (left, right) =>
          (left.config.order ?? Number.MAX_SAFE_INTEGER) -
            (right.config.order ?? Number.MAX_SAFE_INTEGER) ||
          left.config.id.localeCompare(right.config.id)
      );
    return healthy[0]?.config.id;
  }

  /**
   * 把一个 preset 绑定到 target。只有 blank session 允许切换。
   * 返回的 binding 是租约：target 换绑或退出时必须 release。
   */
  async select(target: PresetTarget, id = this.currentDefault): Promise<PresetBinding> {
    if (!target.presetSelectable) {
      throw new PresetError("locked", "会话已经开始，不能再切换 preset；请先 /reset", {
        agentPreset: id,
      });
    }
    const binding = this.lease(id);
    try {
      target.applyPreset(binding);
    } catch (error) {
      binding.release();
      throw error;
    }
    return binding;
  }

  /** 取得一个 revision 租约（不绑定 target），调用方负责 release。 */
  lease(id = this.currentDefault): PresetBinding {
    const record = this.records.get(id);
    if (!record) {
      throw new PresetError("not-found", `未知 preset：${id}`, {
        available: [...this.records.keys()],
      });
    }
    if (record.broken !== undefined || !record.generation) {
      throw new PresetError("invalid", `preset ${id} 不可用：${record.broken ?? "未激活"}`, {
        agentPreset: id,
      });
    }
    const generation = record.generation;
    generation.users++;
    return this.makeBinding(generation);
  }

  /** 所有仍保留的 revision（包括退役但被 Agent 持有的）。 */
  inspect(): PresetInspection[] {
    return [...this.generations.values()]
      .sort((left, right) => left.revision - right.revision)
      .map((generation) => ({
        presetId: generation.presetId,
        revision: generation.revision,
        users: generation.users,
        retired: generation.retired,
        pluginNames: [...generation.pluginNames],
        toolNames: generation.tools.map((tool) => tool.name),
      }));
  }

  /** 强制回收全部 revision；只在进程退出时调用。 */
  dispose(): void {
    for (const generation of this.generations.values()) {
      generation.retired = true;
      generation.users = 0;
    }
    this.generations.clear();
    this.records.clear();
  }

  private makeBinding(generation: Generation): PresetBinding {
    let released = false;
    return {
      presetId: generation.presetId,
      presetName: generation.presetName,
      ...(generation.description !== undefined ? { description: generation.description } : {}),
      revision: generation.revision,
      tools: [...generation.tools],
      promptSections: [...generation.promptSections],
      pluginNames: [...generation.pluginNames],
      createdAt: Date.now(),
      release: () => {
        if (released) return;
        released = true;
        generation.users--;
        this.collect(generation);
      },
    };
  }

  private retire(generation: Generation): void {
    generation.retired = true;
    this.collect(generation);
  }

  private collect(generation: Generation): void {
    if (!generation.retired || generation.users > 0) return;
    this.generations.delete(generation.key);
  }

  private warn(message: string): void {
    this.onWarning?.(message);
  }

  /** 激活一个 definition；任何一行错误都让整个 preset 进入 broken。 */
  private async activate(definition: PresetDefinition): Promise<Generation> {
    const problem = entryListProblem(definition.plugins);
    if (problem !== undefined) throw new Error(problem);

    const entries = flattenEntries(definition.plugins).filter((entry) => !entry.disabled);
    const tools: ToolDef[] = [];
    const promptSections: PromptSection[] = [];
    const pluginNames: string[] = [];
    const toolOwners = new Map<string, string>();

    for (const entry of entries) {
      const plugin = this.plugins.get(entry.name);
      if (!plugin) {
        throw new Error(
          `未知插件 ${entry.name}（行 ${entry.key}），可用插件：${this.pluginNames.join(", ")}`
        );
      }
      let build;
      try {
        build = await plugin.create(this.pluginContext, entry.config);
      } catch (error) {
        throw new Error(`插件 ${entry.name} 装配失败：${errorMessage(error)}`);
      }
      pluginNames.push(entry.name);

      for (const section of build.promptSections ?? []) {
        if (promptSections.some((existing) => existing.id === section.id)) continue;
        promptSections.push(section);
      }

      for (const tool of build.tools ?? []) {
        const owner = toolOwners.get(tool.name);
        if (owner !== undefined) {
          throw new Error(`工具 ${tool.name} 同时被插件 ${owner} 与 ${entry.name} 注册`);
        }
        toolOwners.set(tool.name, entry.name);
        tools.push(tool);
      }
    }

    const generation: Generation = {
      key: ++this.generationSeq,
      presetId: definition.id,
      presetName: definition.name ?? definition.id,
      ...(definition.description !== undefined ? { description: definition.description } : {}),
      revision: ++this.revisionSeq,
      tools,
      promptSections,
      pluginNames: [...new Set(pluginNames)],
      users: 0,
      retired: false,
    };
    this.generations.set(generation.key, generation);
    return generation;
  }
}
