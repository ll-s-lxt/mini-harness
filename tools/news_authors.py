#!/usr/bin/env python3
"""通用「高校/机构新闻列表 → 按关键词找文章 → 提取第一作者」工具。
用法: python3 news_authors.py <文章URL或列表URL> --grep "关键词1,关键词2" [--pages 45] [--max 12]
功能:
  1) 若给的是文章URL，会自动从站点首页/同栏目发现新闻列表页并翻页；
     若给的是列表页URL，直接翻页（自动识别 xxx.htm -> xxx/N.htm 分页）。
  2) 标题命中 grep 关键词的文章会被抓取正文，打印含「第一作者/通讯作者/第一完成人」的句子。
特点: 自动使用移动端 UA（很多高校站点对移动端不拦截），失败时回退桌面 UA。
"""
import sys, re, html, subprocess, hashlib, urllib.parse

MOBILE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1'
DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'
BLOCK_WORDS = ('禁止访问', '访问限制', '设置网络访问权限管控', '请连接校园网')


def fetch(url, timeout=20):
    for ua in (MOBILE_UA, DESKTOP_UA):
        r = subprocess.run(['curl', '-sL', '--compressed', '-m', str(timeout), '-A', ua, url], capture_output=True)
        raw = r.stdout or b''
        if not raw:
            continue
        txt = raw.decode('utf-8', 'ignore')
        if any(w in txt[:600] for w in BLOCK_WORDS) and len(txt) < 4000:
            continue
        return txt
    return ''


def plain(t):
    t = re.sub(r'<script.*?</script>', ' ', t, flags=re.S | re.I)
    t = re.sub(r'<style.*?</style>', ' ', t, flags=re.S | re.I)
    t = re.sub(r'<[^>]+>', ' ', t)
    t = html.unescape(t)
    return re.sub(r'\s+', ' ', t).strip()


def anchors(page, base):
    out = []
    for m in re.finditer(r'<a\b[^>]*href\s*=\s*["\']([^"\']+)["\'][^>]*>(.*?)</a>', page, re.S | re.I):
        href = m.group(1).strip()
        if href.startswith(('javascript:', '#', 'mailto:')):
            continue
        full = urllib.parse.urljoin(base, href)
        inner = m.group(2)
        tm = re.search(r'\btitle\s*=\s*["\']([^"\']+)["\']', m.group(0), re.I)
        title = html.unescape(tm.group(1)).strip() if tm else plain(inner)
        title = re.sub(r'\s+', ' ', title).strip()
        out.append((full, title))
    return out


def looks_article(u):
    return bool(re.search(r'/info/\d+/\d+\.htm|/content/\d+|/article/|/detail', u)) or bool(re.search(r'\d{4,}\.htm$', u))


def article_links(page, base, host):
    res = []
    seen = set()
    for full, title in anchors(page, base):
        if urllib.parse.urlparse(full).netloc != host:
            continue
        if full in seen:
            continue
        if looks_article(full):
            seen.add(full)
            res.append((full, title))
    return res


def paginate(list_url, pages):
    """根据 xxx.htm -> xxx/N.htm 规则抓取列表页所有分页"""
    base = list_url[:-4] if list_url.lower().endswith('.htm') else list_url.rstrip('/')
    first = fetch(list_url)
    if not first:
        return []
    # 找最大分页号
    nums = [int(m.group(1)) for m in re.finditer(re.escape(base) + r'/(\d+)\.htm', first)]
    # 有的站点分页链接是相对路径，如 zxxw/33.htm
    stem = list_url.rstrip('/').split('/')[-1]
    stem = re.sub(r'\.htm.*$', '', stem)
    if stem:
        nums += [int(m.group(1)) for m in re.finditer(re.escape(stem) + r'/(\d+)\.htm', first)]
    maxp = min(max(nums) if nums else 0, pages)
    out = [first]
    for i in range(1, maxp + 1):
        t = fetch(f'{base}/{i}.htm')
        if t:
            out.append(t)
    return out


