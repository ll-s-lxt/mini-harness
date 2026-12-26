#!/usr/bin/env python3
"""本地判分：按 accuracy@1 口径，对每题答案做归一化后精确匹配。"""
import json
import re
import sys
from pathlib import Path

BASE = Path(__file__).resolve().parent


def load_key(path=None):
    return json.loads((Path(path) if path else BASE / "answer_key.json").read_text(encoding="utf-8"))


def norm(s: str) -> str:
    s = str(s or "")
    # 去掉括号补充说明（含中文/英文括号）
    s = re.sub(r"[（(][^）)]*[）)]", "", s)
    s = s.lower()
    s = s.replace("约", "").replace("第", "").replace("个", "")
    s = re.sub(r"[\s“”\"'，,。；;、：:！!？?\[\]【】._\-—]", "", s)
    return s


def parts(s: str):
    s = re.sub(r"[（(][^）)]*[）)]", "", str(s or ""))
    return [norm(x) for x in re.split(r"[；;、,，\n]+", s) if norm(x)]


def match(answer: str, expected: str) -> bool:
    """多小问：每个期望片段都要在实际答案里出现（允许顺序不同、允许包含）。"""
    a = parts(answer)
    e = parts(expected)
    if not e:
        return False
    for x in e:
        if not any(x in y or y in x for y in a):
            return False
    return True


def score_answer(task_id: str, answer: str, key=None) -> tuple[bool, str]:
    key = key or load_key()
    item = key.get(task_id)
    if not item:
        return False, "答案键缺失"
    candidates = [item["answer"]] + list(item.get("alternatives") or [])
    for c in candidates:
        if match(answer, c):
            return True, c
    return False, "不匹配；期望: " + " / ".join(candidates)


def main():
    results = Path(sys.argv[1]) if len(sys.argv) > 1 else BASE / "local_results.jsonl"
    key = load_key()
    total = correct = 0
    rows = []
    for line in results.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        r = json.loads(line)
        ok, detail = score_answer(r["id"], r.get("answer", ""), key)
        r["correct"] = ok
        r["detail"] = detail
        rows.append(r)
        total += 1
        correct += int(ok)
        print(f"{r['id']}  {'OK ' if ok else 'BAD'}  {str(r.get('answer',''))[:60]}  {detail}")
    print(f"\n准确率: {correct}/{total} = {correct/total*100 if total else 0:.2f}%")
    (BASE / "local_scored.json").write_text(
        json.dumps(rows, ensure_ascii=False, indent=2), encoding="utf-8"
    )


if __name__ == "__main__":
    main()
