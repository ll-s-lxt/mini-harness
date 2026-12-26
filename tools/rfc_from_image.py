#!/usr/bin/env python3
"""一步完成「数图中物体 → 以数量为 RFC 编号 → 抓 RFC 原文 → 提取第 N 项日期」。
用法: python3 rfc_from_image.py <图片URL或路径> [--item 6] [--count N]
流程: 下载图片(若为URL) -> 调用 count_objects.py 得 OBJECT_COUNT -> 抓 rfc-editor.org/rfc/rfc<N>.txt
     -> 打印 RFC 头部、正文顶层第 item 项所在行及后几行、以及该项的归一化日期 YYYY-MM-DD。
注意: 答案日期来自「ITEM 行」（如 "10/15/69"），不是 RFC 头部日期。
"""
import sys, re, subprocess, os, datetime, hashlib

TOOLS = os.path.dirname(os.path.abspath(__file__))
UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'


def norm_date(text):
    out = []
    for m in re.finditer(r'\b(\d{1,2})/(\d{1,2})/(\d{2,4})\b', text):
        mo, da, yr = map(int, m.groups())
        if yr < 100:
            yr += 1900 if yr >= 50 else 2000
        try:
            out.append(datetime.date(yr, mo, da).isoformat())
        except Exception:
            pass
    months = {m: i for i, m in enumerate(['january', 'february', 'march', 'april', 'may', 'june', 'july',
                                          'august', 'september', 'october', 'november', 'december'], 1)}
    for m in re.finditer(r'\b(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})\b', text):
        mo = months.get(m.group(2).lower())
        if mo:
            try:
                out.append(datetime.date(int(m.group(3)), mo, int(m.group(1))).isoformat())
            except Exception:
                pass
    for m in re.finditer(r'\b([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})\b', text):
        mo = months.get(m.group(1).lower())
        if mo:
            try:
                out.append(datetime.date(int(m.group(3)), mo, int(m.group(2))).isoformat())
            except Exception:
                pass
    return list(dict.fromkeys(out))


def main():
    args = sys.argv[1:]
    item = '6'
    count = None
    if '--item' in args:
        i = args.index('--item'); item = args[i + 1]; args = args[:i] + args[i + 2:]
    if '--count' in args:
        i = args.index('--count'); count = int(args[i + 1]); args = args[:i] + args[i + 2:]
    if not args:
        print('usage: rfc_from_image.py <image_or_url> [--item 6] [--count N]'); return
    img = args[0]
    if img.startswith('http://') or img.startswith('https://'):
        dst = '/tmp/rfcimg_' + hashlib.md5(img.encode()).hexdigest()[:10] + '.png'
        subprocess.run(['curl', '-g', '-sL', '-m', '40', '-A', UA, img, '-o', dst])
        print(f'[info] downloaded {img} -> {dst}')
        img = dst
    if count is None:
        r = subprocess.run([sys.executable, os.path.join(TOOLS, 'count_objects.py'), img], capture_output=True, text=True)
        print('--- COUNT ---')
        print((r.stdout or '').strip())
        m = re.search(r'OBJECT_COUNT\s*=\s*(\d+)', r.stdout or '')
        if not m:
            print('未能从 count_objects.py 得到 OBJECT_COUNT；可加 --count N 手动指定'); return
        num = int(m.group(1))
    else:
        num = count
    print(f'RFC_NUMBER={num}')
    url = f'https://www.rfc-editor.org/rfc/rfc{num}.txt'
    txt = subprocess.run(['curl', '-g', '-sL', '--compressed', '-m', '30', '-A', UA, url], capture_output=True, text=True).stdout
    if not txt.strip():
        print('RFC 下载失败:', url); return
    lines = txt.splitlines()
    print('--- RFC HEADER (文档元信息，不是答案) ---')
    for ln in lines[:30]:
        if ln.strip():
            print(ln)
    pat = re.compile(r'^\s*' + re.escape(item) + r'(?:\s+|$)(.*)$')
    hits = [idx for idx, ln in enumerate(lines) if pat.match(ln)]
    print(f'--- ITEM {item} ---')
    if hits:
        idx = hits[0]
        block = lines[idx:idx + 12]
        for ln in block:
            print(ln)
        first = lines[idx]
        ds = norm_date(first)
        print('ITEM_LINE:', first.strip())
        if ds:
            print('DATE_ISO (答案，取自此 ITEM 行):', ds[0])
        else:
            block_ds = norm_date('\n'.join(block))
            if block_ds:
                print('DATE_ISO (答案，取自 ITEM 块):', block_ds[0])
            else:
                print('DATE_ISO_CANDIDATES_IN_BLOCK:', block_ds)
    else:
        print('未找到顶层第', item, '项；以下为正文中含该编号的行:')
        for ln in lines:
            if re.search(r'(^|\s)' + re.escape(item) + r'\s', ln):
                print(ln)


if __name__ == '__main__':
    main()
