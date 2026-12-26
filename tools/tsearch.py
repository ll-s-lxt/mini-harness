#!/usr/bin/env python3
"""头条搜索（so.toutiao.com）：中文网页/微博镜像/抖音/知乎/高校新闻聚合搜索。
用法: python3 tsearch.py "<查询词>" [--text N]
输出：结果标题+真实URL（自动解码跳转链接），以及页面正文摘要。
本环境 360/百度/搜狗 常触发验证码，头条搜索最稳定，优先用它。
"""
import sys, re, html, urllib.parse, subprocess

UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'


def decode_link(u):
    u = html.unescape(u)
    if u.startswith('//'):
        u = 'https:' + u
    if '/search/jump' in u:
        qs = urllib.parse.parse_qs(urllib.parse.urlparse(u).query)
        target = qs.get('url', [''])[0]
        for _ in range(4):
            target = urllib.parse.unquote(target)
            m = re.search(r'h5_url=([^&]+)', target)
            if m:
                return urllib.parse.unquote(m.group(1))
            m2 = re.search(r'url=([^&]+)', target)
            if m2 and 'toutiao' not in m2.group(1):
                return urllib.parse.unquote(m2.group(1))
            if target.startswith('http'):
                break
        return target
    return u


def clean(s):
    s = re.sub(r'<[^>]+>', ' ', s)
    s = html.unescape(s)
    return re.sub(r'\s+', ' ', s).strip()


def fetch(url, timeout=30):
    return subprocess.run(
        ['curl', '-sL', '--compressed', '-m', str(timeout), '-A', UA,
         '-H', 'Accept-Language: zh-CN,zh;q=0.9', url],
        capture_output=True, text=True).stdout


def search(q, ntext=3500, max_results=15):
    url = 'https://so.toutiao.com/search?keyword=' + urllib.parse.quote(q)
    h = fetch(url)
    title = re.findall(r'<title[^>]*>([^<]*)', h)[:1]
    print('QUERY:', q, '| title', title, '| html', len(h))
    seen = set()
    out = []
    for m in re.finditer(r'<a[^>]+href="([^"]+)"[^>]*>([\s\S]{0,400}?)</a>', h):
        t = clean(m.group(2))
        u = m.group(1)
        if len(t) < 6 or '/search?' in u or 'javascript' in u:
            continue
        real = decode_link(u)
        if real in seen:
            continue
        seen.add(real)
        out.append((t, real))
        if len(out) >= max_results:
            break
    print('--- RESULTS (title | url) ---')
    for t, u in out:
        print(t[:100], '|', u[:220])
    body = re.sub(r'<script[\s\S]*?</script>|<style[\s\S]*?</style>', '', h)
    body = clean(body)
    print('--- TEXT ---')
    print(body[:ntext])
    return h, body, out


def main():
    argv = sys.argv[1:]
    ntext = 3500
    args = []
    i = 0
    while i < len(argv):
        if argv[i] == '--text' and i + 1 < len(argv):
            ntext = int(argv[i + 1]); i += 2
        else:
            args.append(argv[i]); i += 1
    q = ' '.join(args).strip()
    if not q:
        print('usage: tsearch.py "<query>" [--text N]'); return
    search(q, ntext)


if __name__ == '__main__':
    main()
