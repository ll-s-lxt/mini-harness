import type { ProviderSearchResult, SearchRequestOptions, WebSearchProvider } from "../types.js";
import { webFetch } from "../http.js";

interface TavilyResponse {
  answer?: string;
  results?: Array<{ title?: string; url?: string; content?: string }>;
}

/** Tavily Search API provider（需要 TAVILY_API_KEY）。 */
export function createTavilyProvider(apiKey: string): WebSearchProvider {
  return {
    id: "tavily",
    label: "Tavily",
    async search(query, opts: SearchRequestOptions): Promise<ProviderSearchResult> {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
      try {
        const response = await webFetch("https://api.tavily.com/search", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            api_key: apiKey,
            query,
            max_results: opts.maxResults,
            include_answer: true,
            search_depth: "basic",
          }),
          signal: controller.signal,
        });
        if (!response.ok) {
          const text = await response.text().catch(() => "");
          throw new Error(`Tavily 返回 HTTP ${response.status}: ${text.slice(0, 300)}`);
        }
        const data = (await response.json()) as TavilyResponse;
        return {
          ...(typeof data.answer === "string" && data.answer ? { answer: data.answer } : {}),
          sources: (data.results ?? [])
            .filter((item) => typeof item.url === "string" && item.url.length > 0)
            .map((item) => ({
              url: item.url as string,
              ...(item.title ? { title: item.title } : {}),
              ...(item.content ? { snippet: item.content } : {}),
            })),
        };
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") {
          throw new Error(`Tavily 搜索超时（${opts.timeoutMs}ms）`);
        }
        throw error;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
