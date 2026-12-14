import type { Env } from "../../utils/env.js";

/** 一条搜索来源。provider 只负责产出结构化字段，格式化由 model-facing 工具层负责。 */
export interface WebSource {
  url: string;
  title?: string;
  snippet?: string;
  publishedAt?: string;
  /** 融合多个 backend 时，返回过这条 URL 的 provider（按置信/顺序） */
  providers?: string[];
}

/** provider 返回的答案片段，带来源 backend 标识。 */
export interface ProviderAnswer {
  text: string;
  provider?: string;
}

/** 一个 provider 在这次调用中失败的原因。 */
export interface ProviderFailure {
  provider: string;
  error: string;
}

/** provider 单次查询的返回。answer 是可选的 provider 摘要。 */
export interface ProviderSearchResult {
  /** 兼容单 provider 的单一摘要 */
  answer?: string;
  /** 融合 provider 可以返回多条带来源的摘要 */
  answers?: ProviderAnswer[];
  sources: WebSource[];
  /** 参与本次查询的 provider（融合时使用） */
  providers?: string[];
  /** 部分 provider 失败但仍返回了结果 */
  failures?: ProviderFailure[];
  /** provider 内部已经因为数量上限截断过 */
  truncated?: boolean;
}

/** 多个 backend 结果的融合算法。 */
export type SearchFusionMode = "rrf" | "round-robin";

export interface SearchRequestOptions {
  /** 单条 query 最多取多少条来源 */
  maxResults: number;
  timeoutMs: number;
}

/**
 * 搜索 provider 协议（对应 DSH 的 ctx.web 背后的 provider seam）。
 * 工具层不关心用 Bing / Tavily / Serper，只通过这个接口执行。
 */
export interface WebSearchProvider {
  readonly id: string;
  readonly label: string;
  search(query: string, opts: SearchRequestOptions): Promise<ProviderSearchResult>;
}

/** web_fetch 的部署级配置；模型只传 url。 */
export interface WebFetchConfig {
  /** 返回给模型的正文上限（按码点计） */
  maxOutputChars?: number;
  /** 最多读取的响应体字节数 */
  maxBytes?: number;
  /** 单次抓取总超时 */
  timeoutMs?: number;
  /** 最多跟随多少次重定向 */
  maxRedirects?: number;
  /** 是否允许访问 localhost / 内网 IP，默认 false */
  allowPrivateHosts?: boolean;
}

/** 每次 fetch 传给 provider 的已解析配置。 */
export interface FetchRequestOptions {
  timeoutMs: number;
  maxBytes: number;
  maxRedirects: number;
  allowPrivateHosts: boolean;
}

/** provider 返回的原始抓取结果（已解码成文本）。 */
export interface ProviderFetchResult {
  finalUrl: string;
  status: number;
  statusText?: string;
  contentType: string;
  charset: string;
  text: string;
  /** 响应体超过 maxBytes，只读取了前一部分 */
  truncatedBytes: boolean;
  /** PDF 成功提取的页数 */
  pdfPages?: number;
  /** 超过 maxPdfPages 未读取的页数 */
  pdfSkippedPages?: number;
}

/** web_fetch 的 provider seam。 */
export interface WebFetchProvider {
  readonly id: string;
  readonly label: string;
  fetch(url: string, opts: FetchRequestOptions): Promise<ProviderFetchResult>;
}

/** service 处理后的抓取结果。 */
export interface WebFetchResult {
  url: string;
  finalUrl: string;
  status: number;
  statusText?: string;
  contentType: string;
  charset: string;
  title?: string;
  content: string;
  truncatedBytes: boolean;
  outputTruncated: boolean;
  totalContentChars: number;
  outputLimit: number;
  pdfPages?: number;
  pdfSkippedPages?: number;
}

export const DEFAULT_FETCH_MAX_OUTPUT_CHARS = 12_000;
export const DEFAULT_FETCH_MAX_BYTES = 2_000_000;
export const DEFAULT_FETCH_TIMEOUT_MS = 15_000;
export const DEFAULT_FETCH_MAX_REDIRECTS = 5;

/** preset 的插件 config 可以覆盖这些字段。 */
export interface WebSearchConfig {
  /** 单个 provider（向后兼容）；与 providers 二选一 */
  provider?: string;
  /** 多个 provider；为空或 ["auto"] 表示使用全部可用 backend */
  providers?: string[];
  /** 融合算法，默认 rrf */
  fusion?: SearchFusionMode;
  /** RRF 的 k 值，默认 60；越大越平滑 */
  fusionK?: number;
  maxResults?: number;
  maxQueries?: number;
  summaryMaxChars?: number;
  timeoutMs?: number;
}

/** 多查询合并后的结果。 */
export interface WebSearchResult {
  queries: string[];
  answers: Array<{ query: string; text: string; provider?: string }>;
  sources: WebSource[];
  truncated: boolean;
  /** 本次实际使用的 provider 列表 */
  providers?: string[];
  /** 部分 provider / query 的失败原因（有结果时仍返回） */
  failures?: ProviderFailure[];
}

export const DEFAULT_MAX_RESULTS = 10;
export const DEFAULT_MAX_QUERIES = 5;
export const DEFAULT_SUMMARY_MAX_CHARS = 600;
export const DEFAULT_TIMEOUT_MS = 15_000;

export type { Env };
