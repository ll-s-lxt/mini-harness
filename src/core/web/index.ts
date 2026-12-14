import type { Env } from "../../utils/env.js";
import type {
  ProviderFailure,
  ProviderSearchResult,
  WebSearchConfig,
  WebSearchProvider,
  WebSearchResult,
  WebSource,
} from "./types.js";
import {
  DEFAULT_MAX_QUERIES,
  DEFAULT_MAX_RESULTS,
  DEFAULT_SUMMARY_MAX_CHARS,
  DEFAULT_TIMEOUT_MS,
} from "./types.js";
import { createBingProvider } from "./providers/bing.js";
import { createTavilyProvider } from "./providers/tavily.js";
import { createSerperProvider } from "./providers/serper.js";
import { createMockSearchProvider } from "./providers/mock.js";
import { create360Provider } from "./providers/so360.js";
import { createSogouProvider } from "./providers/sogou.js";
import { createToutiaoProvider } from "./providers/toutiao.js";
import { canonicalizeUrl, FusedSearchProvider, type ProviderSlot } from "./fusion.js";

export * from "./types.js";
export { createBingProvider, parseBingResults, unwrapBingUrl } from "./providers/bing.js";
export { createTavilyProvider } from "./providers/tavily.js";
export { createSerperProvider } from "./providers/serper.js";
export { createMockSearchProvider } from "./providers/mock.js";
export { create360Provider, parse360Results, unwrap360Url } from "./providers/so360.js";
export { createSogouProvider, parseSogouResults } from "./providers/sogou.js";
export { createToutiaoProvider, parseToutiaoResults, unwrapToutiaoUrl } from "./providers/toutiao.js";
export { EastmoneyService, selectAnnouncements } from "./eastmoney.js";
export type {
  CompanyRef,
  AnnouncementRef,
  AnnouncementDetail,
  FinancialReportProvider,
} from "./eastmoney.js";
export { FusedSearchProvider, canonicalizeUrl, DEFAULT_FUSION_K } from "./fusion.js";
export type { FusionOptions, ProviderSlot } from "./fusion.js";
export { renderHtml, tidyMarkdown, looksLikeHtml } from "./html.js";
export { extractPdfText, isPdfBytes } from "./pdf.js";
export type { PdfTextResult } from "./pdf.js";
export {
  WebFetchService,
  createHttpFetchProvider,
  createMockFetchProvider,
  parseFetchUrl,
  isPrivateIp,
} from "./fetch.js";
export type { WebFetchServiceOptions } from "./fetch.js";
export { EXTERNAL_WEB_CONTENT_NOTICE } from "./trust.js";

/** provider 缺失/未配置时保持工具可见，执行时返回可读错误（DSH 的 stable registration 思路）。 */
function createUnavailableProvider(id: string, reason: string): WebSearchProvider {
  return {
    id,
    label: id,
    async search(): Promise<ProviderSearchResult> {
      throw new Error(`搜索 provider ${id} 不可用：${reason}`);
    },
  };
}

interface BuiltProvider {
  provider: WebSearchProvider;
  available: boolean;
  reason?: string;
}

function buildProvider(id: string, env: Env): BuiltProvider {
  if (id === "mock") return { provider: createMockSearchProvider(), available: true };
  if (id === "bing") return { provider: createBingProvider(), available: true };
  if (id === "360") return { provider: create360Provider(), available: true };
  if (id === "sogou") return { provider: createSogouProvider(), available: true };
  if (id === "toutiao") return { provider: createToutiaoProvider(), available: true };
  if (id === "tavily") {
    const key = env.TAVILY_API_KEY?.trim();
    return key
      ? { provider: createTavilyProvider(key), available: true }
      : {
          provider: createUnavailableProvider("tavily", "缺少 TAVILY_API_KEY"),
          available: false,
          reason: "缺少 TAVILY_API_KEY",
        };
  }
  if (id === "serper") {
    const key = env.SERPER_API_KEY?.trim();
    return key
      ? { provider: createSerperProvider(key), available: true }
      : {
          provider: createUnavailableProvider("serper", "缺少 SERPER_API_KEY"),
          available: false,
          reason: "缺少 SERPER_API_KEY",
        };
  }
  return {
    provider: createUnavailableProvider(
      id,
      "未知 provider，可选 360 / sogou / toutiao / bing / tavily / serper / mock"
    ),
    available: false,
    reason: "未知 provider，可选 360 / sogou / toutiao / bing / tavily / serper / mock",
  };
}

