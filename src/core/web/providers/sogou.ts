import * as cheerio from "cheerio";
import type { ProviderSearchResult, SearchRequestOptions, WebSearchProvider, WebSource } from "../types.js";
import { createSerialQueue, sleep } from "./queue.js";
import { webFetch } from "../http.js";

const USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

const queue = createSerialQueue(300);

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

function matchesQuery(source: WebSource, tokens: string[]): boolean {
  if (tokens.length === 0) return true;
  const haystack = `${source.title ?? ""} ${source.snippet ?? ""}`.toLowerCase();
  return tokens.some((token) => haystack.includes(token));
}

/** 搜狗 PC 结果解析。 */
export function parseSogouResults(
  html: string,
  maxResults: number,
  query?: string
): WebSource[] {
  const $ = cheerio.load(html);
  const sources: WebSource[] = [];
  const seen = new Set<string>();
  const tokens = query ? queryTokens(query) : [];

  $(".vrwrap, .rb").each((_index, element) => {
    if (sources.length >= maxResults) return;
    const block = $(element);
    const anchor = block.find("h3.vr-title a, .vr-title a, h3 a").first();
    const title = (anchor.text() || block.find(".vr-title").first().text())
      .replace(/\s+/g, " ")
      .trim();
    if (!title) return;

    let href = (anchor.attr("href") ?? "").trim();
    if (!href) return;
    if (href.startsWith("/link?")) href = `https://www.sogou.com${href}`;
    if (!/^https?:\/\//i.test(href) || seen.has(href)) return;
    seen.add(href);

    const snippet = block
      .find(".base-ellipsis, [class*='summary'], .text-layout, .str-text, .space-txt")
      .first()
      .text()
      .replace(/\s+/g, " ")
      .trim();

    const source: WebSource = {
      url: href,
      title,
      ...(snippet ? { snippet } : {}),
    };
    if (tokens.length > 0 && !matchesQuery(source, tokens)) return;
    sources.push(source);
  });

  if (sources.length === 0 && tokens.length > 0) {
    return parseSogouResults(html, maxResults);
  }
  return sources;
}

async function fetchSogou(query: string, opts: SearchRequestOptions): Promise<ProviderSearchResult> {
  return queue(async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
    const params = new URLSearchParams({ query });
    try {
      const response = await webFetch(`https://www.sogou.com/web?${params.toString()}`, {
        headers: {
          "User-Agent": USER_AGENT,
          "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
          Accept: "text/html,application/xhtml+xml",
          Referer: "https://www.sogou.com/",
        },
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`搜狗返回 HTTP ${response.status}`);
      const html = await response.text();
      if (/验证码|安全验证/.test(html) && !/class="vrwrap"/.test(html)) {
        // 验证码有时是一次性的，退避后再试一次。
        await sleep(600);
        const retry = await webFetch(`https://www.sogou.com/web?${params.toString()}`, {
          headers: {
            "User-Agent": USER_AGENT,
            "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
            Accept: "text/html,application/xhtml+xml",
            Referer: "https://www.sogou.com/",
          },
          signal: AbortSignal.timeout(opts.timeoutMs),
        });
        const retryHtml = await retry.text();
        const sources = parseSogouResults(retryHtml, opts.maxResults, query);
        if (sources.length > 0) return { sources };
        throw new Error("搜狗触发了验证码");
      }
      const sources = parseSogouResults(html, opts.maxResults, query);
      if (sources.length === 0) throw new Error("搜狗没有返回可用结果");
      return { sources };
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        throw new Error(`搜狗搜索超时（${opts.timeoutMs}ms）`);
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  });
}

/** 中文搜索补充 backend，无需 API Key。 */
export function createSogouProvider(): WebSearchProvider {
  return {
    id: "sogou",
    label: "搜狗搜索",
    search: fetchSogou,
  };
}