def discover_lists(article_url, host):
    """从站点首页找可能的新闻列表页，优先返回包含同栏目文章链接的列表"""
    p = urllib.parse.urlparse(article_url)
    m = re.match(r'(/info/\d+/)', p.path)
    col = m.group(1) if m else None
    root = f'{p.scheme}://{p.netloc}/'
    home = fetch(root)
    cands = []
    if home:
        for full, title in anchors(home, root):
            if urllib.parse.urlparse(full).netloc != host:
                continue
            if '/info/' in full or full.rstrip('/') == root.rstrip('/'):
                continue
            if not re.search(r'\.(htm|html|shtml)$', full):
                continue
            if any(k in title for k in ('新闻', '动态', '更多', '中心', '学术', '科研', '通知', '公告')) or \
               re.search(r'(xw|news|dt|zxdt|zxxw|list|index/)[^/]*\.htm', full):
                if full not in cands:
                    cands.append(full)
    scored = []
    for c in cands[:20]:
        page = fetch(c)
        if not page:
            continue
        links = article_links(page, c, host)
        if not links:
            continue
        same = sum(1 for u, _ in links if col and col in u)
        scored.append((same, len(links), c))
    scored.sort(reverse=True)
    return [c for _, _, c in scored[:3]]


def extract_authors(text):
    sents = re.split(r'(?<=[。！？；])', text)
    keys = ('第一作者', '通讯作者', '第一完成人', '指导教师', '导师')
    out = []
    for s in sents:
        if any(k in s for k in keys) and 4 <= len(s) <= 700:
            s = s.strip()
            if s not in out:
                out.append(s[:400])
    return out[:8]


def author_names(text):
    names = []
    for m in re.finditer(r'([\u4e00-\u9fa5]{2,4})(?:同学|博士研究生|博士|教师|老师|副教授|教授|讲师|硕士)?(?:在.{0,30}?)?以第一作者', text):
        n = m.group(1)
        for _ in range(3):
            n2 = re.sub(r'^(?:我院|该院|学院|信息工程学院|我校|由|和|与|教师|老师|教授|副教授|讲师|博士生|博士|硕士生|硕士|研究生|同学|生|级|的|在|，|,|、|\s)+', '', n)
            if n2 == n:
                break
            n = n2
        if 2 <= len(n) <= 4 and n not in names:
            names.append(n)
    return names


def main():
    args = sys.argv[1:]
    if not args:
        print('usage: news_authors.py <url> --grep "kw1,kw2" [--pages 45] [--max 12]'); return
    url = args[0]
    grep = []
    pages, maxn = 45, 12
    i = 1
    while i < len(args):
        k = args[i]
        v = args[i + 1] if i + 1 < len(args) else ''
        if k == '--grep':
            grep = [x.strip().lower() for x in re.split(r'[,，]', v) if x.strip()]
        elif k == '--pages':
            pages = int(v)
        elif k == '--max':
            maxn = int(v)
        i += 2
    host = urllib.parse.urlparse(url).netloc
    lists = []
    if looks_article(url):
        lists = discover_lists(url, host)
        if not lists:
            print('[warn] 未能自动发现新闻列表页，尝试把输入当列表页处理')
            lists = [url]
    else:
        lists = [url]
    print('[info] list pages:', lists)
    items = []
    seen = set()
    for lu in lists:
        for page in paginate(lu, pages):
            for full, title in article_links(page, lu, host):
                if full in seen:
                    continue
                seen.add(full)
                items.append((full, title))
        if len(items) > 800:
            break
    print(f'[info] total article links: {len(items)}')
    if not items:
        print('[warn] 列表页未解析到文章链接'); return
    hits = [(u, t) for u, t in items if (not grep) or any(g in (t or '').lower() for g in grep)]
    if not hits:
        print('[warn] 没有标题命中关键词，前 15 条标题如下：')
        for u, t in items[:15]:
            print(' -', t[:80], '|', u)
        return
    print(f'[info] {len(hits)} articles matched keyword(s) {grep}')
    for u, t in hits[:maxn]:
        print('\n=====', t[:100], '|', u)
        page = fetch(u)
        if not page:
            print('  (抓取失败)')
            continue
        # 正文取 <body> 或全文
        body = page
        bm = re.search(r'<body[^>]*>(.*)</body>', page, re.S | re.I)
        if bm:
            body = bm.group(1)
        text = plain(body)
        # 去掉超长导航前缀：找标题在正文中的位置
        if t and t[:12] in text:
            text = text[max(0, text.find(t[:12]) - 50):]
        auth = extract_authors(text)
        nm = author_names(text)
        if nm:
            print('  FIRST_AUTHOR_NAMES:', ' / '.join(nm))
        if auth:
            for s in auth:
                print('  >>', s)
        else:
            print('  (正文未出现第一作者相关句子) 片段:', text[:300])
        # 若题目关键词也在正文，打印相关句
        for g in grep:
            for m in re.finditer(r'[^。！？]{0,60}' + re.escape(g) + r'[^。！？]{0,80}', text, re.I):
                print('  [kw]', m.group(0).strip()[:200])
                break


if __name__ == '__main__':
    main()
