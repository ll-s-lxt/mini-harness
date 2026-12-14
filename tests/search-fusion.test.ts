import test from "node:test";
import assert from "node:assert/strict";
import {
  canonicalizeUrl,
  createSearchProvider,
  FusedSearchProvider,
  WebSearchService,
} from "../src/core/web/index.js";
import type {
  ProviderSearchResult,
  SearchRequestOptions,
  WebSearchProvider,
} from "../src/core/web/index.js";
import {
  createWebSearchTool,
  formatSearchOutput,
} from "../src/core/tools/web-search.js";

function provider(
  id: string,
  search: (query: string, opts: SearchRequestOptions) => ProviderSearchResult | Promise<ProviderSearchResult>
): WebSearchProvider {
  return { id, label: id, search: async (query, opts) => search(query, opts) };
}

const p1 = provider("p1", (query) => ({
  answer: `alpha:${query}`,
  sources: [
    { url: "https://a.example/", title: "A", snippet: "short" },
    { url: "https://b.example/path?utm_source=p1#x", title: "B1", snippet: "B from p1" },
    { url: "https://c.example/", title: "C" },
  ],
}));

const p2 = provider("p2", () => ({
  answer: "beta",
  sources: [
    { url: "https://d.example/", title: "D" },
    { url: "https://B.EXAMPLE/path", title: "B2", snippet: "B from p2 is longer" },
    { url: "https://e.example/", title: "E" },
  ],
}));

test("canonicalizeUrl：去 hash/跟踪参数、排序 query、统一大小写和尾斜杠", () => {
  assert.equal(
    canonicalizeUrl("https://Example.COM:443/path/?utm_source=x&b=2&a=1#frag"),
    "https://example.com/path/?a=1&b=2"
  );
  assert.equal(
    canonicalizeUrl("https://example.com/path/?fbclid=123&q=hello"),
    "https://example.com/path/?q=hello"
  );
  assert.equal(canonicalizeUrl("https://example.com/"), "https://example.com/");
  assert.equal(canonicalizeUrl("javascript:alert(1)"), undefined);
  assert.equal(canonicalizeUrl("not a url"), undefined);
  assert.equal(canonicalizeUrl("https://user:pass@example.com/"), undefined);
});

test("FusedSearchProvider：RRF 融合、URL 去重、来源与答案标注", async () => {
  const fused = new FusedSearchProvider(
    [
      { provider: p1, available: true },
      { provider: p2, available: true },
    ],
    { fusion: "rrf" }
  );
  assert.equal(fused.label, "Fusion(p1+p2)");
  assert.deepEqual(fused.availableProviders, ["p1", "p2"]);

  const result = await fused.search("q", { maxResults: 10, timeoutMs: 1000 });
  assert.deepEqual(
    result.sources.map((source) => source.url),
    [
      "https://b.example/path",
      "https://a.example/",
      "https://d.example/",
      "https://c.example/",
      "https://e.example/",
    ]
  );

  const b = result.sources[0];
  assert.deepEqual(b?.providers, ["p1", "p2"]);
  assert.equal(b?.title, "B1");
  assert.equal(b?.snippet, "B from p2 is longer");
  assert.deepEqual(result.providers, ["p1", "p2"]);
  assert.equal(result.truncated, undefined);
  assert.deepEqual(
    result.answers?.map((answer) => [answer.provider, answer.text]),
    [
      ["p1", "alpha:q"],
      ["p2", "beta"],
    ]
  );
});

test("FusedSearchProvider：round-robin 模式与截断", async () => {
  const fused = new FusedSearchProvider(
    [
      { provider: p1, available: true },
      { provider: p2, available: true },
    ],
    { fusion: "round-robin" }
  );
  const result = await fused.search("q", { maxResults: 4, timeoutMs: 1000 });
  assert.deepEqual(
    result.sources.map((source) => source.url),
    ["https://a.example/", "https://d.example/", "https://b.example/path", "https://c.example/"]
  );
  assert.equal(result.truncated, true);
  assert.deepEqual(result.sources[2]?.providers, ["p1", "p2"]);
});

test("FusedSearchProvider：部分 backend 失败仍返回其余结果", async () => {
  const broken = provider("broken", () => {
    throw new Error("backend down");
  });
  const fused = new FusedSearchProvider([
    { provider: p1, available: true },
    { provider: broken, available: true },
  ]);
  const result = await fused.search("q", { maxResults: 10, timeoutMs: 1000 });
  assert.equal(result.sources.length, 3);
  assert.deepEqual(result.providers, ["p1"]);
  assert.deepEqual(result.failures, [{ provider: "broken", error: "backend down" }]);
});

test("FusedSearchProvider：显式列表里的不可用 backend 作为降级信息返回", async () => {
  const fused = new FusedSearchProvider([
    { provider: p1, available: true },
    { provider: p2, available: false, reason: "缺少 KEY" },
  ]);
  const result = await fused.search("q", { maxResults: 10, timeoutMs: 1000 });
  assert.equal(result.sources.length, 3);
  assert.deepEqual(result.providers, ["p1"]);
  assert.deepEqual(result.failures, [{ provider: "p2", error: "不可用：缺少 KEY" }]);
});

