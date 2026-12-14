import test from "node:test";
import assert from "node:assert/strict";
import {
  buildExcerpt,
  createWebResearchTool,
  extractPdfLinks,
  selectSourcesForFetch,
  WebFetchService,
  WebSearchService,
} from "../src/core/index.js";
import type {
  ProviderFetchResult,
  ProviderSearchResult,
  SearchRequestOptions,
  WebSearchProvider,
  WebSource,
} from "../src/core/index.js";
import { createBuiltinPlugins } from "../src/core/index.js";

function searchProvider(sources: WebSource[]): WebSearchProvider {
  return {
    id: "test-search",
    label: "test",
    async search(): Promise<ProviderSearchResult> {
      return { sources };
    },
  };
}

function fetchFor(texts: Record<string, string | Error>): WebFetchService {
  return new WebFetchService({
    provider: {
      id: "test-fetch",
      label: "test",
      async fetch(url: string): Promise<ProviderFetchResult> {
        const value = texts[url];
        if (value instanceof Error) throw value;
        return {
          finalUrl: url,
          status: 200,
          contentType: "text/plain",
          charset: "utf-8",
          text: value ?? "empty",
          truncatedBytes: false,
        };
      },
    },
  });
}

test("selectSourcesForFetch：优先不同域名，再按顺序补足", () => {
  const sources: WebSource[] = [
    { url: "https://a.example/1" },
    { url: "https://a.example/2" },
    { url: "https://b.example/1" },
    { url: "https://c.example/1" },
  ];
  assert.deepEqual(
    selectSourcesForFetch(sources, 3).map((source) => source.url),
    ["https://a.example/1", "https://b.example/1", "https://c.example/1"]
  );
  assert.deepEqual(
    selectSourcesForFetch(sources, 4).map((source) => source.url),
    ["https://a.example/1", "https://b.example/1", "https://c.example/1", "https://a.example/2"]
  );
  assert.deepEqual(selectSourcesForFetch(sources, 0), []);
});

test("selectSourcesForFetch：查询相关性/文档线索优先，并过滤无关页", () => {
  const sources: WebSource[] = [
    { url: "https://a.example/home", title: "MiniMax 官网", snippet: "通用公司介绍" },
    { url: "https://b.example/report.pdf", title: "MINIMAX 2026 中期报告", snippet: "上市开支与业绩" },
    { url: "https://c.example/noise", title: "电子元件", snippet: "potentiometer" },
  ];
  assert.deepEqual(
    selectSourcesForFetch(sources, 2, ["MINIMAX 中期报告 上市开支"]).map((source) => source.url),
    ["https://b.example/report.pdf", "https://a.example/home"]
  );
});

test("buildExcerpt：命中查询词的窗口优先于开头，并支持简繁互配", () => {
  const noise = "无关内容。".repeat(500);
  const text = `${noise}\n\n本季度上市开支为 1,234,000 美元，同比增长 20%。\n\n${noise}`;
  const excerpt = buildExcerpt(text, ["上市开支"], 300);
  assert.match(excerpt, /上市开支为 1,234,000 美元/);
  assert.ok([...excerpt].length <= 302);

  const traditional = `${noise}\n\n上市開支 5,733 2,943（千美元）。\n\n${noise}`;
  assert.match(buildExcerpt(traditional, ["上市开支"], 300), /上市開支 5,733/);

  const noHit = buildExcerpt("开头内容\n" + noise, ["完全不存在"], 50);
  assert.match(noHit, /^开头内容/);
});

test("extractPdfLinks：只保留 PDF 链接并去重", () => {
  const content = [
    "[摘要](https://a.example/page)",
    "[下载附件](https://files.example/report.pdf)",
    "[公告原文](https://files.example/report.pdf)",
    "[另一个](https://files.example/other.PDF?x=1)",
  ].join("\n");
  assert.deepEqual(extractPdfLinks(content), [
    { url: "https://files.example/report.pdf", text: "下载附件" },
    { url: "https://files.example/other.PDF?x=1", text: "另一个" },
  ]);
});

