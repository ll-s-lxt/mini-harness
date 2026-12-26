#!/usr/bin/env python3
"""按栏目名自动定位列表页并统计条数。
用法: python3 site_count.py <站点首页或栏目页URL> --column 本科生通知 --from 2024-08-01 --to 2024-09-30 [--pages 60] [--grep kw]
流程：抓首页 -> 收集候选栏目链接（文本含栏目名，或从文章链接 c<栏目ID>a<文章ID> 推断）-> 抓取候选列表页校验 <title> 是否匹配栏目名 -> 用 crawl_list.py 翻页统计。
"""
import sys, re, html, subprocess, urllib.parse, os

UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'
HERE = os.path.dirname(os.path.abspath(__file__))


def fetch(url, timeout=25):
    return subprocess.run(['curl', '-sL', '--compressed', '-m', str(timeout), '-A', UA, url],
                          capture_output=True, text=True).stdout


def main():
    args = sys.argv[1:]
    if not args:
        print('usage: site_count.py <home_url> --column 本科生通知 --from YYYY-MM-DD --to YYYY-MM-DD [--pages N] [--grep kw]'); return
    home = args[0]
    column, dfrom, dto, kw, pages = '', '', '', '', '60'
    i = 1
    while i < len(args):
        k = args[i]; v = args[i + 1] if i + 1 < len(args) else ''
        if k == '--column': column = v
        elif k == '--from': dfrom = v
        elif k == '--to': dto = v
        elif k == '--grep': kw = v
        elif k == '--pages': pages = v
        i += 2
    h = fetch(home)
    if not h:
        print('无法访问首页:', home); return
    base = home if home.endswith('/') else home.rsplit('/', 1)[0] + '/'
    cands = []
    # 1) 锚文本包含栏目名
    for m in re.finditer(r'<a[^>]+href=["\']([^"\']+)["\'][^>]*>([\s\S]{0,120}?)</a>', h):
        t = re.sub(r'<[^>]+>', '', m.group(2)).strip()
        if column and column in t:
            u = urllib.parse.urljoin(base, m.group(1))
            if u not in cands:
                cands.append(u)
    # 2) 从文章链接推断栏目 ID： c<id>a<article>
    ids = []
    for m in re.finditer(r'[?&/]c(\d+)a\d+', h):
        cid = m.group(1)
        if cid not in ids:
            ids.append(cid)
    for cid in ids:
        u = urllib.parse.urljoin(base, f'{cid}/list.htm')
        if u not in cands:
            cands.append(u)
    # 3) 已有 list.htm 链接里，标题含栏目名或去校验
    for m in re.finditer(r'<a[^>]+href=["\']([^"\']*list\.htm)["\'][^>]*>([\s\S]{0,80}?)</a>', h):
        t = re.sub(r'<[^>]+>', '', m.group(2)).strip()
        if column and column in t:
            u = urllib.parse.urljoin(base, m.group(1))
            if u not in cands:
                cands.insert(0, u)
    print('CANDIDATES:', len(cands))
    chosen = None
    for u in cands[:40]:
        ph = fetch(u)
        if not ph:
            continue
        tm = re.search(r'<title[^>]*>([^<]*)', ph)
        title = html.unescape(tm.group(1)).strip() if tm else ''
        if column and (column in title or column in re.sub(r'<[^>]+>', ' ', ph)[:3000]):
            print('MATCH:', u, '| title:', title)
            chosen = u
            break
        else:
            print('  skip:', u, '| title:', title[:40])
    if not chosen:
        print('未找到标题匹配「%s」的栏目，请手动检查候选链接。' % column); return
    cmd = ['python3', os.path.join(HERE, 'crawl_list.py'), chosen, '--pages', pages]
    if dfrom: cmd += ['--from', dfrom]
    if dto: cmd += ['--to', dto]
    if kw: cmd += ['--grep', kw]
    print('RUN:', ' '.join(cmd))
    print(subprocess.run(cmd, capture_output=True, text=True).stdout)


if __name__ == '__main__':
    main()
