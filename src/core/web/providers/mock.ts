import type { ProviderSearchResult, SearchRequestOptions, WebSearchProvider } from "../types.js";

/** 离线 provider：用于测试和没有外网的环境，不发起任何网络请求。 */
export function createMockSearchProvider(): WebSearchProvider {
  return {
    id: "mock",
    label: "Mock Search",
    async search(query: string, opts: SearchRequestOptions): Promise<ProviderSearchResult> {
      const count = Math.min(3, opts.maxResults);
      return {
        answer: `（mock）关于「${query}」的摘要：这是离线测试数据。`,
        sources: Array.from({ length: count }, (_value, index) => ({
          title: `Mock result ${index + 1} for ${query}`,
          url: `https://example.com/${encodeURIComponent(query)}/${index + 1}`,
          snippet: `这是查询「${query}」的第 ${index + 1} 条模拟结果，用于验证搜索工具与 preset 装配。`,
        })),
      };
    },
  };
}
