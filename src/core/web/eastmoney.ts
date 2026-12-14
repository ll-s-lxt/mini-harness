import { webFetch } from "./http.js";

export interface CompanyRef {
  code: string;
  name: string;
  market: "HK" | "A";
  annType: string;
}

export interface AnnouncementRef {
  artCode: string;
  title: string;
  date: string;
}

export interface AnnouncementDetail {
  content: string;
  pdfUrl?: string;
}

export interface FinancialReportProvider {
  resolve(company: string): Promise<CompanyRef>;
  list(ref: CompanyRef): Promise<AnnouncementRef[]>;
  detail(artCode: string): Promise<AnnouncementDetail>;
}

interface CodeTableData {
  result?: Array<{
    code?: string;
    shortName?: string;
    market?: number;
    securityTypeName?: string;
  }>;
}

interface AnnouncementListData {
  data?: {
    list?: Array<{
      art_code?: string;
      title?: string;
      notice_date?: string;
    }>;
  };
}

interface AnnouncementDetailData {
  data?: {
    notice_content?: string;
    attach_url?: string;
    attach_list?: Array<{ attach_url?: string }>;
  };
}

function httpUrl(value: string): string | undefined {
  return /^https?:\/\//i.test(value) ? value : undefined;
}

/** 东方财富接口有时返回 JSON，有时返回 jQuery JSONP；两种都兼容。 */
async function readJson<T>(response: Response): Promise<T> {
  const text = await response.text();
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    const match = /^[\w$.]+\s*\(([\s\S]*)\)\s*;?\s*$/.exec(trimmed);
    if (match?.[1]) return JSON.parse(match[1]) as T;
    throw new Error(`接口返回无法解析：${trimmed.slice(0, 120)}`);
  }
}

/** 从查询里提取用于标题匹配的关键词。 */
function queryTokens(query: string): string[] {
  const terms = new Set<string>();
  const trimmed = query.trim();
  if (trimmed) terms.add(trimmed.toLowerCase());
  for (const part of trimmed.split(/[\s,，。;；:：!?！？()（）"'“”]+/)) {
    if (part.length >= 2) terms.add(part.toLowerCase());
  }
  for (const keyword of ["中期业绩", "年度业绩", "中期报告", "年度报告", "招股章程", "业绩公告"]) {
    if (trimmed.includes(keyword)) terms.add(keyword);
  }
  return [...terms];
}

/**
 * 公告相关性排序：标题命中关键词优先，其次公告类型/年份，最后按日期倒序。
 * 这个排序只看标题；真正的数字在正文/PDF 里由工具再检索。
 */
export function selectAnnouncements(
  announcements: AnnouncementRef[],
  query: string,
  limit = 2
): AnnouncementRef[] {
  const tokens = queryTokens(query);
  const scored = announcements.map((announcement) => {
    const title = announcement.title.toLowerCase();
    let score = 0;
    for (const token of tokens) {
      if (title.includes(token)) score += token.length >= 4 ? 3 : 1;
    }
    if (/中期业绩|年度业绩|中期报告|年度报告|业绩公告/.test(announcement.title)) score += 3;
    return { announcement, score };
  });
  scored.sort(
    (left, right) =>
      right.score - left.score ||
      right.announcement.date.localeCompare(left.announcement.date)
  );
  const matched = scored.filter((item) => item.score > 0);
  return (matched.length > 0 ? matched : scored)
    .slice(0, Math.max(1, limit))
    .map((item) => item.announcement);
}

export class EastmoneyService implements FinancialReportProvider {
  async resolve(company: string): Promise<CompanyRef> {
    const input = company.trim();
    if (!input) throw new Error("公司名/代码不能为空");
    const url =
      "https://search-codetable.eastmoney.com/codetable/search/web" +
      `?client=web&keyword=${encodeURIComponent(input)}&pageIndex=1&pageSize=10`;
    const response = await webFetch(url, {
      headers: { "User-Agent": "Mozilla/5.0" },
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error(`东方财富证券搜索返回 HTTP ${response.status}`);
    const data = await readJson<CodeTableData>(response);
    const items = data.result ?? [];
    const picked = items.find((item) => {
      const type = item.securityTypeName ?? "";
      return item.market === 116 || type.includes("港股") || type.includes("沪A") || type.includes("深A");
    });
    if (!picked?.code) throw new Error(`没有找到证券：${company}`);
    const isHk = picked.market === 116 || (picked.securityTypeName ?? "").includes("港股");
    return {
      code: picked.code,
      name: picked.shortName ?? picked.code,
      market: isHk ? "HK" : "A",
      annType: isHk ? "H,H_Fund" : "A",
    };
  }

  async list(ref: CompanyRef): Promise<AnnouncementRef[]> {
    const params = new URLSearchParams({
      ann_type: ref.annType,
      client_source: "web",
      stock_list: ref.code,
      page_size: "100",
      page_index: "1",
    });
    const response = await webFetch(
      `https://np-anotice-stock.eastmoney.com/api/security/ann?${params.toString()}`,
      {
        headers: {
          "User-Agent": "Mozilla/5.0",
          Accept: "application/json",
          Referer: `https://data.eastmoney.com/notices/stock/${ref.code}.html`,
        },
        signal: AbortSignal.timeout(20_000),
      }
    );
    if (!response.ok) throw new Error(`公告列表返回 HTTP ${response.status}`);
    const data = await readJson<AnnouncementListData>(response);
    const items = data.data?.list ?? [];
    return items
      .map((item) => ({
        artCode: item.art_code ?? "",
        title: (item.title ?? "").trim(),
        date: (item.notice_date ?? "").slice(0, 10),
      }))
      .filter((item) => item.artCode && item.title);
  }

  async detail(artCode: string): Promise<AnnouncementDetail> {
    const url =
      `https://np-cnotice-stock.eastmoney.com/api/content/ann?art_code=${encodeURIComponent(artCode)}` +
      "&client_source=web&page_index=1";
    const response = await webFetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0",
        Accept: "application/json",
        Referer: `https://data.eastmoney.com/notices/detail/${artCode}.html`,
      },
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new Error(`公告正文返回 HTTP ${response.status}`);
    const data = await readJson<AnnouncementDetailData>(response);
    const detail = data.data ?? {};
    const pdfUrl = httpUrl(
      detail.attach_url ?? detail.attach_list?.[0]?.attach_url ?? ""
    );
    return {
      content: detail.notice_content ?? "",
      ...(pdfUrl ? { pdfUrl } : {}),
    };
  }
}
