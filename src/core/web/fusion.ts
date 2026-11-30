import type {
  ProviderAnswer,
  ProviderFailure,
  ProviderSearchResult,
  SearchFusionMode,
  SearchRequestOptions,
  WebSearchProvider,
  WebSource,
} from "./types.js";

export const DEFAULT_FUSION_K = 60;

/** 一个候选 backend 及其配置状态。 */
export interface ProviderSlot {
  provider: WebSearchProvider;
  available: boolean;
  /** 不可用原因（缺 key、未知 provider 等） */
  reason?: string;
}

export interface FusionOptions {
  fusion?: SearchFusionMode;
  fusionK?: number;
}

const TRACKING_PARAMS = new Set([
  "fbclid",
  "gclid",
  "dclid",
  "msclkid",
  "yclid",
  "mc_cid",
  "mc_eid",
  "_hsenc",
  "_hsmi",
  "igshid",
  "spm",
  "scm",
  "share_source",
  "share_medium",
]);

function isTrackingParam(name: string): boolean {
  const lower = name.toLowerCase();
  return lower.startsWith("utm_") || TRACKING_PARAMS.has(lower);
}

/**
 * URL 去重键：去掉 hash 和跟踪参数、排序 query、去掉非根路径末尾斜杠。
 * 不同 backend 对同一页面的 URL 常有细微差异，先规范化再融合。
 */
export function canonicalizeUrl(raw: string): string | undefined {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  if (!/^https?:$/i.test(url.protocol)) return undefined;
  if (url.username || url.password) return undefined;
  url.hash = "";

  const params = [...url.searchParams.entries()]
    .filter(([name]) => !isTrackingParam(name))
    .sort(([left], [right]) => left.localeCompare(right));
  url.search = "";
  for (const [name, value] of params) url.searchParams.append(name, value);

  // 保留 path 末尾斜杠：有些站点 /a 与 /a/ 不等价，去掉会生成打不开的引用链接。
  return url.toString();
}

function mergeMetadata(target: WebSource, incoming: WebSource): void {
  if (!target.title && incoming.title) target.title = incoming.title;
  if ((incoming.snippet?.length ?? 0) > (target.snippet?.length ?? 0)) {
    target.snippet = incoming.snippet;
  }
  if (!target.publishedAt && incoming.publishedAt) target.publishedAt = incoming.publishedAt;
}

function providerLabel(failure: ProviderFailure): string {
  return failure.error.length > 400 ? `${failure.error.slice(0, 400)}…` : failure.error;
}

interface FusedList {
  providerId: string;
  sources: WebSource[];
  answers: ProviderAnswer[];
}

/**
 * 多 backend 融合 provider。
 *
 * 每个 query 并发请求所有可用 backend，然后：
 * - `rrf`（默认）： Reciprocal Rank Fusion，score = Σ 1/(k + rank)；
 * - `round-robin`：按名次轮流取，先到先得。
 *
 * 融合阶段统一做 URL 规范化去重、元数据补全、来源标注。部分 backend 失败
 * 不影响其它 backend 的结果；全部失败才抛错。
 */
export class FusedSearchProvider implements WebSearchProvider {
  readonly id = "fused";
  readonly label: string;
  readonly slots: ProviderSlot[];
  readonly availableProviders: string[];
  readonly unavailableProviders: Array<{ id: string; reason: string }>;
  private readonly fusion: SearchFusionMode;
  private readonly fusionK: number;

  constructor(slots: ProviderSlot[], options: FusionOptions = {}) {
    this.slots = slots;
    this.availableProviders = slots.filter((slot) => slot.available).map((slot) => slot.provider.id);
    this.unavailableProviders = slots
      .filter((slot) => !slot.available)
      .map((slot) => ({ id: slot.provider.id, reason: slot.reason ?? "不可用" }));
    this.label = `Fusion(${this.availableProviders.join("+") || "none"})`;
    this.fusion = options.fusion ?? "rrf";
    this.fusionK = options.fusionK ?? DEFAULT_FUSION_K;
  }

