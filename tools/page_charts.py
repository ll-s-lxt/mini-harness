#!/usr/bin/env python3
"""通用「网页折线图分析」工具：给一个文章/博客 URL，自动提取页面里的图片，
识别其中的双曲线折线图（自动检测两种主色曲线 + 坐标轴刻度标定），
输出每个整数 x 处哪条曲线更高。
用法: python3 page_charts.py <文章URL> [--n 10] [--max 25]
"""
import sys, os, re, subprocess, hashlib, urllib.parse
import cv2, numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import chart_compare as cc

UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'
HUE_NAMES = [('red', 2), ('orange', 12), ('green', 60), ('blue', 105), ('purple', 140)]


def fetch(url, dst):
    subprocess.run(['curl', '-g', '-sL', '--compressed', '-m', '45', '-A', UA, url, '-o', dst])
    try:
        return open(dst, 'rb').read()
    except Exception:
        return b''


def extract_images(html, base):
    urls = []
    for m in re.finditer(r'(?:src|data-src|data-original|data-lazy-src|href)\s*=\s*["\']([^"\']+?\.(?:png|jpe?g|webp)(?:\?[^"\']*)?)["\']', html, re.I):
        urls.append(m.group(1))
    for m in re.finditer(r'srcset\s*=\s*["\']([^"\']+)["\']', html, re.I):
        for part in m.group(1).split(','):
            u = part.strip().split(' ')[0]
            if re.search(r'\.(png|jpe?g|webp)', u, re.I):
                urls.append(u)
    for m in re.finditer(r'https?://[^\s"\'<>()]+\.(?:png|jpe?g|webp)', html, re.I):
        urls.append(m.group(0))
    out = []
    for u in urls:
        u = u.strip()
        if not u or u.startswith('data:'):
            continue
        if u.startswith('//'):
            u = 'https:' + u
        elif not u.startswith('http'):
            u = urllib.parse.urljoin(base, u)
        if re.search(r'(logo|icon|avatar|sprite|favicon|badge|spinner|emoji|button|banner)', u, re.I):
            continue
        if u not in out:
            out.append(u)
    return out


def auto_colors(im):
    """在绘图区内检测占比最高的两种饱和色相，返回 [(name, (lo,hi)), ...]"""
    hsv = cv2.cvtColor(im, cv2.COLOR_BGR2HSV)
    box = cc.find_plot_box(im)
    if not box:
        return []
    left, right, top, bottom = box
    sub = hsv[top + 2:bottom - 1, left + 2:right - 1]
    H, S, V = sub[:, :, 0], sub[:, :, 1], sub[:, :, 2]
    m = (S > 90) & (V > 70)
    if m.sum() < 50:
        return []
    hist = np.bincount(H[m], minlength=180).astype(float)
    hist = np.convolve(np.r_[hist[-4:], hist, hist[:4]], np.ones(7) / 7, mode='valid')
    peaks = []
    for i in range(180):
        win = [hist[(i + d) % 180] for d in range(-8, 9)]
        if hist[i] >= max(win) and hist[i] > 0.03 * hist.max():
            if all(abs(((i - p + 90) % 180) - 90) > 15 for p in peaks):
                peaks.append(i)
    peaks = sorted(peaks, key=lambda p: -hist[p])[:2]
    out = []
    for p in peaks:
        name = None
        if 5 <= p <= 20:
            name = 'orange'
        elif p <= 4 or p >= 172:
            name = 'red'
        elif 35 <= p <= 85:
            name = 'green'
        elif 90 <= p <= 120:
            name = 'blue'
        elif 122 <= p <= 165:
            name = 'purple'
        if name and name not in [x[0] for x in out]:
            out.append((name, cc.COLOR_RANGES[name]))
        elif not name:
            lo = (max(0, p - 10), 90, 60)
            hi = (min(179, p + 10), 255, 255)
            out.append((f'hue{p}', (lo, hi)))
    return out


