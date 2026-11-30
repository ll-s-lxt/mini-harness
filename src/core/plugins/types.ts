import type { ToolDef } from "../agent/types.js";
import type { Env } from "../../utils/env.js";

/** 插件向 system prompt 注入的一段能力说明。 */
export interface PromptSection {
  id: string;
  title: string;
  body: string;
}

/** 插件装配时的宿主上下文（类似 DSH 的 ctx，但刻意保持最小）。 */
export interface PluginContext {
  cwd: string;
  commandTimeout: number;
  env: Env;
}

/** 插件激活后的注册产物：工具与 prompt section。 */
export interface PluginBuild {
  tools?: ToolDef[];
  promptSections?: PromptSection[];
}

/**
 * mini-harness 的插件协议。
 * 一个插件 = 一个稳定的 name + 一个 create(ctx, config) 工厂。
 * preset 只声明「要哪些 name」，不 import 具体实现，这就是 everything-is-a-plugin 的落点。
 */
export interface HarnessPlugin {
  /** preset 里引用的稳定标识 */
  name: string;
  /** 人读名称 */
  label: string;
  description: string;
  create(ctx: PluginContext, config?: Record<string, unknown>): PluginBuild | Promise<PluginBuild>;
}
