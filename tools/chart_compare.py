#!/usr/bin/env python3
"""通用折线图曲线比较工具：识别图中不同颜色的曲线，判断在每个 x 刻度处哪条线更高。
用途：回答"前N个epoch橙色曲线高于蓝色曲线的有哪些"这类图表题。
用法:
  python3 chart_compare.py <图片> [--colors blue,orange] [--n 10]
原理: HSV 颜色分割提取各色曲线 -> 用坐标轴刻度标签(OCR)或刻度线标定 x 轴像素映射
      -> 在整数 x 处取各色曲线 y 中位值 -> 比较高低(y 越小越高)。
"""
import sys, re, cv2, numpy as np

# matplotlib 默认配色在 HSV 空间的大致范围 (OpenCV: H 0-179, S/V 0-255)
COLOR_RANGES = {
    "blue":   ((95, 80, 60), (115, 255, 255)),
    "orange": ((5, 120, 120), (20, 255, 255)),
    "green":  ((35, 80, 60), (85, 255, 255)),
    "red":    ((0, 120, 80), (10, 255, 255)),
    "purple": ((125, 60, 60), (160, 255, 255)),
}


def find_plot_box(im):
    """返回绘图区 (left, right, top, bottom) 像素坐标，找不到返回 None。"""
    h, w = im.shape[:2]
    gray = cv2.cvtColor(im, cv2.COLOR_BGR2GRAY)
    dark = (gray < 110).astype(np.uint8)
    rows = dark.sum(axis=1)
    r_idx = [i for i in range(h) if rows[i] > 0.45 * w]
    if not r_idx:
        return None
    top, bottom = min(r_idx), max(r_idx)
    xs_all = []
    for r in (top, bottom):
        xs_all.extend(np.where(dark[r] > 0)[0].tolist())
    if not xs_all:
        return None
    left, right = min(xs_all), max(xs_all)
    return (int(left), int(right), int(top), int(bottom))


def x_calibration(im, box):
    """返回 value->x 的线性映射 (a, b): x_px = a*value + b。优先用底部刻度数字 OCR，其次用刻度线。"""
    h, w = im.shape[:2]
    left, right, top, bottom = box
    a = b = None
    try:
        from rapidocr_onnxruntime import RapidOCR
        y0 = max(0, bottom)
        strip = im[y0:min(h, bottom + 34), :]
        res, _ = RapidOCR()(strip)
        pts = []
        for item in (res or []):
            boxp, txt, score = item[0], item[1], item[2]
            t = str(txt).strip().replace(',', '')
            if re.fullmatch(r'-?\d+(\.\d+)?', t):
                xs = [p[0] for p in boxp]
                cx = (min(xs) + max(xs)) / 2.0
                pts.append((float(t), cx))
        pts = sorted(set(pts))
        if len(pts) >= 2:
            vals = np.array([p[0] for p in pts]); cxs = np.array([p[1] for p in pts])
            A = np.vstack([vals, np.ones_like(vals)]).T
            a, b = np.linalg.lstsq(A, cxs, rcond=None)[0]
    except Exception:
        pass
    if a is not None and abs(a) > 1e-6:
        return float(a), float(b), 'ocr'
    dark = (cv2.cvtColor(im, cv2.COLOR_BGR2GRAY) < 110).astype(np.uint8)
    band = dark[min(h - 1, bottom + 1):min(h, bottom + 7), :].sum(axis=0)
    xs = np.where(band >= 2)[0]
    groups = []
    for x in xs:
        if groups and x - groups[-1][-1] <= 2:
            groups[-1].append(x)
        else:
            groups.append([x])
    centers = [float(np.mean(g)) for g in groups]
    if len(centers) >= 2:
        step_px = (centers[-1] - centers[0]) / (len(centers) - 1)
        step_val = 5 if len(centers) - 1 in (6,) else (5 if (len(centers) - 1) % 5 == 0 and len(centers) > 3 else 1)
        a = step_px / step_val
        b = centers[0]
        return float(a), float(b), 'ticks'
    return 1.0, float(left), 'fallback'


def trace_curve(xs, ys, x_lo, x_hi, y_lo, y_hi):
    """按列跟踪曲线：返回 {x: y_median}，自动忽略图例等远离主曲线的离群像素。"""
    keep = (xs >= x_lo) & (xs <= x_hi) & (ys >= y_lo) & (ys <= y_hi)
    xs, ys = xs[keep], ys[keep]
    if len(xs) == 0:
        return {}
    by_x = {}
    for x, y in zip(xs, ys):
        by_x.setdefault(int(x), []).append(int(y))
    out = {}
    prev = None
    for x in sorted(by_x):
        cand = sorted(by_x[x])
        clusters = [[cand[0]]]
        for y in cand[1:]:
            if y - clusters[-1][-1] <= 6:
                clusters[-1].append(y)
            else:
                clusters.append([y])
        meds = [float(np.median(c)) for c in clusters]
        if prev is None:
            y = meds[0]
        else:
            y = min(meds, key=lambda m: abs(m - prev))
            if abs(y - prev) > 60:
                continue
        out[x] = y
        prev = y
    return out