function splitProviderList(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

/** auto：所有已配置的 backend（360/Bing 始终可用，付费 provider 需要 key）。 */
function autoProviderIds(env: Env): string[] {
  const ids = ["tavily", "serper", "360", "sogou", "toutiao", "bing"];
  return ids.filter(
    (id) =>
      id === "bing" ||
      id === "360" ||
      id === "sogou" ||
      id === "toutiao" ||
      (id === "tavily" && Boolean(env.TAVILY_API_KEY?.trim())) ||
      (id === "serper" && Boolean(env.SERPER_API_KEY?.trim()))
  );
}

function requestedProviderIds(env: Env, config: WebSearchConfig): string[] {
  let tokens: string[];
  if (config.providers && config.providers.length > 0) {
    tokens = config.providers.flatMap((item) => splitProviderList(item));
  } else if (config.provider) {
    tokens = splitProviderList(config.provider);
  } else if (env.SEARCH_PROVIDERS) {
    tokens = splitProviderList(env.SEARCH_PROVIDERS);
  } else {
    tokens = splitProviderList(env.SEARCH_PROVIDER);
  }

  const unique = [...new Set(tokens)];
  if (unique.length === 0 || unique.includes("auto")) return autoProviderIds(env);
  return unique;
}

/**
 * 组装搜索 provider。
 *
 * - 只选到一个 backend → 直接返回该 provider；
 * - 选到多个 → FusedSearchProvider 并发请求并做 RRF / round-robin 融合；
 * - 默认（未配置）→ auto：Bing + 所有已配置 key 的 Tavily/Serper。
 *
 * 未知 provider 或缺少 key 不阻断 preset 装配；单 provider 时执行报错，
 * 多 provider 时跳过不可用项，全部不可用才报错。
 */
export function createSearchProvider(env: Env, config: WebSearchConfig = {}): WebSearchProvider {
  const ids = requestedProviderIds(env, config);
  const built = ids.map((id) => buildProvider(id, env));

  if (built.length === 1) {
    const only = built[0] as BuiltProvider;
    return only.available
      ? only.provider
      : createUnavailableProvider(only.provider.id, only.reason ?? "不可用");
  }

  const slots: ProviderSlot[] = built.map((item) => ({
    provider: item.provider,
    available: item.available,
    ...(item.reason ? { reason: item.reason } : {}),
  }));
  return new FusedSearchProvider(slots, {
    ...(config.fusion ? { fusion: config.fusion } : {}),
    ...(config.fusionK !== undefined ? { fusionK: config.fusionK } : {}),
  });
}

export interface WebSearchServiceOptions {
  /** 直接注入 provider，测试时优先于 env 选择 */
  provider?: WebSearchProvider;
  /** preset 插件 config 里的搜索配置 */
  config?: WebSearchConfig;
  env?: Env;
}

/**
 * web 服务：多查询并发、round-robin 合并、按 URL 去重、数量截断。
 * 工具层只负责参数校验与格式化，provider 选择和合并都在这里。
 */
export class WebSearchService {
  readonly provider: WebSearchProvider;
  readonly maxResults: number;
  readonly maxQueries: number;
  readonly summaryMaxChars: number;
  readonly timeoutMs: number;

  constructor(options: WebSearchServiceOptions = {}) {
    const config = options.config ?? {};
    this.provider = options.provider ?? createSearchProvider(options.env ?? {}, config);
    this.maxResults = config.maxResults ?? DEFAULT_MAX_RESULTS;
    this.maxQueries = config.maxQueries ?? DEFAULT_MAX_QUERIES;
    this.summaryMaxChars = config.summaryMaxChars ?? DEFAULT_SUMMARY_MAX_CHARS;
    this.timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  async search(queries: string[]): Promise<WebSearchResult> {
    if (queries.length === 0) throw new Error("至少需要一个查询");
    if (queries.length > this.maxQueries) {
      throw new Error(`一次最多 ${this.maxQueries} 个查询，收到 ${queries.length} 个`);
    }

    // 任一 query 失败则整次调用失败：先等所有已启动的搜索结束，再抛第一个错误。
    const settled = await Promise.allSettled(
      queries.map((query) =>
        this.provider.search(query, {
          maxResults: this.maxResults,
          timeoutMs: this.timeoutMs,
        })
      )
    );
    const failed = settled.find(
      (item): item is PromiseRejectedResult => item.status === "rejected"
    );
    if (failed) {
      const reason = failed.reason instanceof Error ? failed.reason.message : String(failed.reason);
      throw new Error(reason);
    }

    const answers: Array<{ query: string; text: string; provider?: string }> = [];
    const perQuery: WebSource[][] = [];
    const providers = new Set<string>();
    const failures = new Map<string, ProviderFailure>();
    let truncated = false;

    for (const [index, item] of settled.entries()) {
      if (item.status !== "fulfilled") continue;
      const query = queries[index] ?? "";
      const ids =
        item.value.providers && item.value.providers.length > 0
          ? item.value.providers
          : [this.provider.id];
      for (const id of ids) providers.add(id);
      if (item.value.truncated) truncated = true;

      const provider = ids.length === 1 ? ids[0] : undefined;
      if (item.value.answer?.trim()) {
        answers.push({
          query,
          text: item.value.answer.trim(),
          ...(provider ? { provider } : {}),
        });
      }
      for (const answer of item.value.answers ?? []) {
        if (!answer.text.trim()) continue;
        const answerProvider = answer.provider ?? provider;
        answers.push({
          query,
          text: answer.text.trim(),
          ...(answerProvider ? { provider: answerProvider } : {}),
        });
      }
      for (const failure of item.value.failures ?? []) {
        failures.set(`${failure.provider}\u0000${failure.error}`, failure);
      }
      perQuery.push(item.value.sources);
    }

    // 跨 query 的 round-robin；URL 先规范化再去重，重复项只补全元数据/来源标注。
    const merged: WebSource[] = [];
    const byUrl = new Map<string, WebSource>();
    const longest = Math.max(0, ...perQuery.map((list) => list.length));
    let hitCap = false;
    for (let rank = 0; rank < longest; rank++) {
      for (const list of perQuery) {
        const source = list[rank];
        if (!source) continue;
        const url = canonicalizeUrl(source.url);
        if (!url) continue;
        const existing = byUrl.get(url);
        const sourceProviders = source.providers?.length
          ? source.providers
          : [this.provider.id];
        if (existing) {
          if (!existing.title && source.title) existing.title = source.title;
          if ((source.snippet?.length ?? 0) > (existing.snippet?.length ?? 0)) {
            existing.snippet = source.snippet;
          }
          if (!existing.publishedAt && source.publishedAt) existing.publishedAt = source.publishedAt;
          existing.providers = [...new Set([...(existing.providers ?? []), ...sourceProviders])];
          continue;
        }
        if (merged.length >= this.maxResults) {
          // 注意：provider 自己的 truncated 不能直接用来终止循环，
          // 否则融合 provider 已截断时会只剩第一条。
          hitCap = true;
          truncated = true;
          break;
        }
        const normalized: WebSource = {
          ...source,
          url,
          providers: [...new Set(sourceProviders)],
        };
        byUrl.set(url, normalized);
        merged.push(normalized);
      }
      if (hitCap) break;
    }

    return {
      queries,
      answers,
      sources: merged,
      truncated,
      providers: [...providers],
      ...(failures.size > 0 ? { failures: [...failures.values()] } : {}),
    };
  }
}
