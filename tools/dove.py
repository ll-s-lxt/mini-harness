#!/usr/bin/env python3
"""Dove's Guide（教堂钟）查询工具。
用法: python3 dove.py "<地点/教堂关键词>" [--year 2009]
流程：下载 towers.csv 定位 TowerID -> 抓 /tower/<id>（钟、钟架表、简介）-> 抓 /updates.php?tower=<id>（完整更新日志，含日期/变更/Source）。
"""
import sys, re, html, csv, io, subprocess, os

UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'
CSV_PATH = '/tmp/dove_towers.csv'


def fetch(url):
    return subprocess.run(['curl', '-sL', '--compressed', '-m', '30', '-A', UA, url], capture_output=True, text=True).stdout


def clean(s):
    s = re.sub(r'<script[\s\S]*?</script>|<style[\s\S]*?</style>', '', s)
    s = re.sub(r'<[^>]+>', ' ', s)
    return re.sub(r'\s+', ' ', html.unescape(s)).strip()


def main():
    args = sys.argv[1:]
    year = ''
    if '--year' in args:
        i = args.index('--year'); year = args[i + 1]; args = args[:i] + args[i + 2:]
    kw = ' '.join(args).strip()
    if not kw:
        print('usage: dove.py "<place/church keywords>" [--year YYYY]'); return
    if not os.path.exists(CSV_PATH) or os.path.getsize(CSV_PATH) < 100000:
        data = fetch('https://dove.cccbr.org.uk/towers.csv?bells=all&ring_type=all')
        open(CSV_PATH, 'w', encoding='utf-8').write(data)
    rows = list(csv.DictReader(open(CSV_PATH, encoding='utf-8-sig', errors='ignore')))
    tokens = [t.lower() for t in kw.split() if t.lower() not in ('the', 'of', 'and')]
    hits = []
    for r in rows:
        blob = ' '.join([r.get('Place', ''), r.get('Place2', ''), r.get('Dedicn', ''), r.get('AltName', '')]).lower()
        score = sum(1 for t in tokens if t in blob)
        if score == len(tokens) and tokens:
            hits.append((score, r))
    if not hits:
        # 退化：任一词命中
        for r in rows:
            blob = ' '.join([r.get('Place', ''), r.get('Place2', ''), r.get('Dedicn', '')]).lower()
            if any(t in blob for t in tokens):
                hits.append((1, r))
    print('MATCHES:', len(hits))
    for _, r in hits[:8]:
        print(f"  TowerID={r.get('TowerID')} | {r.get('Place')} | {r.get('Place2')} | {r.get('Dedicn')} | bells={r.get('Bells')}")
    if not hits:
        return
    tid = hits[0][1]['TowerID']
    h = fetch(f'https://dove.cccbr.org.uk/tower/{tid}')
    print('=== TOWER', tid, '===')
    # 打印正文中的关键段落（Frames / Projects / Bells）
    text = re.sub(r'<script[\s\S]*?</script>|<style[\s\S]*?</style>', '', h)
    text = html.unescape(re.sub(r'<[^>]+>', '\n', text))
    text = re.sub(r'\n\s*\n+', '\n', text)
    idx = text.find('Rings')
    print(text[max(0, idx):idx + 3500] if idx >= 0 else text[:3500])
    print('=== TABLES (frames etc.) ===')
    for tb in re.findall(r'<table[\s\S]*?</table>', h):
        rows = []
        for tr in re.findall(r'<tr[\s\S]*?</tr>', tb):
            cells = [clean(c) for c in re.findall(r'<t[dh][^>]*>([\s\S]*?)</t[dh]>', tr)]
            rows.append(cells)
        flat = ' '.join(' '.join(r) for r in rows)
        if 'Layout' in flat or 'Frame' in flat:
            for cells in rows:
                print(' ', ' | '.join(cells))
    upd = fetch(f'https://dove.cccbr.org.uk/updates.php?tower={tid}&importance=minor')
    ut = re.sub(r'<script[\s\S]*?</script>|<style[\s\S]*?</style>', '', upd)
    ut = html.unescape(re.sub(r'<[^>]+>', '\n', ut))
    ut = re.sub(r'\n\s*\n+', '\n', ut)
    print('=== UPDATE LOG (full) ===')
    # 行式输出 Date/Change/Source
    for tr in re.findall(r'<tr[\s\S]*?</tr>', upd):
        cells = [clean(c) for c in re.findall(r'<t[dh][^>]*>([\s\S]*?)</t[dh]>', tr)]
        if len(cells) >= 3 and re.search(r'\d{4}', cells[0]):
            if not year or year in cells[0]:
                print(' ', ' | '.join(cells))


if __name__ == '__main__':
    main()
