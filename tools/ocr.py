#!/usr/bin/env python3
"""通用图片文字识别（海报/截图/榜单/表格）。用法: python3 ocr.py <图片路径或URL> [--crop x0,y0,x1,y1] [--scale N]
输出按版面从上到下排列的识别文本行，每行附带置信度。"""
import sys, os, subprocess, tempfile
from rapidocr_onnxruntime import RapidOCR

def load(src):
    if src.startswith('http'):
        out = tempfile.mktemp(suffix=os.path.splitext(src.split('?')[0])[1] or '.jpg')
        subprocess.run(['curl','-sL','-m','40','-A','Mozilla/5.0','-e','https://weibo.com/',src,'-o',out],check=False)
        return out
    return src

def main():
    args = sys.argv[1:]
    if not args:
        print('usage: ocr.py <image|url> [--crop x0,y0,x1,y1] [--scale N]'); return
    src = load(args[0])
    from PIL import Image
    im = Image.open(src).convert('RGB')
    W,H = im.size
    if '--crop' in args:
        x0,y0,x1,y1 = [float(v) for v in args[args.index('--crop')+1].split(',')]
        if max(x0,x1,y0,y1) <= 1.0:
            box = (int(x0*W),int(y0*H),int(x1*W),int(y1*H))
        else:
            box = (int(x0),int(y0),int(x1),int(y1))
        im = im.crop(box)
    if '--scale' in args:
        s = float(args[args.index('--scale')+1])
        im = im.resize((int(im.width*s), int(im.height*s)), Image.LANCZOS)
    tmp = tempfile.mktemp(suffix='.png')
    im.save(tmp)
    engine = RapidOCR()
    res, _ = engine(tmp)
    print(f'IMAGE={src} SIZE={W}x{H} LINES={len(res) if res else 0}')
    if not res:
        print('NO_TEXT'); return
    rows = []
    for item in res:
        box, text, score = item[0], item[1], float(item[2])
        ys = [p[1] for p in box]; xs = [p[0] for p in box]
        rows.append((min(ys), min(xs), text, score))
    rows.sort(key=lambda r: (round(r[0]/18), r[1]))
    for _, _, text, score in rows:
        print(f'{text}')

if __name__ == '__main__':
    main()
