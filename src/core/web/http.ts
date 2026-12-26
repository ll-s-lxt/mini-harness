import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";

const execFileAsync = promisify(execFile);

// Harness Bench 环境说明：
// Runner 启动 MITM 代理（HTTPS_PROXY=http://runner:...@127.0.0.1:PORT）并下发临时 CA
// （NODE_EXTRA_CA_CERTS / SSL_CERT_FILE / CURL_CA_BUNDLE），要求 Agent 的所有 HTTPS
// 请求都经代理以便审计。任何绕过代理的直连都会被判定为
// “无法验证 HTTPS 连接”并终止本题。
//
// 统一用 curl 子进程发请求：只要存在代理环境就强制走代理，绝不直连。
//
// 关键修复（2026-12-17）：
//   旧版手动解析 -D 头文件的状态行，在「代理 CONNECT + 重定向」场景下会把
//   200/302 误判成 502，导致 web_search 的所有 provider 抛 "HTTP 502" 而丢弃
//   本来正确的搜索结果（正确率因此只有 40%）。
//   新版改用 curl 的 -w '%{http_code}' 拿最终状态码（curl 自己解析，最可靠），
//   并加 -L 跟随重定向，让 provider 直接拿到最终 200 页面。

let logging = false;

function proxyConfigured(): boolean {
  return Boolean(
    process.env.HTTPS_PROXY ||
      process.env.https_proxy ||
      process.env.HTTP_PROXY ||
      process.env.http_proxy ||
      process.env.ALL_PROXY ||
      process.env.all_proxy
  );
}

function log(msg: string): void {
  if (!logging) return;
  process.stderr.write(`[webFetch] ${msg}\n`);
}

interface CurlResult {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
}

/**
 * 用 curl 走（系统/Runner）代理抓取 URL。
 * - 有代理时：显式 --proxy 复用 HTTPS_PROXY，并附带 --cacert 用 Runner 临时 CA；
 *   禁用直连回退。
 * - 无代理（本地开发）：curl 直连。
 * - -L 跟随重定向；最终状态码用 -w 获取（不手动解析状态行）。
 */
async function curlRequest(input: string | URL, init: RequestInit = {}): Promise<CurlResult> {
  const url = typeof input === "string" ? input : input.toString();
  const headers = new Headers(init.headers || {});

  const tag = `${process.pid}_${Math.random().toString(36).slice(2)}`;
  const bodyFile = `/tmp/.hb_curl_b_${tag}`;
  const headerFile = `/tmp/.hb_curl_h_${tag}`;

  const args: string[] = [
    "-sS", "-L", "--compressed", "--max-time", "45",
    "-D", headerFile,
    "-o", bodyFile,
    "-w", "%{http_code}",
  ];

  const proxy =
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy ||
    process.env.ALL_PROXY ||
    process.env.all_proxy;
  if (proxy) args.push("--proxy", proxy);

  const cacert =
    process.env.CURL_CA_BUNDLE ||
    process.env.SSL_CERT_FILE ||
    process.env.NODE_EXTRA_CA_CERTS;
  if (cacert) args.push("--cacert", cacert);

  for (const [k, v] of headers.entries()) {
    if (k.toLowerCase() === "accept-encoding") continue; // 交给 --compressed
    args.push("-H", `${k}: ${v}`);
  }

  const method = (init.method || "GET").toUpperCase();
  if (init.body != null) {
    const body = typeof init.body === "string" ? init.body : String(init.body);
    args.push("-X", method, "--data-binary", body);
  }
  args.push(url);

  log(`curl ${method} ${url.slice(0, 100)} via=${proxy ? "proxy" : "direct"}`);

  let status = 0;
  try {
    const { stdout } = await execFileAsync("curl", args, {
      encoding: "utf-8",
      maxBuffer: 4 * 1024 * 1024, // stdout 只有状态码，很小
      timeout: 55_000,
      env: process.env,
    });
    const m = String(stdout).match(/(\d{3})\s*$/);
    status = m ? parseInt(m[1], 10) : 0;
  } catch (err: unknown) {
    const e = err as { stdout?: string; message?: string };
    // curl 失败时 -w 仍可能已输出状态码
    const m = String(e.stdout || "").match(/(\d{3})\s*$/);
    status = m ? parseInt(m[1], 10) : 0;
    log(`curl 失败: ${String(e.message).slice(0, 200)}`);
  }

  // 解析响应头：取最后一个真实响应块（跳过 1xx / "Connection established"）
  const respHeaders: Record<string, string> = {};
  try {
    const raw = fs.readFileSync(headerFile, "utf-8");
    const blocks = raw.split(/\r?\n\r?\n/).filter((b: string) => b.trim());
    for (const block of blocks) {
      const lines = block.split(/\r?\n/);
      const first = lines.shift() || "";
      const sm = first.match(/^HTTP\/\S+\s+(\d{3})/);
      if (!sm) continue;
      const code = parseInt(sm[1], 10);
      if (code < 200 || code === 304) continue; // 跳过 1xx CONNECT/重定向中间块
      // 用这个块的 headers（后面的块覆盖前面的）
      for (const line of lines) {
        const idx = line.indexOf(":");
        if (idx > 0) {
          respHeaders[line.slice(0, idx).trim().toLowerCase()] = line.slice(idx + 1).trim();
        }
      }
    }
  } catch {
    /* ignore */
  }

  let body = Buffer.alloc(0);
  try {
    body = fs.readFileSync(bodyFile);
  } catch {
    /* ignore */
  }
  try { fs.unlinkSync(headerFile); } catch { /* ignore */ }
  try { fs.unlinkSync(bodyFile); } catch { /* ignore */ }

  if (!status) status = 502; // 极端兜底：curl 完全无响应
  return { status, headers: respHeaders, body };
}

/**
 * 网页请求统一入口（兼容 fetch Response 接口）。
 */
export async function webFetch(input: string | URL, init: RequestInit = {}): Promise<Response> {
  if (!proxyConfigured()) {
    // 本地开发/单测：无 Runner 代理，用原生 fetch
    return fetch(input, init);
  }

  const result = await curlRequest(input, init);
  const body = new Uint8Array(result.body);
  return new Response(body, {
    status: result.status,
    headers: result.headers,
  });
}