test("FusedSearchProvider：全部失败 / 全部不可用都给出原因", async () => {
  const broken1 = provider("b1", () => {
    throw new Error("one");
  });
  const broken2 = provider("b2", () => {
    throw new Error("two");
  });
  const allFail = new FusedSearchProvider([
    { provider: broken1, available: true },
    { provider: broken2, available: true },
  ]);
  await assert.rejects(
    () => allFail.search("q", { maxResults: 1, timeoutMs: 1000 }),
    /所有搜索 provider 都失败.*b1: one.*b2: two/
  );

  const noneAvailable = new FusedSearchProvider([
    { provider: p1, available: false, reason: "缺少 key" },
    { provider: p2, available: false, reason: "未知 provider" },
  ]);
  await assert.rejects(
    () => noneAvailable.search("q", { maxResults: 1, timeoutMs: 1000 }),
    /没有可用的搜索 provider.*p1: 缺少 key.*p2: 未知 provider/
  );
});

test("createSearchProvider：单 provider 兼容与多 backend 自动融合", () => {
  const explicitBing = createSearchProvider({ SEARCH_PROVIDER: "bing" });
  assert.equal(explicitBing.id, "bing");
  assert.ok(!(explicitBing instanceof FusedSearchProvider));

  const defaultAuto = createSearchProvider({});
  assert.ok(defaultAuto instanceof FusedSearchProvider);
  assert.deepEqual(defaultAuto.availableProviders, ["360", "sogou", "toutiao", "bing"]);

  const explicitTavily = createSearchProvider({}, { provider: "tavily" });
  assert.equal(explicitTavily.id, "tavily");
  assert.ok(!(explicitTavily instanceof FusedSearchProvider));

  const fused = createSearchProvider(
    { TAVILY_API_KEY: "key" },
    { providers: ["bing", "tavily"], fusion: "rrf" }
  );
  assert.ok(fused instanceof FusedSearchProvider);
  assert.deepEqual(fused.availableProviders, ["bing", "tavily"]);
  assert.deepEqual(fused.unavailableProviders, []);

  const missing = createSearchProvider({}, { providers: ["bing", "tavily"] });
  assert.ok(missing instanceof FusedSearchProvider);
  assert.deepEqual(missing.availableProviders, ["bing"]);
  assert.equal(missing.unavailableProviders[0]?.id, "tavily");

  const auto = createSearchProvider({ TAVILY_API_KEY: "key" });
  assert.ok(auto instanceof FusedSearchProvider);
  assert.deepEqual(auto.availableProviders, ["tavily", "360", "sogou", "toutiao", "bing"]);

  const commaEnv = createSearchProvider({
    SEARCH_PROVIDER: "bing, tavily",
    TAVILY_API_KEY: "key",
  });
  assert.ok(commaEnv instanceof FusedSearchProvider);
  assert.deepEqual(commaEnv.availableProviders, ["bing", "tavily"]);

  const providersEnv = createSearchProvider({
    SEARCH_PROVIDERS: "bing,serper",
    SERPER_API_KEY: "key",
  });
  assert.ok(providersEnv instanceof FusedSearchProvider);
  assert.deepEqual(providersEnv.availableProviders, ["bing", "serper"]);
});

test("WebSearchService：融合结果的 provenance、失败与截断向上传递", async () => {
  const broken = provider("broken", () => {
    throw new Error("down");
  });
  const fused = new FusedSearchProvider([
    { provider: p1, available: true },
    { provider: p2, available: true },
    { provider: broken, available: true },
  ]);
  const service = new WebSearchService({ provider: fused, config: { maxResults: 10 } });
  const result = await service.search(["q"]);

  assert.deepEqual(result.providers, ["p1", "p2"]);
  assert.deepEqual(result.failures, [{ provider: "broken", error: "down" }]);
  const b = result.sources.find((source) => source.url === "https://b.example/path");
  assert.deepEqual(b?.providers, ["p1", "p2"]);
  assert.equal(result.truncated, false);

  const output = formatSearchOutput(result, 100);
  assert.match(output, /搜索后端：p1、p2/);
  assert.match(output, /\*\*p1\*\*：alpha:q/);
  assert.match(output, /来源：p1\+p2/);
  assert.match(output, /部分搜索后端失败：broken: down/);
});

test("service 合并不被 provider 自己的 truncated 提前终止", async () => {
  const truncatedProvider = provider("p", () => ({
    sources: [
      { url: "https://one.example/", title: "1" },
      { url: "https://two.example/", title: "2" },
      { url: "https://three.example/", title: "3" },
    ],
    truncated: true,
    providers: ["p"],
  }));
  const service = new WebSearchService({ provider: truncatedProvider, config: { maxResults: 10 } });
  const result = await service.search(["q"]);
  assert.deepEqual(
    result.sources.map((source) => source.url),
    ["https://one.example/", "https://two.example/", "https://three.example/"]
  );
  assert.equal(result.truncated, true);
});

test("融合结果经 web_search 工具输出", async () => {
  const fused = new FusedSearchProvider([
    { provider: p1, available: true },
    { provider: p2, available: true },
  ]);
  const service = new WebSearchService({ provider: fused, config: { maxResults: 5 } });
  const tool = createWebSearchTool({ service });
  const output = await tool.handler({ queries: ["fusion test"] });
  assert.match(output, /搜索后端：p1、p2/);
  assert.match(output, /来源：p1\+p2/);
  assert.match(output, /不可信/);
  assert.match(output, /markdown 链接/);
});