  async search(query: string, opts: SearchRequestOptions): Promise<ProviderSearchResult> {
    const available = this.slots.filter((slot) => slot.available);
    if (available.length === 0) {
      const reasons = this.unavailableProviders
        .map((item) => `${item.id}: ${item.reason}`)
        .join("；");
      throw new Error(`没有可用的搜索 provider${reasons ? `（${reasons}）` : ""}`);
    }

    const settled = await Promise.allSettled(
      available.map(async (slot) => ({
        providerId: slot.provider.id,
        result: await slot.provider.search(query, opts),
      }))
    );

    // 显式列表里缺 key / 未知的 backend 不算致命错误，但要作为降级信息返回。
    const failures: ProviderFailure[] = this.unavailableProviders.map((item) => ({
      provider: item.id,
      error: `不可用：${item.reason}`,
    }));
    const lists: FusedList[] = [];
    for (const [index, item] of settled.entries()) {
      const slot = available[index];
      if (!slot) continue;
      if (item.status === "rejected") {
        const error = item.reason instanceof Error ? item.reason.message : String(item.reason);
        failures.push({ provider: slot.provider.id, error });
        continue;
      }
      const answers: ProviderAnswer[] = [];
      if (item.value.result.answer?.trim()) {
        answers.push({ text: item.value.result.answer.trim(), provider: slot.provider.id });
      }
      for (const answer of item.value.result.answers ?? []) {
        if (answer.text.trim()) {
          answers.push({
            text: answer.text.trim(),
            provider: answer.provider ?? slot.provider.id,
          });
        }
      }
      lists.push({
        providerId: slot.provider.id,
        sources: item.value.result.sources,
        answers,
      });
    }

    if (lists.length === 0) {
      const detail = failures.map((item) => `${item.provider}: ${providerLabel(item)}`).join("；");
      throw new Error(`所有搜索 provider 都失败${detail ? `：${detail}` : ""}`);
    }

    const sources =
      this.fusion === "round-robin"
        ? this.fuseRoundRobin(lists, opts.maxResults)
        : this.fuseRrf(lists, opts.maxResults);

    const answers: ProviderAnswer[] = [];
    const seenAnswers = new Set<string>();
    for (const list of lists) {
      for (const answer of list.answers) {
        const key = `${answer.provider ?? ""}\u0000${answer.text}`;
        if (seenAnswers.has(key)) continue;
        seenAnswers.add(key);
        answers.push(answer);
      }
    }

    return {
      sources: sources.sources,
      ...(answers.length > 0 ? { answers } : {}),
      providers: lists.map((list) => list.providerId),
      ...(failures.length > 0 ? { failures } : {}),
      ...(sources.truncated ? { truncated: true } : {}),
    };
  }

  private candidates(lists: FusedList[]): Map<
    string,
    { source: WebSource; order: number; score: number; providers: Set<string> }
  > {
    const candidates = new Map<
      string,
      { source: WebSource; order: number; score: number; providers: Set<string> }
    >();
    let order = 0;
    for (const list of lists) {
      const seenInList = new Set<string>();
      list.sources.forEach((incoming, rank) => {
        const url = canonicalizeUrl(incoming.url);
        if (!url || seenInList.has(url)) return;
        seenInList.add(url);
        let candidate = candidates.get(url);
        if (!candidate) {
          candidate = {
            source: { ...incoming, url },
            order: order++,
            score: 0,
            providers: new Set<string>(),
          };
          candidates.set(url, candidate);
        } else {
          mergeMetadata(candidate.source, incoming);
        }
        candidate.score += 1 / (this.fusionK + rank + 1);
        candidate.providers.add(list.providerId);
      });
    }
    return candidates;
  }

  private fuseRrf(lists: FusedList[], maxResults: number): { sources: WebSource[]; truncated: boolean } {
    const candidates = [...this.candidates(lists).values()].sort(
      (left, right) => right.score - left.score || left.order - right.order
    );
    const truncated = candidates.length > maxResults;
    return {
      sources: candidates.slice(0, maxResults).map((candidate) => ({
        ...candidate.source,
        providers: [...candidate.providers],
      })),
      truncated,
    };
  }

  private fuseRoundRobin(
    lists: FusedList[],
    maxResults: number
  ): { sources: WebSource[]; truncated: boolean } {
    const merged: WebSource[] = [];
    const byUrl = new Map<string, WebSource>();
    let truncated = false;
    const longest = Math.max(0, ...lists.map((list) => list.sources.length));

    for (let rank = 0; rank < longest; rank++) {
      for (const list of lists) {
        const incoming = list.sources[rank];
        if (!incoming) continue;
        const url = canonicalizeUrl(incoming.url);
        if (!url) continue;
        const existing = byUrl.get(url);
        if (existing) {
          mergeMetadata(existing, incoming);
          if (!existing.providers?.includes(list.providerId)) {
            existing.providers = [...(existing.providers ?? []), list.providerId];
          }
          continue;
        }
        if (merged.length >= maxResults) {
          truncated = true;
          break;
        }
        const source: WebSource = {
          ...incoming,
          url,
          providers: [list.providerId],
        };
        byUrl.set(url, source);
        merged.push(source);
      }
      if (truncated) break;
    }

    return { sources: merged, truncated };
  }
}
