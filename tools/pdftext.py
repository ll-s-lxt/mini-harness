#!/usr/bin/env python3
"""通用 PDF 文本提取：优先 pypdf，失败则退回 zlib 原始流。无需联网安装。
用法: python3 pdftext.py <file.pdf> [keyword]
keyword 命中时只打印命中行上下文；始终在首行报告是否疑似中文乱码。"""
import sys, re, zlib

def via_pypdf(path):
    try:
        from pypdf import PdfReader
        r = PdfReader(path)
        return "\n".join((p.extract_text() or "") for p in r.pages)
    except Exception:
        return None

def via_zlib(path):
    data = open(path, "rb").read()
    def dec(s):
        try: return zlib.decompress(s)
        except Exception: return s
    out = []
    for m in re.finditer(rb"stream\r?\n(.*?)\r?\nendstream", data, re.S):
        d = dec(m.group(1))
        if b"beginbfchar" in d or b"beginbfrange" in d: continue
        for t in re.findall(rb"\((?:[^()\\]|\\.)*\)", d):
            s = t[1:-1]
            if s.strip(): out.append(s.decode("latin-1", "replace"))
    return "\n".join(out)

def main():
    if len(sys.argv) < 2:
        print("usage: pdftext.py <file.pdf> [keyword]"); return
    path = sys.argv[1]
    text = via_pypdf(path)
    src = "pypdf"
    if not text or len(text.strip()) < 20:
        text = via_zlib(path); src = "zlib"
    # 检测 CID 乱码：大量 CJK 兼容区/私用区字符
    garbage = len(re.findall(r"[\u3400-\u4dbf\ue000-\uf8ff]", text))
    cjk = len(re.findall(r"[\u4e00-\u9fff]", text))
    flag = "GARBLED_CJK" if garbage > 50 and garbage > cjk else "TEXT_OK"
    print(f"SOURCE={src} STATUS={flag} chars={len(text)}")
    kw = sys.argv[2] if len(sys.argv) > 2 else None
    if kw:
        lines = text.splitlines(); hit = 0
        for i, ln in enumerate(lines):
            if kw.lower() in ln.lower():
                hit = 1
                print("\n".join(lines[max(0,i-3):i+4])); print("---")
        if not hit: print("[no keyword hit]", kw)
    else:
        print(text)

if __name__ == "__main__":
    main()
