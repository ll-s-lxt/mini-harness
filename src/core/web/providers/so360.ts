import * as cheerio from "cheerio";
import type { ProviderSearchResult, SearchRequestOptions, WebSearchProvider, WebSource } from "../types.js";
import { createSerialQueue, sleep } from "./queue.js";
import { webFetch } from "../http.js";

const UA_PC =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const UA_MOBILE =
  "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36";

const queue = createSerialQueue(250);

/** 从 360 的跳转链接里还原真实 URL；移动端把目标放在 u 参数里。 */
export function unwrap360Url(href: string, dataMdurl?: string): string {
  if (dataMdurl && /^https?:\/\//i.test(dataMdurl)) return dataMdurl;
  try {
    const url = new URL(href, "https://www.so.com");
    if (/\/(?:jump|link)$/i.test(url.pathname)) {
      const target = url.searchParams.get("u");
      if (target && /^https?:\/\//i.test(target)) return target;
    }
    return href;
  } catch {
    return href;
  }
}

function queryTokens(query: string): string[] {
  const tokens = new Set<string>();
  const trimmed = query.trim();
  if (trimmed.length >= 2) tokens.add(trimmed.toLowerCase());
  for (const token of trimmed.split(/[\s,，。;；:：!?！？()（）"'“”]+/)) {
    if (token.length >= 2) tokens.add(token.toLowerCase());
  }
  // 中文无空格长查询：补 2-4 字片段，用于过滤“单字字典页”这类噪声。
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

/**
 * 360 搜索（PC + 移动端）结果解析。
 * 优先使用 `data-mdurl`；移动端结果会用 `m.so.com/jump?u=...` 包裹真实 URL。
 */
export function parse360Results(
  html: string,
  maxResults: number,
  query?: string
): WebSource[] {
  const $ = cheerio.load(html);
  const sources: WebSource[] = [];
  const seen = new Set<string>();
  const tokens = query ? queryTokens(query) : [];

  $(".res-list").each((_index, element) => {
    if (sources.length >= maxResults) return;
    const block = $(element);
    const anchor = block.find("a.alink, h3.res-title a").first();
    const titleNode = block.find("h3.res-title").first();
    const title = (titleNode.length > 0 ? titleNode.text() : anchor.text())
      .replace(/\s+/g, " ")
      .trim();
    if (!title) return;

    const href = anchor.attr("href") ?? "";
    const url = unwrap360Url(href, anchor.attr("data-mdurl"));
    if (!/^https?:\/\//i.test(url) || seen.has(url)) return;
    if (/^https?:\/\/image\.so\.com\//i.test(url)) return;
    seen.add(url);

    const snippet = block
      .find(".summary, .res-desc")
      .first()
      .text()
      .replace(/\s+/g, " ")
      .trim();

    const source: WebSource = {
      url,
      title,
      ...(snippet ? { snippet } : {}),
    };
    if (tokens.length > 0 && !matchesQuery(source, tokens)) return;
    sources.push(source);
  });

  // 过滤过严时退回未过滤结果，避免整页为空。
  if (sources.length === 0 && tokens.length > 0) {
    return parse360Results(html, maxResults);
  }
  return sources;
}

async function fetchPage(
  host: string,
  ua: string,
  query: string,
  opts: SearchRequestOptions
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
  const params = new URLSearchParams({ q: query });
  try {
    const response = await webFetch(`${host}/s?${params.toString()}`, {
      headers: {
        "User-Agent": ua,
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
        Accept: "text/html,application/xhtml+xml",
        Referer: `${host}/`,
      },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`360 返回 HTTP ${response.status}`);
    return await response.text();
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error(`360 搜索超时（${opts.timeoutMs}ms）`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function fetch360(query: string, opts: SearchRequestOptions): Promise<ProviderSearchResult> {
  return queue(async () => {
    const attempts = [
      { host: "https://m.so.com", ua: UA_MOBILE },
      { host: "https://www.so.com", ua: UA_PC },
    ];
    let lastError: Error | undefined;

    for (const [index, attempt] of attempts.entries()) {
      try {
        const html = await fetchPage(attempt.host, attempt.ua, query, opts);
        if (/安全验证|访问异常|验证码/.test(html) && !/class="res-list"/.test(html)) {
          throw new Error("360 触发了验证码");
        }
        const sources = parse360Results(html, opts.maxResults, query);
        if (sources.length > 0) return { sources };
        lastError = new Error("360 没有返回可用结果");
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
      }
      if (index < attempts.length - 1) await sleep(400);
    }

    throw new Error(lastError?.message ?? "360 搜索失败");
  });
}

/** 中文长尾搜索 backend，无需 API Key；移动端/PC 互为备份。 */
export function create360Provider(): WebSearchProvider {
  return {
    id: "360",
    label: "360 搜索",
    search: fetch360,
  };
}
