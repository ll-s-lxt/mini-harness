#!/usr/bin/env python3
"""通用图片物体计数：HSV 主色聚类 + 连通域 + 面积过滤。
用于数出图中彼此颜色不同的离散彩色物体（骰子、彩色图标、色块等）。
不硬编码任何具体数量。高光/阴影产生的伪色块面积远小于物体主体，会被过滤。
用法: python3 count_objects.py <image>"""
import sys, cv2, numpy as np

def main():
    if len(sys.argv) < 2:
        print("usage: count_objects.py <image>"); return
    im = cv2.imread(sys.argv[1])
    if im is None:
        print("cannot read image"); return
    h, w = im.shape[:2]
    hsv = cv2.cvtColor(im, cv2.COLOR_BGR2HSV)
    H, S, V = hsv[:,:,0], hsv[:,:,1], hsv[:,:,2]
    fg = ((S > 60) & (V > 60)).astype(np.uint8) * 255
    hist = np.bincount(H[fg > 0], minlength=180).astype(float)
    sm = np.convolve(hist, np.ones(9)/9, mode="same")
    peaks = []
    for i in range(4, 176):
        if sm[i] >= sm[i-1] and sm[i] > sm[i+1] and sm[i] > 250:
            if not peaks or i - peaks[-1] > 20:
                peaks.append(i)
            elif sm[i] > sm[peaks[-1]]:
                peaks[-1] = i
    clusters = []
    for p in peaks:
        band = cv2.inRange(H, max(0,p-18), min(179,p+18))
        band = cv2.bitwise_and(band, fg)
        band = cv2.morphologyEx(band, cv2.MORPH_CLOSE, np.ones((9,9), np.uint8))
        n, lab, stats, cent = cv2.connectedComponentsWithStats(band)
        areas = [int(stats[i, cv2.CC_STAT_AREA]) for i in range(1,n)
                 if stats[i, cv2.CC_STAT_AREA] > 400]
        if areas:
            clusters.append((p, max(areas), tuple(np.round(cent[int(np.argmax([stats[i, cv2.CC_STAT_AREA] for i in range(1,n) if stats[i, cv2.CC_STAT_AREA]>400]))]).astype(int))))
    maxa = max((a for _,a,_ in clusters), default=0)
    # 通用规则：物体主体色块面积 >= 最大色块的 25%；其余视为高光/阴影/噪点
    solid = [(p,a,c) for p,a,c in clusters if a >= maxa*0.25]
    # 结论放在第一行，避免工具结果被截断时丢失关键结论
    print(f"OBJECT_COUNT={len(solid)}")
    print(f"image size: {w}x{h}; color clusters: {len(clusters)}; solid: {len(solid)}")

if __name__ == "__main__":
    main()
