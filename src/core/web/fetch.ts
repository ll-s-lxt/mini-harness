import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import type {
  FetchRequestOptions,
  ProviderFetchResult,
  WebFetchConfig,
  WebFetchProvider,
  WebFetchResult,
} from "./types.js";
import {
  DEFAULT_FETCH_MAX_BYTES,
  DEFAULT_FETCH_MAX_OUTPUT_CHARS,
  DEFAULT_FETCH_MAX_REDIRECTS,
  DEFAULT_FETCH_TIMEOUT_MS,
} from "./types.js";
import { looksLikeHtml, renderHtml } from "./html.js";
import { extractPdfText, isPdfBytes } from "./pdf.js";
import { webFetch } from "./http.js";

const USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);

/** 校验 URL 协议与凭据；不涉及 DNS。 */
export function parseFetchUrl(input: string): URL {
  const raw = input.trim();
  if (!raw) throw new Error("url 不能为空");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`url 不是合法地址：${raw}`);
  }
  if (!/^https?:$/i.test(url.protocol)) {
    throw new Error(`只支持 http/https，收到 ${url.protocol}`);
  }
  if (url.username || url.password) {
    throw new Error("url 不能包含用户名/密码");
  }
  return url;
}

function ipv4ToInt(address: string): number | undefined {
  const parts = address.split(".");
  if (parts.length !== 4) return undefined;
  let value = 0;
  for (const part of parts) {
    const n = Number.parseInt(part, 10);
    if (!Number.isInteger(n) || n < 0 || n > 255) return undefined;
    value = value * 256 + n;
  }
  return value;
}

function inIpv4Range(value: number, cidr: string): boolean {
  const [base, bitsText] = cidr.split("/");
  const baseValue = ipv4ToInt(base ?? "");
  const bits = Number.parseInt(bitsText ?? "32", 10);
  if (baseValue === undefined || !Number.isFinite(bits)) return false;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return ((value & mask) >>> 0) === ((baseValue & mask) >>> 0);
}

const BLOCKED_IPV4 = [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.0.2.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "198.51.100.0/24",
  "203.0.113.0/24",
  "224.0.0.0/4",
  "240.0.0.0/4",
];

/** 判断 IP 是否属于 localhost/内网/保留地址。 */
export function isPrivateIp(address: string): boolean {
  const normalized = address.replace(/^\[|\]$/g, "").toLowerCase();
  const version = isIP(normalized);
  if (version === 4) {
    const value = ipv4ToInt(normalized);
    return value !== undefined && BLOCKED_IPV4.some((cidr) => inIpv4Range(value, cidr));
  }
  if (version !== 6) return false;

  if (normalized === "::" || normalized === "::1") return true;
  if (normalized.startsWith("::ffff:")) {
    const mapped = normalized.slice("::ffff:".length);
    if (isIP(mapped) === 4) return isPrivateIp(mapped);
    // ::ffff:7f00:1 这类十六进制写法也映射回 IPv4 再判断。
    const groups = mapped.split(":").filter((part) => part.length > 0);
    if (groups.length === 2) {
      const high = Number.parseInt(groups[0] ?? "", 16);
      const low = Number.parseInt(groups[1] ?? "", 16);
      if (Number.isFinite(high) && Number.isFinite(low)) {
        return isPrivateIp(`${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`);
      }
    }
  }
  const first = normalized.split(":").find((part) => part.length > 0) ?? "";
  if (/^f[cd][0-9a-f]{2}$/.test(first)) return true; // fc00::/7 unique local
  if (/^fe[89ab][0-9a-f]$/.test(first)) return true; // fe80::/10 link local
  if (/^fe[c-f][0-9a-f]$/.test(first)) return true; // fec0::/10 site local (deprecated)
  if (/^ff[0-9a-f]{2}$/.test(first)) return true; // multicast
  return false;
}

async function assertHostAllowed(url: URL, allowPrivateHosts: boolean): Promise<void> {
  if (allowPrivateHosts) return;
  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host === "0.0.0.0"
  ) {
    throw new Error(`拒绝访问本机/内网地址：${host}`);
  }
  if (isIP(host)) {
    if (isPrivateIp(host)) throw new Error(`拒绝访问内网地址：${host}`);
    return;
  }

  let addresses: Array<{ address: string }>;
  try {
    addresses = await lookup(host, { all: true, verbatim: true });
  } catch (error) {
    throw new Error(`域名解析失败：${host}（${(error as Error).message}）`);
  }
  const blocked = addresses.find((item) => isPrivateIp(item.address));
  if (blocked) {
    throw new Error(`拒绝访问内网地址：${host} → ${blocked.address}`);
  }
}

