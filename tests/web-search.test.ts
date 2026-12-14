import test from "node:test";
import assert from "node:assert/strict";
import {
  WebSearchService,
  createBingProvider,
  createMockSearchProvider,
  createSearchProvider,
  parse360Results,
  parseBingResults,
  parseSogouResults,
  parseToutiaoResults,
  unwrapToutiaoUrl,
} from "../src/core/web/index.js";
import type { WebSearchProvider } from "../src/core/web/index.js";
import {
  createWebSearchTool,
  formatSearchOutput,
  parseSearchArgs,
} from "../src/core/tools/web-search.js";

function bingFixture(): string {
  const redirect = "a1" + Buffer.from("https://example.com/redirected").toString("base64url");
  return `<!doctype html><html><body><ol id="b_results">
    <li class="b_algo">
      <h2><a href="https://example.com/a">Result A</a></h2>
      <div class="b_caption"><p>Summary A</p></div>
    </li>
    <li class="b_algo">
      <h2><a href="https://www.bing.com/ck/a?x=1&u=${redirect}">Result B</a></h2>
      <div class="b_caption"><p>Summary B</p></div>
    </li>
    <li class="b_algo">
      <h2><a href="https://example.com/a">Duplicate A</a></h2>
      <div class="b_caption"><p>Summary duplicate</p></div>
    </li>
    <li class="b_algo"><h2><a href="">Empty</a></h2></li>
  </ol></body></html>`;
}

test("Bing 解析：标题、摘要、跳转链接解码、去重与数量上限", () => {
  const parsed = parseBingResults(bingFixture(), 10);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0]?.title, "Result A");
  assert.equal(parsed[0]?.url, "https://example.com/a");
  assert.equal(parsed[0]?.snippet, "Summary A");
  assert.equal(parsed[1]?.url, "https://example.com/redirected");

  const capped = parseBingResults(bingFixture(), 1);
  assert.equal(capped.length, 1);
});

test("Bing 空结果时切换 cn.bing.com 重试一次", async () => {
  const original = globalThis.fetch;
  const calls: string[] = [];
  let attempt = 0;
  globalThis.fetch = (async (input: string | URL | Request) => {
    calls.push(String(input));
    attempt++;
    const html = attempt === 1 ? "<html><body>no results</body></html>" : bingFixture();
    return new Response(html, { status: 200 });
  }) as typeof fetch;

  try {
    const provider = createBingProvider();
    const result = await provider.search("q", { maxResults: 5, timeoutMs: 2000 });
    assert.equal(result.sources.length, 2);
    assert.equal(calls.length, 2);
    assert.match(calls[0] ?? "", /www\.bing\.com/);
    assert.match(calls[1] ?? "", /cn\.bing\.com/);
  } finally {
    globalThis.fetch = original;
  }
});

test("360 解析：data-mdurl、摘要、去重与图片过滤", () => {
  const html = `<ul class="result">
    <li class="res-list">
      <h3 class="res-title"><a href="https://www.so.com/link?m=x" data-mdurl="https://example.com/a">Result <em>A</em></a></h3>
      <p class="res-desc">Summary A</p>
    </li>
    <li class="res-list">
      <h3 class="res-title"><a href="https://www.so.com/link?m=y">Result B</a></h3>
      <p class="res-desc">Summary B</p>
    </li>
    <li class="res-list">
      <h3 class="res-title"><a href="https://example.com/a">Duplicate A</a></h3>
    </li>
    <li class="res-list">
      <h3 class="res-title"><a href="https://image.so.com/i?q=x">Images</a></h3>
    </li>
  </ul>`;
  const parsed = parse360Results(html, 10);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0]?.url, "https://example.com/a");
  assert.equal(parsed[0]?.title, "Result A");
  assert.equal(parsed[0]?.snippet, "Summary A");
  assert.equal(parsed[1]?.url, "https://www.so.com/link?m=y");
  assert.equal(parse360Results(html, 1).length, 1);
});