def compute(img_path, colors, n):
    """返回 dict: {ok, box, calib, higher:{color:[int]}, yvals:{value:{color:y}}}"""
    res = {'ok': False, 'box': None, 'calib': None, 'higher': {}, 'yvals': {}}
    im = cv2.imread(img_path)
    if im is None:
        return res
    h, w = im.shape[:2]
    hsv = cv2.cvtColor(im, cv2.COLOR_BGR2HSV)
    box = find_plot_box(im)
    if box:
        left, right, top, bottom = box
    else:
        left, right, top, bottom = 0, w - 1, 0, h - 1
    res['box'] = (left, right, top, bottom, w, h)
    color_pts = {}
    for c in colors:
        if c not in COLOR_RANGES:
            continue
        lo, hi = COLOR_RANGES[c]
        mask = cv2.inRange(hsv, np.array(lo), np.array(hi))
        ys, xs = np.where(mask > 0)
        if len(xs) == 0:
            continue
        tr = trace_curve(xs, ys, left + 1, right - 1, top + 1, bottom - 1)
        if tr:
            color_pts[c] = tr
    if len(color_pts) < 2:
        res['colors_found'] = list(color_pts.keys())
        return res
    a, b, src = x_calibration(im, (left, right, top, bottom))
    res['calib'] = (a, b, src)
    higher = {c: [] for c in color_pts}
    for v in range(1, n + 1):
        x = int(round(a * v + b))
        yvals = {}
        for c, tr in color_pts.items():
            cand = [(abs(xx - x), yy) for xx, yy in tr.items() if abs(xx - x) <= 3]
            if cand:
                yvals[c] = float(np.median([yy for _, yy in cand]))
        if len(yvals) < 2:
            continue
        res['yvals'][v] = yvals
        vals_sorted = sorted(yvals.values())
        tie = len(vals_sorted) >= 2 and abs(vals_sorted[1] - vals_sorted[0]) <= 2.0
        if not tie:
            top_c = min(yvals, key=yvals.get)
            higher[top_c].append(v)
    res['higher'] = higher
    res['ok'] = True
    res['colors_found'] = list(color_pts.keys())
    return res


def analyze(img_path, colors, n):
    im = cv2.imread(img_path)
    if im is None:
        print("cannot read image"); return
    res = compute(img_path, colors, n)
    if not res['box']:
        print("cannot read image"); return
    left, right, top, bottom, w, h = res['box']
    print(f"[info] image {w}x{h}, plot box left={left} right={right} top={top} bottom={bottom}")
    for c in colors:
        pass
    if not res['ok']:
        print(f"[warn] 少于2种颜色可追踪 (found={res.get('colors_found')})，无法比较"); return
    a, b, src = res['calib']
    print(f"[info] x calibration ({src}): x_px = {a:.3f}*value + {b:.1f}")
    cs = res['colors_found']
    print("\nvalue | " + " | ".join(f"{c}_y(px,小=高)" for c in cs) + " | 更高")
    print("-" * 64)
    higher = res['higher']
    for v in range(1, n + 1):
        if v not in res['yvals']:
            continue
        yvals = res['yvals'][v]
        vals_sorted = sorted(yvals.values())
        tie = len(vals_sorted) >= 2 and abs(vals_sorted[1] - vals_sorted[0]) <= 2.0
        top_c = min(yvals, key=yvals.get)
        parts = " | ".join(f"{c}={yvals[c]:.1f}" for c in cs if c in yvals)
        print(f"  {v:2d}  | {parts:38s} | {'tie' if tie else top_c}")
    print("\n== 各颜色曲线更高的整数 x 值 ==")
    for c in cs:
        print(f"  {c}: {higher.get(c, [])}")


def download(url):
    import subprocess, hashlib
    dst = '/tmp/chart_' + hashlib.md5(url.encode()).hexdigest()[:10] + '.png'
    subprocess.run(['curl', '-g', '-sL', '--compressed', '-m', '40', '-A', 'Mozilla/5.0', url, '-o', dst])
    return dst


def main():
    args = sys.argv[1:]
    if not args:
        print("usage: chart_compare.py <image> [--colors blue,orange] [--n 10]"); return
    img = args[0]
    if img.startswith('http://') or img.startswith('https://'):
        dst = download(img)
        print(f'[info] downloaded {img} -> {dst}')
        img = dst
    colors = ["blue", "orange"]
    n = 10
    i = 1
    while i < len(args):
        if args[i] == "--colors":
            colors = [x.strip() for x in args[i + 1].split(",")]
        elif args[i] == "--n":
            n = int(args[i + 1])
        i += 2
    analyze(img, colors, n)


if __name__ == '__main__':
    main()
