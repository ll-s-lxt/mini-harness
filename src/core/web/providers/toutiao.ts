import * as cheerio from "cheerio";
import type { ProviderSearchResult, SearchRequestOptions, WebSearchProvider, WebSource } from "../types.js";
import { createSerialQueue, sleep } from "./queue.js";
import { webFetch } from "../http.js";

const USER_AGENT =
  "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36";

const queue = createSerialQueue(350);

function queryTokens(query: string): string[] {
  const tokens = new Set<string>();
  const trimmed = query.trim();
  if (trimmed.length >= 2) tokens.add(trimmed.toLowerCase());
  for (const token of trimmed.split(/[\s,，。;；:：!?！？()（）"'“”]+/)) {
    if (token.length >= 2) tokens.add(token.toLowerCase());
  }
  if (!/\s/.test(trimmed) && /[一-鿿]/.test(trimmed)) {
    const chars = [...trimmed];
    for (let size = 2; size <= Math.min(4, chars.length); size++) {
      for (let index = 0; index + size <= chars.length && tokens.size < 24; index++) {
        tokens.add(chars.slice(index, index + size).join("").toLowerCase());
      }
    }
  }
  return [...tokens];
}

/** 头条的跳转链接可能套两层：/search/jump?url=... -> article.zlink...?h5_url=... */
export function unwrapToutiaoUrl(href: string): string | undefined {
  try {
    const url = new URL(href, "https://m.toutiao.com");
    const wrapped = url.searchParams.get("url");
    if (!wrapped) return /^https?:\/\//i.test(href) ? href : undefined;
    let target = wrapped;
    try {
      const inner = new URL(wrapped);
      const h5 = inner.searchParams.get("h5_url");
      if (h5 && /^https?:\/\//i.test(h5)) target = h5;
    } catch {
      // 保持 target 为已解码的 wrapped URL
    }
    return /^https?:\/\//i.test(target) ? target : undefined;
  } catch {
    return undefined;
  }
}

/** 头条搜索结果解析。标题/摘要在同一卡片的多个 <a> 文本里。 */
export function parseToutiaoResults(
  html: string,
  maxResults: number,
  query?: string
): WebSource[] {
  const $ = cheerio.load(html);
  const sources: WebSource[] = [];
  const seen = new Set<string>();
  const tokens = query ? queryTokens(query) : [];

  $(".result-content").each((_index, element) => {
    if (sources.length >= maxResults) return;
    const block = $(element);
    const anchors = block
      .find("a")
      .toArray()
      .map((node) => ({
        text: $(node).text().replace(/\s+/g, " ").trim(),
        href: $(node).attr("href") ?? "",
      }))
      .filter((anchor) => anchor.text.length > 0);

    const titleAnchor = anchors.find(
      (anchor) =>
        anchor.text.length >= 6 &&
        !/^\d{1,2}月\d{1,2}日$/.test(anchor.text) &&
        anchor.text !== "全文..." &&
        !/^[^\s]+(?:网|新闻|日报|证券|雪球|散户)$/.test(anchor.text)
    );
    if (!titleAnchor) return;
    const url = unwrapToutiaoUrl(titleAnchor.href);
    if (!url || seen.has(url)) return;

    const fullText = block.text().replace(/\s+/g, " ").trim();
    const title = titleAnchor.text.slice(0, 160);
    let snippet = anchors
      .slice(anchors.indexOf(titleAnchor) + 1)
      .map((anchor) => anchor.text)
      .find((text) => text.length > 20) ?? fullText;
    if (snippet.startsWith(title)) snippet = snippet.slice(title.length).trim();
    snippet = snippet.slice(0, 400).trim();

    const source: WebSource = {
      url,
      title,
      ...(snippet ? { snippet } : {}),
    };
    if (tokens.length > 0) {
      const haystack = `${source.title} ${source.snippet ?? ""}`.toLowerCase();
      if (!tokens.some((token) => haystack.includes(token))) return;
    }
    seen.add(url);
    sources.push(source);
  });

  if (sources.length === 0 && tokens.length > 0) {
    return parseToutiaoResults(html, maxResults);
  }
  return sources;
}

async function fetchToutiao(query: string, opts: SearchRequestOptions): Promise<ProviderSearchResult> {
  return queue(async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
    const url = `https://m.toutiao.com/search?keyword=${encodeURIComponent(query)}`;
    try {
      const response = await webFetch(url, {
        headers: {
          "User-Agent": USER_AGENT,
          "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
          Accept: "text/html,application/xhtml+xml",
          Referer: "https://m.toutiao.com/",
        },
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`头条返回 HTTP ${response.status}`);
      const html = await response.text();
      const sources = parseToutiaoResults(html, opts.maxResults, query);
      if (sources.length > 0) return { sources };

      // 空结果时退避重试一次。
      await sleep(500);
      const retry = await webFetch(url, {
        headers: {
          "User-Agent": USER_AGENT,
          "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
          Referer: "https://m.toutiao.com/",
        },
        signal: AbortSignal.timeout(opts.timeoutMs),
      });
      const retrySources = parseToutiaoResults(await retry.text(), opts.maxResults, query);
      if (retrySources.length > 0) return { sources: retrySources };
      throw new Error("头条没有返回可用结果");
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        throw new Error(`头条搜索超时（${opts.timeoutMs}ms）`);
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  });
}

/** 中文资讯/社媒覆盖面较好的补充 backend，无需 API Key。 */
export function createToutiaoProvider(): WebSearchProvider {
  return {
    id: "toutiao",
    label: "头条搜索",
    search: fetchToutiao,
  };
}
