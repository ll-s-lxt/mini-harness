import test from "node:test";
import assert from "node:assert/strict";
import {
  createFinancialReportTool,
  createMockFetchProvider,
  selectAnnouncements,
  WebFetchService,
} from "../src/core/index.js";
import type {
  AnnouncementRef,
  CompanyRef,
  FinancialReportProvider,
} from "../src/core/index.js";

const company: CompanyRef = {
  code: "00100",
  name: "MINIMAX-W",
  market: "HK",
  annType: "H,H_Fund",
};

class FakeProvider implements FinancialReportProvider {
  detailCalls: string[] = [];
  async resolve(): Promise<CompanyRef> {
    return company;
  }
  async list(): Promise<AnnouncementRef[]> {
    return [
      { artCode: "monthly", title: "截至二零二六年十一月三十日止月份之股份发行人的证券变动月报表", date: "2026-12-03" },
      { artCode: "interim", title: "截至2026年6月30日止六个月的中期业绩公告", date: "2026-08-26" },
      { artCode: "annual", title: "截至2025年12月31日止年度的年度业绩公告", date: "2026-03-02" },
    ];
  }
  async detail(artCode: string) {
    this.detailCalls.push(artCode);
    return {
      content: "公告正文（简略）",
      pdfUrl: "https://files.example/interim.pdf",
    };
  }
}

test("selectAnnouncements：按标题关键词/公告类型排序", () => {
  const announcements: AnnouncementRef[] = [
    { artCode: "m", title: "月报表", date: "2026-12-03" },
    { artCode: "i", title: "截至2026年6月30日止六个月的中期业绩公告", date: "2026-08-26" },
    { artCode: "a", title: "截至2025年12月31日止年度的年度业绩公告", date: "2026-03-02" },
  ];
  const picked = selectAnnouncements(announcements, "2026 中期业绩 上市开支", 2);
  assert.equal(picked[0]?.artCode, "i");
  assert.ok(picked.some((item) => item.artCode === "a"));
  assert.ok(!picked.some((item) => item.artCode === "m"));
});

test("financial_report：公司→公告→PDF→关键词摘录", async () => {
  const provider = new FakeProvider();
  const fetch = new WebFetchService({
    provider: createMockFetchProvider({
      finalUrl: "https://files.example/interim.pdf",
      status: 200,
      contentType: "text/plain",
      charset: "utf-8",
      text: "财务摘要：上市開支 5,733 2,943（千美元）。",
      truncatedBytes: false,
    }),
  });
  const tool = createFinancialReportTool({
    provider,
    fetch,
    defaultMaxReports: 2,
    excerptChars: 800,
  });
  const output = await tool.handler({
    company: "MINIMAX",
    query: "2026 中期业绩 上市开支",
  });
  assert.match(output, /MINIMAX-W（00100\.HK）/);
  assert.match(output, /中期业绩公告/);
  assert.match(output, /https:\/\/files\.example\/interim\.pdf/);
  assert.match(output, /上市開支 5,733/);
  assert.deepEqual(provider.detailCalls, ["interim", "annual"]);

  const invalid = await tool.handler({ company: "", query: "x" });
  assert.match(invalid, /【错误】参数无效/);
});

test("financial_report：PDF 失败时回退公告正文", async () => {
  const provider = new FakeProvider();
  const fetch = new WebFetchService({
    provider: {
      id: "broken",
      label: "broken",
      async fetch() {
        throw new Error("PDF 404");
      },
    },
  });
  const tool = createFinancialReportTool({
    provider,
    fetch,
    defaultMaxReports: 1,
    excerptChars: 800,
  });
  const output = await tool.handler({ company: "MINIMAX", query: "中期业绩" });
  assert.match(output, /PDF 读取失败：PDF 404/);
  assert.match(output, /公告正文（简略）/);
});
