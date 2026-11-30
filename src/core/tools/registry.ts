import type { ToolDef } from "../agent/types.js";

/** 工具注册表：Agent 与具体工具实现之间的唯一耦合点 */
export class ToolRegistry {
  private tools = new Map<string, ToolDef>();

  register(tool: ToolDef): this {
    if (this.tools.has(tool.name)) {
      throw new Error(`工具 ${tool.name} 已注册，请勿重复注册`);
    }
    this.tools.set(tool.name, tool);
    return this;
  }

  registerAll(tools: ToolDef[]): this {
    for (const t of tools) this.register(t);
    return this;
  }

  /** 整体替换工具集：preset 切换时使用，避免旧工具残留。 */
  replaceAll(tools: ToolDef[]): this {
    this.tools.clear();
    return this.registerAll(tools);
  }

  get(name: string): ToolDef | undefined {
    return this.tools.get(name);
  }

  has(name: string): boolean {
    return this.tools.has(name);
  }

  list(): ToolDef[] {
    return Array.from(this.tools.values());
  }

  names(): string[] {
    return this.list().map((t) => t.name);
  }

  get size(): number {
    return this.tools.size;
  }
}
