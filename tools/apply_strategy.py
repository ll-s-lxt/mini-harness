# -*- coding: utf-8 -*-
p = "/root/mini-harness/hb-agent.ts"
s = open(p, encoding="utf-8").read()
lines = s.split("\n")
start = end = None
for i, l in enumerate(lines):
    if "const searchStrategy = [" in l:
        start = i
    if start is not None and l.strip() == '].join("\\n");':
        end = i
        break
print("start,end =", start, end)
if start is None or end is None:
    raise SystemExit("NOT FOUND")
new_block = open("/root/strategy_block.ts", encoding="utf-8").read().rstrip("\n").split("\n")
lines[start:end+1] = new_block
open(p, "w", encoding="utf-8").write("\n".join(lines))
print("patched. total lines:", len(lines), "new block lines:", len(new_block))
