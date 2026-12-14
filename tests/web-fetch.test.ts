import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { AddressInfo } from "node:net";
import {
  WebFetchService,
  createBuiltinPlugins,
  createHttpFetchProvider,
  createMockFetchProvider,
  extractPdfText,
  isPrivateIp,
  loadPresets,
  parseFetchUrl,
  PresetRegistry,
  renderHtml,
} from "../src/core/index.js";
import type { ProviderFetchResult, WebFetchProvider } from "../src/core/index.js";
import {
  createWebFetchTool,
  formatFetchOutput,
  parseFetchArgs,
} from "../src/core/tools/web-fetch.js";

const HTML = `<!doctype html>
<html>
<head>
  <title>Demo &amp; Test</title>
  <style>.x { color: red }</style>
  <script>alert("boom")</script>
  <meta charset="utf-8">
</head>
<body>
  <nav>NAVIGATION</nav>
  <main>
    <h1>Hello <em>World</em></h1>
    <p>Intro with <strong>bold</strong>, <a href="/rel?x=1">link</a>, <code>inline()</code>.</p>
    <div style="display:none">HIDDEN</div>
    <ul>
      <li>One</li>
      <li>Two<ul><li>Nested</li></ul></li>
    </ul>
    <ol><li>First</li><li>Second</li></ol>
    <pre><code class="language-ts">const x = 1;
console.log(x);</code></pre>
    <blockquote>Quote</blockquote>
    <table>
      <thead><tr><th>Name</th><th>Value</th></tr></thead>
      <tbody><tr><td>A</td><td>1</td></tr></tbody>
    </table>
    <img src="/img.png" alt="Pic">
  </main>
  <footer>FOOTER</footer>
</body>
</html>`;

function htmlProvider(html = HTML): WebFetchProvider {
  return createMockFetchProvider({
    finalUrl: "https://example.com/final",
    status: 200,
    statusText: "OK",
    contentType: "text/html; charset=utf-8",
    charset: "utf-8",
    text: html,
    truncatedBytes: false,
  });
}

