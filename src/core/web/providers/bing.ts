import * as cheerio from "cheerio";
import type { ProviderSearchResult, SearchRequestOptions, WebSearchProvider, WebSource } from "../types.js";
import { webFetch } from "../http.js";

const USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

/**
 * Bing 的跳转链接形如 /ck/a?...&u=a1aHR0cHM6...，u 的值前缀 a1 后是 base64url 编码的目标 URL。
 * 普通直链原样返回。
 */
export function unwrapBingUrl(href: string): string {
  try {
    const url = new URL(href, "https://www.bing.com");
    if (url.pathname !== "/ck/a") return href;
    const raw = url.searchParams.get("u");
    if (!raw) return href;
    const payload = raw.startsWith("a1") ? raw.slice(2) : raw;
    const decoded = Buffer.from(
      payload.replace(/-/g, "+").replace(/_/g, "/"),
      "base64"
    ).toString("utf-8");
    return /^https?:\/\//i.test(decoded) ? decoded : href;
  } catch {
    return href;
  }
}

/** 把 Bing 搜索结果页解析成来源列表。单独导出，便于用离线 HTML 做测试。 */
export function parseBingResults(html: string, maxResults: number): WebSource[] {
  const $ = cheerio.load(html);
  const sources: WebSource[] = [];
  const seen = new Set<string>();

  $("li.b_algo").each((_index, element) => {
    if (sources.length >= maxResults) return;
    const block = $(element);
    const anchor = block.find("h2 a").first();
    const href = anchor.attr("href") ?? "";
    if (!href) return;
    const url = unwrapBingUrl(href);
    if (!/^https?:\/\//i.test(url) || seen.has(url)) return;
    seen.add(url);

    const title = anchor.text().replace(/\s+/g, " ").trim();
    const snippet = block
      .find(".b_caption p, .b_lineclamp2, .b_lineclamp3, .b_lineclamp4, .b_algoSlug")
      .first()
      .text()
      .replace(/\s+/g, " ")
      .trim();

    sources.push({
      url,
      ...(title ? { title } : {}),
      ...(snippet ? { snippet } : {}),
    });
  });

  return sources;
}

const BING_HOSTS = ["https://www.bing.com", "https://cn.bing.com"] as const;

async function fetchBingPage(
  host: string,
  query: string,
  opts: SearchRequestOptions
): Promise<WebSource[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
  const params = new URLSearchParams({
    q: query,
    count: String(opts.maxResults),
    setlang: "zh-CN",
    mkt: "zh-CN",
  });

  try {
    const response = await webFetch(`${host}/search?${params.toString()}`, {
      headers: {
        "User-Agent": USER_AGENT,
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
        Accept: "text/html,application/xhtml+xml",
      },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`Bing 返回 HTTP ${response.status}`);
    const html = await response.text();
    return parseBingResults(html, opts.maxResults);
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error(`Bing 搜索超时（${opts.timeoutMs}ms）`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchBing(query: string, opts: SearchRequestOptions): Promise<ProviderSearchResult> {
  let lastProblem = "";
  // Bing 偶尔返回 200 + 空页面（反爬/边缘节点抖动）。换一个域名重试一次，
  // 只在“拿到页面但没有结果”时重试，避免超时场景把耗时翻倍。
  for (const [index, host] of BING_HOSTS.entries()) {
    const sources = await fetchBingPage(host, query, opts);
    if (sources.length > 0) return { sources };
    lastProblem = `${host} 返回空结果`;
    if (index < BING_HOSTS.length - 1) {
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
  throw new Error(
    `Bing 没有返回可用结果（${lastProblem}；可能触发了反爬验证），请换个关键词或配置 TAVILY_API_KEY`
  );
}

/** 默认 provider：无需 API Key，直接解析 Bing 结果页。 */
export function createBingProvider(): WebSearchProvider {
  return {
    id: "bing",
    label: "Bing HTML",
    search: fetchBing,
  };
}
