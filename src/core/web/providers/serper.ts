import type { ProviderSearchResult, SearchRequestOptions, WebSearchProvider } from "../types.js";
import { webFetch } from "../http.js";

interface SerperResponse {
  answerBox?: { answer?: string; snippet?: string };
  organic?: Array<{ title?: string; link?: string; snippet?: string; date?: string }>;
}

/** Serper.dev（Google 结果）provider，需要 SERPER_API_KEY。 */
export function createSerperProvider(apiKey: string): WebSearchProvider {
  return {
    id: "serper",
    label: "Serper (Google)",
    async search(query, opts: SearchRequestOptions): Promise<ProviderSearchResult> {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
      try {
        const response = await webFetch("https://google.serper.dev/search", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-API-KEY": apiKey,
          },
          body: JSON.stringify({ q: query, num: opts.maxResults }),
          signal: controller.signal,
        });
        if (!response.ok) {
          const text = await response.text().catch(() => "");
          throw new Error(`Serper 返回 HTTP ${response.status}: ${text.slice(0, 300)}`);
        }
        const data = (await response.json()) as SerperResponse;
        const answer = data.answerBox?.answer ?? data.answerBox?.snippet;
        return {
          ...(answer ? { answer } : {}),
          sources: (data.organic ?? [])
            .filter((item) => typeof item.link === "string" && item.link.length > 0)
            .map((item) => ({
              url: item.link as string,
              ...(item.title ? { title: item.title } : {}),
              ...(item.snippet ? { snippet: item.snippet } : {}),
              ...(item.date ? { publishedAt: item.date } : {}),
            })),
        };
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") {
          throw new Error(`Serper 搜索超时（${opts.timeoutMs}ms）`);
        }
        throw error;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