function charsetFromContentType(contentType: string): string | undefined {
  const match = /charset\s*=\s*["']?([^;"'\s]+)/i.exec(contentType);
  return match?.[1]?.trim().toLowerCase();
}

function charsetFromMeta(bytes: Uint8Array): string | undefined {
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 4096));
  const direct = /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(head)?.[1];
  if (direct) return direct.toLowerCase();
  const httpEquiv = /<meta[^>]+content\s*=\s*["'][^"']*charset\s*=\s*([\w-]+)/i.exec(head)?.[1];
  return httpEquiv?.toLowerCase();
}

function normalizeCharset(label: string | undefined): string {
  const value = label?.trim().toLowerCase();
  if (!value) return "utf-8";
  if (value === "utf8") return "utf-8";
  if (value === "gb2312" || value === "gb_2312-80") return "gbk";
  return value;
}

function decodeBody(bytes: Uint8Array, charset: string): string {
  try {
    return new TextDecoder(normalizeCharset(charset), { fatal: false }).decode(bytes);
  } catch {
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  }
}

function isTextualContentType(contentType: string): boolean {
  if (!contentType) return true;
  return (
    /^text\//i.test(contentType) ||
    /^(application\/(json|xml|xhtml\+xml|javascript|ecmascript|x-www-form-urlencoded|graphql)|image\/svg\+xml)/i.test(
      contentType
    ) ||
    /\+(json|xml)\b/i.test(contentType)
  );
}

async function readCappedBody(
  response: Response,
  maxBytes: number
): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  const body = response.body;
  if (!body) return { bytes: new Uint8Array(), truncated: false };
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      const remaining = maxBytes - total;
      if (value.byteLength > remaining) {
        chunks.push(value.subarray(0, remaining));
        total += remaining;
        truncated = true;
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    if (truncated) await reader.cancel().catch(() => undefined);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { bytes, truncated };
}

interface TimedResponse {
  response: Response;
  /** 请求结束后调用；计时器必须覆盖到响应体读完。 */
  clear: () => void;
}

async function fetchOnce(url: URL, timeoutMs: number): Promise<TimedResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, timeoutMs));
  try {
    const response = await webFetch(url, {
      redirect: "manual",
      headers: {
        "User-Agent": USER_AGENT,
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
        Accept: "text/html,application/xhtml+xml,text/plain,application/json;q=0.9,*/*;q=0.8",
      },
      signal: controller.signal,
    });
    return { response, clear: () => clearTimeout(timer) };
  } catch (error) {
    clearTimeout(timer);
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error(`抓取超时（${timeoutMs}ms）`);
    }
    throw error;
  }
}