test("360 移动端解析：jump 链接还原、摘要与查询词过滤", () => {
  const html = `<div class="res-list">
      <a class="alink" href="https://m.so.com/jump?u=https%3A%2F%2Fexample.com%2Fm%3Fa%3D1&m=1">
        <h3 class="res-title">MINIMAX <em>中期业绩</em></h3>
        <p class="summary">上市开支 5,733 千美元</p>
      </a>
    </div>
    <div class="res-list">
      <a class="alink" href="https://m.so.com/jump?u=https%3A%2F%2Funrelated.example%2F&m=2">
        <h3 class="res-title">potentiometer</h3>
        <p class="summary">electronic component</p>
      </a>
    </div>`;
  const parsed = parse360Results(html, 10, "MINIMAX 中期业绩 上市开支");
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0]?.url, "https://example.com/m?a=1");
  assert.equal(parsed[0]?.title, "MINIMAX 中期业绩");
  assert.equal(parsed[0]?.snippet, "上市开支 5,733 千美元");

  const unfiltered = parse360Results(html, 10);
  assert.equal(unfiltered.length, 2);
});

test("搜狗解析：标题、直链、摘要与查询词过滤", () => {
  const html = `<div class="vrwrap">
      <h3 class="vr-title"><a href="https://4g.stockstar.com/detail/x">MINIMAX-W(00100.HK)：2026中期报告内容摘要</a></h3>
      <div class="base-ellipsis clamp2">MINIMAX 发布中期报告，收入增长 283.1%。</div>
    </div>
    <div class="vrwrap">
      <h3 class="vr-title"><a href="https://example.com/other">不相关内容</a></h3>
      <div class="base-ellipsis">其它内容</div>
    </div>`;
  const parsed = parseSogouResults(html, 10, "MINIMAX 中期报告");
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0]?.url, "https://4g.stockstar.com/detail/x");
  assert.match(parsed[0]?.title ?? "", /MINIMAX-W/);
  assert.match(parsed[0]?.snippet ?? "", /283\.1%/);
  assert.equal(parseSogouResults(html, 10).length, 2);
});

test("头条解析：双层跳转还原、标题/摘要与查询词过滤", () => {
  const href =
    "/search/jump?aid=1&url=" +
    encodeURIComponent(
      "https://article.zlink.toutiao.com/x?h5_url=" +
        encodeURIComponent("https://toutiao.com/group/123/")
    );
  const html = `<div class="result-content">
      <a href="${href}">MINIMAX-W 中期业绩公告</a>
      <a href="${href}">公告显示上市开支为 5,733 千美元，收入同比增长 283.1%。</a>
      <a href="https://profile.zjurl.cn/u/1">高谈阔论</a>
    </div>
    <div class="result-content">
      <a href="https://example.com/unrelated">完全不相关</a>
      <a href="https://example.com/unrelated">电子元件</a>
    </div>`;
  assert.equal(unwrapToutiaoUrl(href), "https://toutiao.com/group/123/");
  const parsed = parseToutiaoResults(html, 10, "MINIMAX 中期业绩 上市开支");
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0]?.url, "https://toutiao.com/group/123/");
  assert.match(parsed[0]?.title ?? "", /MINIMAX-W/);
  assert.match(parsed[0]?.snippet ?? "", /5,733/);
});

test("多查询并发：round-robin 合并、URL 去重、结果截断", async () => {
  const provider: WebSearchProvider = {
    id: "scripted",
    label: "scripted",
    async search(query) {
      const map: Record<string, string[]> = {
        q1: ["https://a", "https://b", "https://c"],
        q2: ["https://d", "https://b", "https://e"],
      };
      return {
        answer: `answer:${query}`,
        sources: (map[query] ?? []).map((url) => ({ url, title: `${query}:${url}` })),
      };
    },
  };

  const service = new WebSearchService({
    provider,
    config: { maxResults: 4, maxQueries: 5, timeoutMs: 1000 },
  });
  const result = await service.search(["q1", "q2"]);

  assert.deepEqual(
    result.sources.map((source) => source.url),
    ["https://a/", "https://d/", "https://b/", "https://c/"]
  );
  assert.equal(result.truncated, true);
  assert.deepEqual(
    result.answers.map((item) => item.text),
    ["answer:q1", "answer:q2"]
  );
});

test("任一查询失败则整次调用失败", async () => {
  const provider: WebSearchProvider = {
    id: "flaky",
    label: "flaky",
    async search(query) {
      if (query === "bad") throw new Error("provider exploded");
      return { sources: [{ url: `https://${query}.example` }] };
    },
  };
  const service = new WebSearchService({ provider, config: { timeoutMs: 1000 } });
  await assert.rejects(() => service.search(["ok", "bad"]), /provider exploded/);
});

