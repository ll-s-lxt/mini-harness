#!/usr/bin/env python3
"""通用高校/站点列表页抓取器：输入栏目列表页 URL，自动翻页，提取每条的标题+日期+链接。
用于"统计某时间段发布了多少条通知""找某关键词通知""找某标题的日期"等题。
用法:
  python3 crawl_list.py <列表页URL> [--pages N] [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--grep 关键词] [--all]
输出: 每行 "日期 | 标题 | 链接"，末尾 TOTAL=N。纯标准库。
"""
import sys, re, html, urllib.request, urllib.parse, ssl

ctx = ssl.create_default_context()
ctx.check_hostname = False
ctx.verify_mode = ssl.CERT_NONE
UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36"}


def fetch(url, timeout=25):
    try:
        req = urllib.request.Request(url, headers=UA)
        with urllib.request.urlopen(req, timeout=timeout, context=ctx) as r:
            raw = r.read()
        for enc in ("utf-8", "gb18030", "gbk"):
            try:
                return raw.decode(enc)
            except Exception:
                continue
        return raw.decode("utf-8", "ignore")
    except Exception:
        return ""


def parse_items(page_html, base):
    items = []
    # 逐 li 解析，要求同时有链接和日期，避免把导航菜单当条目
    for li in re.findall(r"<li[^>]*>(.*?)</li>", page_html, re.S | re.I):
        a = re.search(r"<a[^>]*href=['\"]([^'\"]+)['\"][^>]*>(.*?)</a>", li, re.S | re.I)
        if not a:
            continue
        href, inner = a.group(1), a.group(2)
        # 标题优先取 title= 属性（避免列表截断的 ...）
        tm = re.search(r"\btitle=['\"]([^'\"]+)['\"]", a.group(0), re.I)
        title = html.unescape(tm.group(1)).strip() if tm else html.unescape(re.sub(r"<[^>]+>", "", inner)).strip()
        if not title or len(title) < 4:
            continue
        # 日期：优先 class="time" 的 span，否则 li 内任意日期
        dm = re.search(r"class=[\"']time[\"'][^>]*>\s*(20\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})", li, re.I)
        if not dm:
            dm = re.search(r"(20\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})", li)
        date = ""
        if dm:
            date = f"{dm.group(1)}-{int(dm.group(2)):02d}-{int(dm.group(3)):02d}"
        if not date:
            continue  # 没有日期的不算列表条目（过滤导航）
        full = urllib.parse.urljoin(base, href)
        items.append((date, title, full))
    return items


def main():
    args = sys.argv[1:]
    if not args:
        print("usage: crawl_list.py <url> [--pages N] [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--grep kw]")
        return
    url = args[0]
    pages, dfrom, dto, kw = 8, "", "", ""
    i = 1
    while i < len(args):
        k = args[i]
        v = args[i + 1] if i + 1 < len(args) else ""
        if k == "--pages": pages = int(v)
        elif k == "--from": dfrom = v
        elif k == "--to": dto = v
        elif k == "--grep": kw = v
        i += 2

    seen = set()
    all_items = []
    cur = url
    for _ in range(pages):
        h = fetch(cur)
        if not h:
            break
        items = parse_items(h, cur)
        for it in items:
            if it[2] not in seen:
                seen.add(it[2]); all_items.append(it)
        # 下一页：优先 class=next
        nxt = None
        m = re.search(r"<a[^>]*class=['\"][^'\"]*next[^'\"]*['\"][^>]*href=['\"]([^'\"]+)['\"]", h, re.I)
        if not m:
            m = re.search(r"<a[^>]*href=['\"]([^'\"]+)['\"][^>]*class=['\"][^'\"]*next", h, re.I)
        if not m:
            m = re.search(r"href=['\"]([^'\"]+)['\"][^>]*>\s*下一页", h, re.I)
        if m:
            nxt = urllib.parse.urljoin(cur, m.group(1))
        if not nxt or nxt in seen or nxt == cur:
            break
        cur = nxt

    out = []
    for date, title, link in all_items:
        if dfrom and date < dfrom: continue
        if dto and date > dto: continue
        if kw and kw.lower() not in title.lower(): continue
        out.append((date, title, link))
    for date, title, link in out:
        print(f"{date} | {title} | {link}")
    print(f"\nTOTAL={len(out)} (scanned {len(all_items)} dated items, {pages} pages max)")
    if not out:
        print("[提示] 0 条：检查页码范围、日期是否匹配、或列表页结构是否需要 --grep。")


if __name__ == "__main__":
    main()