def analyze_image(path, n):
    im = cv2.imread(path)
    if im is None:
        return None
    h, w = im.shape[:2]
    if h < 120 or w < 160:
        return None
    box = cc.find_plot_box(im)
    if not box:
        return None
    left, right, top, bottom = box
    cols = auto_colors(im)
    if len(cols) < 2:
        return None
    hsv = cv2.cvtColor(im, cv2.COLOR_BGR2HSV)
    traces = {}
    for name, (lo, hi) in cols:
        mask = cv2.inRange(hsv, np.array(lo), np.array(hi))
        ys, xs = np.where(mask > 0)
        tr = cc.trace_curve(xs, ys, left + 1, right - 1, top + 1, bottom - 1)
        if len(tr) >= 10:
            traces[name] = tr
    if len(traces) < 2:
        return None
    a, b, src = cc.x_calibration(im, box)
    higher = {c: [] for c in traces}
    yvals = {}
    for v in range(1, n + 1):
        x = int(round(a * v + b))
        yv = {}
        for c, tr in traces.items():
            cand = [yy for xx, yy in tr.items() if abs(xx - x) <= 3]
            if cand:
                yv[c] = float(np.median(cand))
        if len(yv) < 2:
            continue
        yvals[v] = yv
        s = sorted(yv.values())
        if abs(s[1] - s[0]) > 2.0:
            higher[min(yv, key=yv.get)].append(v)
    if len(yvals) < 3:
        return None
    return {'w': w, 'h': h, 'box': box, 'colors': list(traces.keys()), 'calib': (a, b, src),
            'yvals': yvals, 'higher': higher}


def main():
    args = sys.argv[1:]
    if not args:
        print('usage: page_charts.py <article_url> [--n 10] [--max 25]'); return
    url = args[0]
    n, maxn = 10, 25
    i = 1
    while i < len(args):
        if args[i] == '--n': n = int(args[i + 1])
        elif args[i] == '--max': maxn = int(args[i + 1])
        i += 2
    key = hashlib.md5(url.encode()).hexdigest()[:10]
    html_path = f'/tmp/page_{key}.html'
    raw = fetch(url, html_path)
    html = raw.decode('utf-8', 'ignore')
    imgs = extract_images(html, url)[:maxn]
    print(f'[info] page {url} html={len(raw)} bytes, candidate images={len(imgs)}')
    best = None
    for idx, iu in enumerate(imgs):
        ip = f'/tmp/pg_{key}_{idx}.img'
        fetch(iu, ip)
        try:
            r = analyze_image(ip, n)
        except Exception as e:
            r = None
        if not r:
            continue
        print(f'\n### CHART IMAGE: {iu}')
        print(f"[info] image {r['w']}x{r['h']}, plot box={r['box']}, colors={r['colors']}, calib={r['calib'][2]} x_px={r['calib'][0]:.2f}*v+{r['calib'][1]:.1f}")
        for v in range(1, n + 1):
            if v in r['yvals']:
                yv = r['yvals'][v]
                parts = ' | '.join(f'{c}={yv[c]:.1f}' for c in r['colors'] if c in yv)
                s = sorted(yv.values())
                top_c = 'tie' if abs(s[1] - s[0]) <= 2.0 else min(yv, key=yv.get)
                print(f'  x={v:2d} | {parts:38s} | {top_c}')
        print('== 各颜色曲线更高的整数 x 值 ==')
        for c in r['colors']:
            print(f'  {c}: {r["higher"].get(c, [])}')
        if best is None or len(r['yvals']) > len(best[1]['yvals']):
            best = (iu, r)
    if best:
        print('\n== BEST CHART ==')
        print('IMAGE:', best[0])
        for c in best[1]['colors']:
            print(f'  {c}: {best[1]["higher"].get(c, [])}')
    else:
        print('[warn] 未在页面图片中检测到可分析的双曲线折线图')


if __name__ == '__main__':
    main()