test("参数校验：数组、非空、数量、去重", () => {
  assert.deepEqual(parseSearchArgs({ queries: ["  a ", "b", "a"] }, 3), ["a", "b"]);
  assert.throws(() => parseSearchArgs({}, 3), /字符串数组/);
  assert.throws(() => parseSearchArgs({ queries: [] }, 3), /至少/);
  assert.throws(() => parseSearchArgs({ queries: ["a", "b"] }, 1), /最多 1/);
  assert.throws(() => parseSearchArgs({ queries: [1] }, 3), /字符串/);
  assert.throws(() => parseSearchArgs({ queries: ["  "] }, 3), /空字符串/);
});

test("非 http(s) 来源被丢弃", async () => {
  const provider: WebSearchProvider = {
    id: "unsafe",
    label: "unsafe",
    async search() {
      return {
        sources: [
          { url: "javascript:alert(1)", title: "bad" },
          { url: "data:text/html,hi", title: "bad2" },
          { url: "https://safe.example", title: "good" },
        ],
      };
    },
  };
  const service = new WebSearchService({ provider, config: { maxResults: 10, timeoutMs: 1000 } });
  const result = await service.search(["q"]);
  assert.deepEqual(result.sources.map((source) => source.url), ["https://safe.example/"]);
});

test("摘要截断不会切开 emoji 代理对", () => {
  const text = formatSearchOutput(
    {
      queries: ["q"],
      answers: [],
      sources: [{ url: "https://example.com", title: "emoji", snippet: "🙂🙂🙂abc" }],
      truncated: false,
    },
    4
  );
  assert.match(text, /🙂🙂🙂…/);
  assert.doesNotMatch(
    text,
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
  );
});

test("格式化输出包含不可信数据告示、来源与引用要求", () => {
  const text = formatSearchOutput(
    {
      queries: ["q"],
      answers: [{ query: "q", text: "provider answer" }],
      sources: [
        { url: "https://example.com", title: "Example", snippet: "snippet text" },
        { url: "https://no-title.example/path" },
      ],
      truncated: true,
    },
    100
  );
  assert.match(text, /不可信/);
  assert.match(text, /provider answer/);
  assert.match(text, /\[Example\]\(https:\/\/example\.com\)/);
  assert.match(text, /no-title\.example/);
  assert.match(text, /markdown 链接/);
  assert.match(text, /只显示前 2 条/);
});

test("web_search 工具：mock provider 端到端，错误参数转成文本", async () => {
  const service = new WebSearchService({
    provider: createMockSearchProvider(),
    config: { maxResults: 2, maxQueries: 2, timeoutMs: 1000 },
  });
  const tool = createWebSearchTool({ service });

  const ok = await tool.handler({ queries: ["deepseek harness"] });
  assert.match(ok, /Mock result 1/);
  assert.match(ok, /example\.com/);

  const invalid = await tool.handler({ queries: [] });
  assert.match(invalid, /【错误】参数无效/);

  const tooMany = await tool.handler({ queries: ["a", "b", "c"] });
  assert.match(tooMany, /最多 2 个/);
});

test("provider 选择：mock 与缺少 key 的 tavily 保持工具可见、执行时报错", async () => {
  const mock = createSearchProvider({ SEARCH_PROVIDER: "mock" });
  assert.equal(mock.id, "mock");

  const tavily = createSearchProvider({}, { provider: "tavily" });
  assert.equal(tavily.id, "tavily");
  await assert.rejects(() => tavily.search("q", { maxResults: 1, timeoutMs: 100 }), /TAVILY_API_KEY/);

  const unknown = createSearchProvider({}, { provider: "nope" });
  assert.equal(unknown.id, "nope");
  await assert.rejects(() => unknown.search("q", { maxResults: 1, timeoutMs: 100 }), /未知 provider/);
});

test("provider 失败被工具转成结构化错误文本", async () => {
  const service = new WebSearchService({
    provider: {
      id: "broken",
      label: "broken",
      async search() {
        throw new Error("网络不可达");
      },
    },
    config: { timeoutMs: 100 },
  });
  const tool = createWebSearchTool({ service });
  const output = await tool.handler({ queries: ["q"] });
  assert.match(output, /【错误】联网搜索失败（provider=broken）/);
  assert.match(output, /网络不可达/);
});
