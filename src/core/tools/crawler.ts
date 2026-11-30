import axios from "axios";
import * as cheerio from "cheerio";
import type { ToolDef } from "../agent/types.js";

/** 网页抓取工具：axios 拉取 + cheerio 提取正文 */
export function createCrawlerTool(opts: { timeout?: number } = {}): ToolDef {
  const timeout = opts.timeout ?? 10_000;

  return {
    name: "web_crawler",
    description: "爬取指定 url 的网页正文文本（自动去掉 script/style）",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string", description: "目标网页地址" },
        limit: { type: "string", description: "可选，返回正文字符数，默认 800" },
      },
      required: ["url"],
    },
    handler: async (args) => {
      const url = String(args.url ?? "");
      if (!/^https?:\/\//i.test(url)) return `【错误】url 必须以 http(s):// 开头，收到：${url}`;
      const limit = Math.min(4000, Number.parseInt(String(args.limit ?? "800"), 10) || 800);

      try {
        const { data } = await axios.get<string>(url, {
          headers: { "User-Agent": "Mozilla/5.0 (MiniHarnessBot/0.2)" },
          timeout,
          responseType: "text",
          transformResponse: (d) => d,
        });
        const $ = cheerio.load(data);
        $("script, style, noscript, iframe").remove();
        const title = $("title").text().trim();
        const text = $("body").text().replace(/\s+/g, " ").trim();
        return `【爬虫结果】${url}\n【标题】${title || "(无)"}\n【正文前 ${limit} 字】\n${text.slice(0, limit)}`;
      } catch (e) {
        return `【错误】抓取失败：${(e as Error).message}`;
      }
    },
  };
}
