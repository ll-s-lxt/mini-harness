import type { PresetBundle } from "./types.js";

/**
 * presets.json 缺失时的兜底声明，保证 clone 下来就能启动。
 * 正常运行时以仓库根目录的 presets.json 为准，presets.local.json 可整体覆盖同名 preset。
 */
export const FALLBACK_PRESET_BUNDLE: PresetBundle = {
  default: "standard",
  presets: [
    {
      id: "standard",
      name: "标准助手",
      description: "命令执行 + 文件读写 + 网页搜索，适合日常运维与编码任务",
      order: 10,
      plugins: [
        { name: "shell" },
        { name: "files" },
        { name: "web" },
        { name: "web-fetch" },
        { name: "web-search", config: { maxResults: 8 } },
        { name: "web-research", config: { maxResults: 8, fetchTop: 3 } },
        { name: "financial-report" },
      ],
    },
    {
      id: "research",
      name: "联网调研",
      description: "只读文件 + 网页搜索/抓取，不执行命令，适合资料调研",
      order: 20,
      plugins: [
        { name: "files", config: { tools: ["read_file", "list_dir", "search_files"] } },
        { name: "web" },
        { name: "web-fetch" },
        { name: "web-search", config: { maxResults: 8 } },
        { name: "web-research", config: { maxResults: 8, fetchTop: 3 } },
        { name: "financial-report" },
      ],
    },
    {
      id: "search-only",
      name: "只搜索",
      description: "最小联网能力：web_search + web_fetch + 旧版抓取",
      order: 30,
      plugins: [
        { name: "web-search", config: { maxResults: 6 } },
        { name: "web" },
        { name: "web-fetch" },
        { name: "web-research", config: { maxResults: 6, fetchTop: 3 } },
        { name: "financial-report" },
      ],
    },
    {
      id: "minimal",
      name: "极简只读",
      description: "只有 read_file / list_dir，用来验证 preset 之间的工具隔离",
      order: 40,
      plugins: [{ name: "files", config: { tools: ["read_file", "list_dir"] } }],
    },
  ],
};
