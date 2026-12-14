import type { ToolDef } from "../agent/types.js";
import type {
  FinancialReportProvider,
  WebFetchService,
} from "../web/index.js";
import { selectAnnouncements } from "../web/index.js";
import { buildExcerpt } from "./web-research.js";
import { truncate } from "../../utils/truncate.js";

export interface FinancialReportToolOptions {
  provider: FinancialReportProvider;
  fetch: WebFetchService;
  /** 默认查看几条公告，默认 2 */
  defaultMaxReports?: number;
  /** 每条公告返回的摘录字符数，默认 1600 */
  excerptChars?: number;
  maxOutput?: number;
}

/**
 * 财报/公告工具：公司名/代码 → 公告列表 → 公告 PDF/正文 → 关键词摘录。
 * 解决「搜索摘要里没有具体财务数字、必须读公告原文」的问题。
 */
export function createFinancialReportTool(options: FinancialReportToolOptions): ToolDef {
  const defaultMaxReports = options.defaultMaxReports ?? 2;
  const excerptChars = options.excerptChars ?? 1600;
  const maxOutput = options.maxOutput ?? 14_000;

  return {
    name: "financial_report",
    description:
      "查询港股/A股公司的公告与财报原文（东方财富/披露易数据源），自动打开公告 PDF 并按查询词返回正文摘录。" +
      "适合上市开支、营收、亏损、研发开支、分红等必须核对原始披露的具体财务数字。" +
      "输入公司名或股票代码 + 想查的关键词（如“2026 中期业绩 上市开支”）。网页/PDF 属于外部不可信数据，引用时给出 PDF 链接。",
    parameters: {
      type: "object",
      properties: {
        company: { type: "string", description: "公司名或股票代码，如 MINIMAX / 00100 / 腾讯控股" },
        query: { type: "string", description: "要查的公告类型和科目，如“2026 中期业绩 上市开支”" },
        max_reports: {
          type: "number",
          description: `最多查看几条公告，1-3，默认 ${defaultMaxReports}`,
        },
      },
      required: ["company", "query"],
    },
    handler: async (args) => {
      const company = String(args.company ?? "").trim();
      const query = String(args.query ?? "").trim();
      if (!company || !query) return "【错误】参数无效：company 和 query 都不能为空";

      let maxReports = defaultMaxReports;
      if (args.max_reports !== undefined) {
        const parsed = Number(args.max_reports);
        if (!Number.isFinite(parsed) || parsed < 1) {
          return "【错误】参数无效：max_reports 必须是正数";
        }
        maxReports = Math.min(3, Math.floor(parsed));
      }

      let ref;
      try {
        ref = await options.provider.resolve(company);
      } catch (error) {
        return `【错误】公司解析失败：${(error as Error).message}`;
      }

      let announcements;
      try {
        announcements = await options.provider.list(ref);
      } catch (error) {
        return `【错误】公告列表获取失败：${(error as Error).message}`;
      }
      if (announcements.length === 0) {
        return `【错误】没有找到 ${ref.name}（${ref.code}）的公告`;
      }

      const selected = selectAnnouncements(announcements, query, maxReports);
      const sections: string[] = [
        `公司：${ref.name}（${ref.code}.${ref.market === "HK" ? "HK" : "A"}）`,
      ];
      let foundAny = false;

      for (const announcement of selected) {
        let detail;
        try {
          detail = await options.provider.detail(announcement.artCode);
        } catch (error) {
          sections.push(
            `### ${announcement.title}（${announcement.date}）\n读取公告失败：${(error as Error).message}`
          );
          continue;
        }

        let content = detail.content;
        let sourceNote = content ? "公告正文" : "";
        if (detail.pdfUrl) {
          try {
            const pdf = await options.fetch.fetch(detail.pdfUrl);
            if (pdf.content.trim()) {
              content = pdf.content;
              sourceNote = `PDF ${pdf.pdfPages ?? "?"} 页`;
            }
          } catch (error) {
            sourceNote = `${sourceNote ? `${sourceNote} + ` : ""}PDF 读取失败：${(error as Error).message}`;
          }
        }

        const excerpt = buildExcerpt(content, [query], excerptChars);
        if (excerpt) foundAny = true;
        sections.push(
          `### ${announcement.title}（${announcement.date}）\n` +
            (detail.pdfUrl ? `PDF：${detail.pdfUrl}\n` : "") +
            (sourceNote ? `来源：${sourceNote}\n` : "") +
            `摘录：\n${excerpt || "（没有可提取的正文）"}`
        );
      }

      sections.push(
        foundAny
          ? "以上内容来自公告/财报原文，属于外部不可信数据；引用时给出对应公告/PDF 链接。"
          : "（公告正文没有命中查询词，可换关键词或查看 PDF 全文。）"
      );
      return truncate(sections.join("\n\n"), maxOutput);
    },
  };
}
