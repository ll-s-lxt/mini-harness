#!/usr/bin/env python3
"""微博博主的帖子/榜单查询：头条搜索 -> 新浪新闻微博镜像(sina.cn) -> 抓帖子正文与配图 -> OCR 识别图片文字。
专治"微博博主「X」公布的YYYY年M月粉丝互动榜中排名第一的昵称是什么"这类题（答案通常在榜单海报图里）。
用法: python3 weibo.py "<博主名>" "<关键词，如 9月 互动榜>"
输出：匹配到的帖子正文 + 每张配图的 OCR 文本（按版面顺序）。
"""
import sys, re, html, os, subprocess, urllib.parse, tempfile

UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'
MUA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'


def fetch(url, ua=UA, referer=''):
    cmd = ['curl', '-sL', '--compressed', '-m', '30', '-A', ua]
    if referer:
        cmd += ['-e', referer]
    cmd.append(url)
    return subprocess.run(cmd, capture_output=True, text=True).stdout


def clean(s):
    s = re.sub(r'<[^>]+>', ' ', s)
    s = html.unescape(s)
    return re.sub(r'\s+', ' ', s).strip()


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


def tsearch_links(q):
    url = 'https://so.toutiao.com/search?keyword=' + urllib.parse.quote(q)
    h = fetch(url)
    links = []
    for m in re.finditer(r'<a[^>]+href="([^"]+)"[^>]*>([\s\S]{0,300}?)</a>', h):
        t = clean(m.group(2))
        u = m.group(1)
        if len(t) < 4 or '/search?' in u or 'javascript' in u:
            continue
        links.append((t, decode_link(u)))
    body = clean(re.sub(r'<script[\s\S]*?</script>|<style[\s\S]*?</style>', '', h))
    return links, body


def extract_images(h):
    urls = []
    for m in re.finditer(r'(?:https?:)?//(wx\d)\.sinaimg\.cn/(?:middle|orj360|thumb\d*|small|bmiddle|mw\d+|large)/([A-Za-z0-9_\-]+\.(?:jpg|jpeg|png|gif))', h):
        big = f'https://{m.group(1)}.sinaimg.cn/large/{m.group(2)}'
        if big not in urls:
            urls.append(big)
    return urls


def ocr_image(url):
    tmp = tempfile.mktemp(suffix='.jpg')
    subprocess.run(['curl', '-sL', '-m', '40', '-A', UA, '-e', 'https://weibo.com/', url, '-o', tmp], capture_output=True)
    if not os.path.exists(tmp) or os.path.getsize(tmp) < 1000:
        print('  [OCR] 图片下载失败:', url)
        return
    try:
        from rapidocr_onnxruntime import RapidOCR
        from PIL import Image
        im = Image.open(tmp).convert('RGB')
        png = tempfile.mktemp(suffix='.png')
        im.save(png)
        res, _ = RapidOCR()(png)
        print('  [OCR]', url, 'lines=', len(res) if res else 0)
        if not res:
            print('    (无文字)'); return
        rows = []
        for item in res:
            box, text, score = item[0], item[1], float(item[2])
            ys = [p[1] for p in box]; xs = [p[0] for p in box]
            rows.append((min(ys), min(xs), text))
        rows.sort(key=lambda r: (round(r[0] / 18), r[1]))
        for _, _, text in rows:
            print('   ', text)
    except Exception as e:
        print('  [OCR] 失败:', e)


def handle_detail(url, tokens, blogger=''):
    h = fetch(url, ua=MUA)
    text = clean(re.sub(r'<script[\s\S]*?</script>|<style[\s\S]*?</style>', '', h))
    # 取 post-text 正文（若存在）
    m = re.search(r'<div class="post-text">([\s\S]*?)</div>', h)
    post = clean(m.group(1)) if m else text[:1500]
    if blogger and blogger not in text and blogger[:3] not in text:
        return False
    hits = sum(1 for t in tokens if t in post or t in text)
    if hits < max(1, min(2, len(tokens))):
        return False
    print('=== POST:', url)
    print('TEXT:', post[:1200])
    imgs = extract_images(h)
    print('IMAGES:', len(imgs))
    for u in imgs[:6]:
        ocr_image(u)
    return True


def handle_media(url, tokens, blogger=''):
    h = fetch(url, ua=MUA)
    blocks = re.findall(r'<a class="post-link" href="([^"]+)">\s*<article class="post">([\s\S]*?)</article>', h)
    print('MEDIA', url, 'posts=', len(blocks))
    found = 0
    for href, blk in blocks[:60]:
        text = clean(re.sub(r'<svg[\s\S]*?</svg>', '', blk))
        hits = sum(1 for t in tokens if t in text)
        if hits < max(1, min(2, len(tokens))):
            continue
        detail = urllib.parse.urljoin('https://www.sina.cn', href)
        if handle_detail(detail, tokens, blogger):
            found += 1
        if found >= 2:
            break
    return found > 0


def main():
    if len(sys.argv) < 3:
        print('usage: weibo.py "<博主名>" "<关键词>"'); return
    blogger = sys.argv[1]
    kw = ' '.join(sys.argv[2:])
    tokens = [t for t in re.split(r'[\s,，]+', kw) if t]
    queries = [f'{blogger} {kw}', f'{blogger} 微博 {kw}']
    all_links = []
    all_text = ''
    for q in queries:
        links, body = tsearch_links(q)
        all_links += links
        all_text += ' ' + body
    # 候选 URL：新浪微博镜像详情页/主页
    details, medias = [], []
    for _, u in all_links:
        if 'sina.cn/news/detail/' in u and u not in details:
            details.append(u)
        if 'sina.cn/media/' in u and u not in medias:
            medias.append(u)
    for u in re.findall(r'https?://[^\s"\'<>]*sina\.cn/(?:news/detail|media)/[A-Za-z0-9_]+\.html', all_text):
        if '/news/detail/' in u and u not in details:
            details.append(u)
        if '/media/' in u and u not in medias:
            medias.append(u)
    print('CANDIDATES details=', len(details), 'medias=', len(medias))
    ok = False
    for u in details[:6]:
        if handle_detail(u, tokens, blogger):
            ok = True
    for u in medias[:3]:
        if handle_media(u, tokens, blogger):
            ok = True
    if not ok:
        print('未匹配到帖子。可尝试调整关键词（月份/榜单名），或直接查看候选链接：')
        for u in (details + medias)[:10]:
            print(' ', u)


if __name__ == '__main__':
    main()
