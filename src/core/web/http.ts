import { EnvHttpProxyAgent, fetch as undiciFetch } from "undici";

let dispatcher: EnvHttpProxyAgent | undefined;
let initialized = false;

function proxyEnabled(): boolean {
  if ((process.env.MH_WEB_PROXY ?? "").toLowerCase() === "off") return false;
  return Boolean(
    process.env.HTTP_PROXY ||
      process.env.http_proxy ||
      process.env.HTTPS_PROXY ||
      process.env.https_proxy ||
      process.env.ALL_PROXY ||
      process.env.all_proxy
  );
}

function getDispatcher(): EnvHttpProxyAgent | undefined {
  if (!initialized) {
    initialized = true;
    if (proxyEnabled()) dispatcher = new EnvHttpProxyAgent();
  }
  return dispatcher;
}

/**
 * 网页请求统一入口。
 *
 * 基准 Runner 会把模型请求代理到平台网关，但同时也会注入 HTTP_PROXY/HTTPS_PROXY。
 * Node 原生 fetch 不保证读取这些环境变量，所以这里用 undici 的 EnvHttpProxyAgent；
 * 代理失败（或代理只允许模型域名）时自动回退直连。NO_PROXY 由 undici 处理。
 */
export async function webFetch(input: string | URL, init: RequestInit = {}): Promise<Response> {
  const proxy = getDispatcher();
  if (!proxy) return fetch(input, init);

  try {
    const response = (await undiciFetch(input as never, {
      ...(init as Record<string, unknown>),
      dispatcher: proxy,
    } as never)) as unknown as Response;

    // 代理层拒绝/不可用时回退直连；4xx 由目标站点返回时也重试一次直连。
    if ([403, 407, 451, 502, 503, 504].includes(response.status)) {
      await response.body?.cancel().catch(() => undefined);
      return fetch(input, init);
    }
    return response;
  } catch {
    return fetch(input, init);
  }
}