/** 内置 HTTP provider：手动跟随重定向、限制大小、按 charset 解码、SSRF 防护。 */
export function createHttpFetchProvider(): WebFetchProvider {
  return {
    id: "http",
    label: "HTTP Fetch",
    async fetch(rawUrl: string, opts: FetchRequestOptions): Promise<ProviderFetchResult> {
      let current = parseFetchUrl(rawUrl);
      const deadline = Date.now() + opts.timeoutMs;
      let redirects = 0;

      while (true) {
        await assertHostAllowed(current, opts.allowPrivateHosts);
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw new Error(`抓取超时（${opts.timeoutMs}ms）`);
        const { response, clear } = await fetchOnce(current, remaining);

        try {
          if (REDIRECT_STATUS.has(response.status)) {
            const location = response.headers.get("location");
            await response.body?.cancel().catch(() => undefined);
            if (location) {
              if (redirects >= opts.maxRedirects) {
                throw new Error(`重定向次数超过上限（${opts.maxRedirects}）`);
              }
              redirects++;
              // 重定向目标同样要过协议/凭据校验，避免跳到 file: 等非 HTTP scheme。
              current = parseFetchUrl(new URL(location, current).toString());
              continue;
            }
          }

          const contentType = response.headers.get("content-type") ?? "";
          const pdfHint =
            /application\/pdf/i.test(contentType) ||
            /\.pdf(?:$|[?#])/i.test(current.pathname + current.search);
          const octetStream = /application\/octet-stream/i.test(contentType);
          if (!pdfHint && !octetStream && !isTextualContentType(contentType)) {
            await response.body?.cancel().catch(() => undefined);
            throw new Error(`不支持的内容类型：${contentType || "(unknown)"}`);
          }

          const { bytes, truncated } = await readCappedBody(response, opts.maxBytes);
          if (!isPdfBytes(bytes)) {
            if (pdfHint || octetStream) {
              throw new Error("响应类型声明为 PDF/二进制，但内容不是有效的 PDF");
            }
          } else {
            if (truncated) {
              throw new Error("PDF 超过读取上限，无法完整解析");
            }
            const extracted = await extractPdfText(bytes);
            if (!extracted.text.trim()) {
              throw new Error("PDF 没有可提取的文本（可能是扫描件或加密文档）");
            }
            return {
              finalUrl: current.toString(),
              status: response.status,
              ...(response.statusText ? { statusText: response.statusText } : {}),
              contentType: contentType || "application/pdf",
              charset: "utf-8",
              text: extracted.text,
              truncatedBytes: truncated,
              pdfPages: extracted.pages,
              ...(extracted.skippedPages > 0 ? { pdfSkippedPages: extracted.skippedPages } : {}),
            };
          }
          if (!isTextualContentType(contentType)) {
            throw new Error(`不支持的内容类型：${contentType || "(unknown)"}`);
          }

          const charset = normalizeCharset(
            charsetFromContentType(contentType) ?? charsetFromMeta(bytes)
          );
          const text = decodeBody(bytes, charset);
          return {
            finalUrl: current.toString(),
            status: response.status,
            ...(response.statusText ? { statusText: response.statusText } : {}),
            contentType: contentType || "text/plain",
            charset,
            text,
            truncatedBytes: truncated,
          };
        } catch (error) {
          if (error instanceof Error && error.name === "AbortError") {
            throw new Error(`抓取超时（${opts.timeoutMs}ms）`);
          }
          throw error;
        } finally {
          clear();
        }
      }
    },
  };
}

/** 测试/离线用：返回固定 HTML 或按 URL 生成结果。 */
export function createMockFetchProvider(
  result:
    | ProviderFetchResult
    | ((url: string) => ProviderFetchResult | Promise<ProviderFetchResult>)
): WebFetchProvider {
  return {
    id: "mock",
    label: "Mock Fetch",
    async fetch(url: string): Promise<ProviderFetchResult> {
      return typeof result === "function" ? result(url) : result;
    },
  };
}

export interface WebFetchServiceOptions {
  provider?: WebFetchProvider;
  config?: WebFetchConfig;
}

/** web_fetch 服务：provider 抓取 → HTML→Markdown → 正文截断。 */
export class WebFetchService {
  readonly provider: WebFetchProvider;
  readonly maxOutputChars: number;
  readonly maxBytes: number;
  readonly timeoutMs: number;
  readonly maxRedirects: number;
  readonly allowPrivateHosts: boolean;

  constructor(options: WebFetchServiceOptions = {}) {
    const config = options.config ?? {};
    this.provider = options.provider ?? createHttpFetchProvider();
    this.maxOutputChars = config.maxOutputChars ?? DEFAULT_FETCH_MAX_OUTPUT_CHARS;
    this.maxBytes = config.maxBytes ?? DEFAULT_FETCH_MAX_BYTES;
    this.timeoutMs = config.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
    this.maxRedirects = config.maxRedirects ?? DEFAULT_FETCH_MAX_REDIRECTS;
    this.allowPrivateHosts = config.allowPrivateHosts === true;
  }

  async fetch(rawUrl: string): Promise<WebFetchResult> {
    const parsed = parseFetchUrl(rawUrl);
    const raw = await this.provider.fetch(parsed.toString(), {
      timeoutMs: this.timeoutMs,
      maxBytes: this.maxBytes,
      maxRedirects: this.maxRedirects,
      allowPrivateHosts: this.allowPrivateHosts,
    });

    let title: string | undefined;
    let content: string;
    if (looksLikeHtml(raw.contentType, raw.text)) {
      const rendered = renderHtml(raw.text, raw.finalUrl);
      title = rendered.title;
      content = rendered.markdown;
    } else {
      content = raw.text.trim();
    }

    const chars = [...content];
    const totalContentChars = chars.length;
    const outputTruncated = totalContentChars > this.maxOutputChars;
    if (outputTruncated) {
      content = `${chars.slice(0, Math.max(0, this.maxOutputChars - 1)).join("")}…`;
    }

    return {
      url: parsed.toString(),
      finalUrl: raw.finalUrl,
      status: raw.status,
      ...(raw.statusText ? { statusText: raw.statusText } : {}),
      contentType: raw.contentType,
      charset: raw.charset,
      ...(title ? { title } : {}),
      content,
      truncatedBytes: raw.truncatedBytes,
      outputTruncated,
      totalContentChars,
      outputLimit: this.maxOutputChars,
      ...(raw.pdfPages !== undefined ? { pdfPages: raw.pdfPages } : {}),
      ...(raw.pdfSkippedPages !== undefined ? { pdfSkippedPages: raw.pdfSkippedPages } : {}),
    };
  }
}