test("renderHtml：清洗脚本/隐藏/导航，保留 Markdown 结构", () => {
  const rendered = renderHtml(HTML, "https://example.com/page");
  assert.equal(rendered.title, "Demo & Test");
  const md = rendered.markdown;

  assert.match(md, /# Hello \*World\*/);
  assert.match(md, /\*\*bold\*\*/);
  assert.match(md, /\[link\]\(https:\/\/example\.com\/rel\?x=1\)/);
  assert.match(md, /`inline\(\)`/);
  assert.match(md, /- One/);
  assert.match(md, /1\. First/);
  assert.match(md, /```ts\nconst x = 1;\nconsole\.log\(x\);\n```/);
  assert.match(md, /> Quote/);
  assert.match(md, /\| Name \| Value \|/);
  assert.match(md, /\| A \| 1 \|/);
  assert.match(md, /!\[Pic\]\(https:\/\/example\.com\/img\.png\)/);

  assert.doesNotMatch(md, /alert|NAVIGATION|FOOTER|HIDDEN|color: red/);
});

test("WebFetchService：HTML→Markdown、最终 URL、非 HTML 与截断", async () => {
  const service = new WebFetchService({ provider: htmlProvider() });
  const result = await service.fetch("https://example.com/start");
  assert.equal(result.finalUrl, "https://example.com/final");
  assert.equal(result.status, 200);
  assert.equal(result.title, "Demo & Test");
  assert.match(result.content, /# Hello/);
  assert.equal(result.outputTruncated, false);

  const capped = new WebFetchService({
    provider: htmlProvider(),
    config: { maxOutputChars: 20 },
  });
  const truncated = await capped.fetch("https://example.com/");
  assert.equal(truncated.outputTruncated, true);
  assert.ok([...truncated.content].length <= 20);
  assert.match(truncated.content, /…$/);

  const plain = new WebFetchService({
    provider: createMockFetchProvider({
      finalUrl: "https://example.com/plain",
      status: 200,
      contentType: "text/plain",
      charset: "utf-8",
      text: "  hello world  ",
      truncatedBytes: true,
    }),
  });
  const text = await plain.fetch("https://example.com/plain");
  assert.equal(text.content, "hello world");
  assert.equal(text.title, undefined);
  assert.equal(text.truncatedBytes, true);

  const output = formatFetchOutput(text);
  assert.match(output, /Fetched https:\/\/example\.com\/plain \(HTTP 200\)/);
  assert.match(output, /不可信/);
  assert.match(output, /响应体超过读取上限/);
  assert.match(output, /markdown 链接/);
});

test("web_fetch 工具：参数校验、成功输出与 provider 错误", async () => {
  const service = new WebFetchService({ provider: htmlProvider() });
  const tool = createWebFetchTool({ service });

  const ok = await tool.handler({ url: "https://example.com/start" });
  assert.match(ok, /Fetched https:\/\/example\.com\/final \(HTTP 200 OK\)/);
  assert.match(ok, /HTML|text\/html/);
  assert.match(ok, /# Hello/);
  assert.match(ok, /不可信/);

  for (const args of [
    {},
    { url: "" },
    { url: "not a url" },
    { url: "ftp://example.com/file" },
    { url: "https://user:pass@example.com/" },
  ]) {
    const output = await tool.handler(args);
    assert.match(output, /【错误】参数无效/);
  }

  const broken = new WebFetchService({
    provider: {
      id: "broken",
      label: "broken",
      async fetch(): Promise<ProviderFetchResult> {
        throw new Error("network down");
      },
    },
  });
  const failed = await createWebFetchTool({ service: broken }).handler({
    url: "https://example.com/",
  });
  assert.match(failed, /【错误】抓取失败（provider=broken）/);
  assert.match(failed, /network down/);
});

test("URL 与私网地址防护", () => {
  assert.throws(() => parseFetchUrl("file:///etc/passwd"), /只支持 http\/https/);
  assert.throws(() => parseFetchUrl("https://user:pass@example.com"), /用户名\/密码/);
  assert.equal(parseFetchUrl("https://example.com").toString(), "https://example.com/");
  assert.throws(() => parseFetchArgs({ url: "javascript:alert(1)" }), /只支持 http\/https/);

  for (const ip of [
    "127.0.0.1",
    "10.1.2.3",
    "172.16.0.1",
    "192.168.1.1",
    "::1",
    "fe80::1",
    "fc00::1",
    "fec0::1",
    "::ffff:10.0.0.1",
    "::ffff:7f00:1",
  ]) {
    assert.equal(isPrivateIp(ip), true, `${ip} 应判为内网`);
  }
  for (const ip of ["8.8.8.8", "172.32.0.1", "2001:4860:4860::8888", "::ffff:8.8.8.8"]) {
    assert.equal(isPrivateIp(ip), false, `${ip} 应判为公网`);
  }
});

test("私网默认拒绝，allowPrivateHosts=true 才允许", async () => {
  const service = new WebFetchService({ provider: createHttpFetchProvider() });
  for (const url of ["http://127.0.0.1:1/", "http://localhost:1/", "http://[::1]:1/", "http://10.0.0.1/"]) {
    await assert.rejects(() => service.fetch(url), /内网|本机/);
  }
});

test("extractPdfText：从 PDF 提取文本", async () => {
  const bytes = new Uint8Array(readFileSync(path.join(process.cwd(), "tests/fixtures/dummy.pdf")));
  const result = await extractPdfText(bytes);
  assert.equal(result.pages, 1);
  assert.match(result.text, /Dummy PDF file/);
});

test("HTTP provider：真实请求、重定向、charset、二进制、PDF 与大小限制", async () => {
  const gbk = Buffer.from([0xd6, 0xd0, 0xce, 0xc4]); // “中文”的 GBK 编码
  const dummyPdf = readFileSync(path.join(process.cwd(), "tests/fixtures/dummy.pdf"));
  const server = http.createServer((req, res) => {
    if (req.url === "/redirect") {
      res.writeHead(302, { Location: "/page" });
      res.end();
      return;
    }
    if (req.url === "/loop") {
      res.writeHead(302, { Location: "/loop" });
      res.end();
      return;
    }
    if (req.url === "/bad-redirect") {
      res.writeHead(302, { Location: "file:///etc/passwd" });
      res.end();
      return;
    }
    if (req.url === "/gbk") {
      res.writeHead(200, { "Content-Type": "text/plain; charset=gbk" });
      res.end(gbk);
      return;
    }
    if (req.url === "/binary") {
      res.writeHead(200, { "Content-Type": "image/png" });
      res.end(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      return;
    }
    if (req.url === "/file.pdf") {
      res.writeHead(200, { "Content-Type": "application/pdf" });
      res.end(dummyPdf);
      return;
    }
    if (req.url === "/fake.pdf") {
      res.writeHead(200, { "Content-Type": "application/pdf" });
      res.end("<html>not a pdf</html>");
      return;
    }
    if (req.url === "/big") {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("x".repeat(4096));
      return;
    }
    if (req.url === "/slow") {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.write("partial");
      setTimeout(() => res.end("done"), 1000);
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(HTML);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;

  try {
    const service = new WebFetchService({
      provider: createHttpFetchProvider(),
      config: { allowPrivateHosts: true, timeoutMs: 5000 },
    });
    const page = await service.fetch(`${base}/redirect`);
    assert.equal(page.status, 200);
    assert.match(page.finalUrl, /\/page$/);
    assert.match(page.content, /# Hello/);

    const gbkResult = await service.fetch(`${base}/gbk`);
    assert.equal(gbkResult.charset, "gbk");
    assert.equal(gbkResult.content, "中文");

    await assert.rejects(() => service.fetch(`${base}/binary`), /不支持的内容类型/);

    const pdf = await service.fetch(`${base}/file.pdf`);
    assert.equal(pdf.pdfPages, 1);
    assert.equal(pdf.contentType, "application/pdf");
    assert.match(pdf.content, /Dummy PDF file/);
    await assert.rejects(() => service.fetch(`${base}/fake.pdf`), /不是有效的 PDF/);

    const capped = new WebFetchService({
      provider: createHttpFetchProvider(),
      config: { allowPrivateHosts: true, maxBytes: 100, timeoutMs: 5000 },
    });
    const big = await capped.fetch(`${base}/big`);
    assert.equal(big.truncatedBytes, true);

    const limited = new WebFetchService({
      provider: createHttpFetchProvider(),
      config: { allowPrivateHosts: true, maxRedirects: 1, timeoutMs: 5000 },
    });
    await assert.rejects(() => limited.fetch(`${base}/loop`), /重定向次数超过上限/);
    await assert.rejects(() => service.fetch(`${base}/bad-redirect`), /只支持 http\/https/);

    const slow = new WebFetchService({
      provider: createHttpFetchProvider(),
      config: { allowPrivateHosts: true, timeoutMs: 200 },
    });
    await assert.rejects(() => slow.fetch(`${base}/slow`), /抓取超时/);
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("presets.json：web-fetch 在预期 preset 中装配成功", async () => {
  const loaded = await loadPresets({ cwd: process.cwd(), env: {} });
  const registry = new PresetRegistry({
    plugins: createBuiltinPlugins(),
    pluginContext: { cwd: process.cwd(), commandTimeout: 1000, env: {} },
  });
  const summary = await registry.load(loaded.bundle);
  assert.deepEqual(summary.broken, []);
  const rows = await registry.list();
  const toolsFor = (id: string): string[] =>
    rows.find((row) => row.id === id)?.toolNames ?? [];
  for (const id of ["standard", "research", "search-only"]) {
    assert.ok(toolsFor(id).includes("web_fetch"), `${id} 应包含 web_fetch`);
  }
  assert.ok(!toolsFor("minimal").includes("web_fetch"));
});

test("web-fetch 插件：注册 web_fetch、校验配置", async () => {
  const plugin = createBuiltinPlugins().get("web-fetch");
  assert.ok(plugin);
  const build = await plugin.create({
    cwd: process.cwd(),
    commandTimeout: 1000,
    env: {},
  });
  assert.deepEqual(build.tools?.map((tool) => tool.name), ["web_fetch"]);
  assert.match(build.promptSections?.[0]?.body ?? "", /web_fetch/);

  assert.throws(
    () =>
      plugin.create(
        { cwd: process.cwd(), commandTimeout: 1000, env: {} },
        { allowPrivateHosts: "yes" }
      ),
    /allowPrivateHosts 必须是布尔值/
  );
});