test("web_research：自动跟进页面里的 PDF 原文", async () => {
  const search = new WebSearchService({
    provider: searchProvider([
      {
        url: "https://news.example/summary",
        title: "财报摘要",
      },
    ]),
    config: { maxResults: 5, timeoutMs: 1000 },
  });
  const fetch = fetchFor({
    "https://news.example/summary":
      "摘要页正文。\n\n[下载附件](https://files.example/report.pdf)\n",
    "https://files.example/report.pdf": "公告原文：上市开支为 5,733 千美元。",
  });
  const tool = createWebResearchTool({
    search,
    fetch,
    defaultFetchTop: 2,
    defaultFollowPdf: 1,
    excerptChars: 400,
  });
  const output = await tool.handler({ queries: ["上市开支"] });
  assert.match(output, /页面内 PDF 链接/);
  assert.match(output, /https:\/\/files\.example\/report\.pdf/);
  assert.match(output, /上市开支为 5,733 千美元/);

  const noFollow = await tool.handler({ queries: ["上市开支"], follow_pdf: 0 });
  assert.doesNotMatch(noFollow, /上市开支为 5,733 千美元/);
});

test("web_research：搜索 + 正文摘录 + 抓取失败降级", async () => {
  const sources: WebSource[] = [
    { url: "https://a.example/page", title: "A", snippet: "A snippet" },
    { url: "https://a.example/page2", title: "A2" },
    { url: "https://b.example/page", title: "B" },
    { url: "https://c.example/page", title: "C" },
  ];
  const search = new WebSearchService({
    provider: searchProvider(sources),
    config: { maxResults: 10, timeoutMs: 1000 },
  });
  const fetch = fetchFor({
    "https://a.example/page": "无关。".repeat(400) + "官方公告显示上市开支为 987,654 美元。",
    "https://b.example/page": "页面 B 的正文",
    "https://c.example/page": new Error("HTTP 403"),
  });
  const tool = createWebResearchTool({
    search,
    fetch,
    defaultFetchTop: 2,
    maxFetchTop: 3,
    excerptChars: 400,
  });

  const output = await tool.handler({ queries: ["测试问题", "上市开支"] });
  assert.match(output, /来源：/);
  assert.match(output, /## 页面正文摘录/);
  assert.match(output, /A snippet/);
  assert.match(output, /上市开支为 987,654 美元/);
  // 默认只读前 2 个（a、b），不该读 c
  assert.doesNotMatch(output, /HTTP 403/);

  const withFailure = await tool.handler({ queries: ["测试问题"], fetch_top: 3 });
  assert.match(withFailure, /HTTP 403/);
  assert.match(withFailure, /读取失败/);

  const noFetch = await tool.handler({ queries: ["测试问题"], fetch_top: 0 });
  assert.doesNotMatch(noFetch, /## 页面正文摘录/);
  assert.match(noFetch, /来源：/);

  const invalid = await tool.handler({ queries: ["测试问题"], fetch_top: -1 });
  assert.match(invalid, /【错误】参数无效/);
});

test("web-research 插件与 preset 装配", async () => {
  const plugin = createBuiltinPlugins().get("web-research");
  assert.ok(plugin);
  const build = await plugin.create({
    cwd: process.cwd(),
    commandTimeout: 1000,
    env: { SEARCH_PROVIDER: "mock" },
  });
  assert.deepEqual(build.tools?.map((tool) => tool.name), ["web_research"]);
  assert.match(build.promptSections?.[0]?.body ?? "", /web_research/);

  const { loadPresets, PresetRegistry } = await import("../src/core/index.js");
  const loaded = await loadPresets({ cwd: process.cwd(), env: {} });
  const registry = new PresetRegistry({
    plugins: createBuiltinPlugins(),
    pluginContext: { cwd: process.cwd(), commandTimeout: 1000, env: {} },
  });
  const summary = await registry.load(loaded.bundle);
  assert.deepEqual(summary.broken, []);
  const rows = await registry.list();
  for (const id of ["standard", "research", "search-only"]) {
    assert.ok(rows.find((row) => row.id === id)?.toolNames?.includes("web_research"), `${id} 缺少 web_research`);
  }
});
