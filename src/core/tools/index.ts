import type { ToolDef } from "../agent/types.js";
import { createComputerTools } from "./computer.js";
import { createCrawlerTool } from "./crawler.js";

export { ToolRegistry } from "./registry.js";
export { createComputerTools } from "./computer.js";
export { createCrawlerTool } from "./crawler.js";

export interface DefaultToolsOptions {
  cwd?: string;
  commandTimeout?: number;
  /** 是否注册网页抓取工具 */
  withCrawler?: boolean;
}

/** 默认工具集：电脑操控 + 网页抓取 */
export function createDefaultTools(opts: DefaultToolsOptions = {}): ToolDef[] {
  const tools = createComputerTools({
    cwd: opts.cwd,
    commandTimeout: opts.commandTimeout,
  });
  if (opts.withCrawler !== false) {
    tools.push(createCrawlerTool());
  }
  return tools;
}
