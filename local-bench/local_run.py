#!/usr/bin/env python3
"""本地跑分：绕过平台 15 次跑分上限，直接调用 dsh/hb-agent 跑题库并本地判分。

用法（在服务器上）：
  python3 /root/local-bench/local_run.py --env-file /root/mini-harness/.env
  python3 /root/local-bench/local_run.py --limit 3          # 只跑前 3 题
  python3 /root/local-bench/local_run.py --only ws-local-05 # 只跑一题

说明：
  - 模型调用走 --base-url/--key/--model（默认读 .env 的 DEEPSEEK_*），不再经过平台 Runner 代理；
  - 每次调用和平台在线跑分走的是同一份 hb-agent.ts（含同样的策略块与工具、命令超时加固）；
  - 结果写 local_results.jsonl，再调用 score.py 得到本地准确率。
"""
import argparse
import json
import os
import re
import subprocess
import time
from pathlib import Path

BASE = Path(__file__).resolve().parent


def parse_env(path: str) -> dict:
    out = {}
    p = Path(path)
    if p.exists():
        for line in p.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            out[k.strip()] = v.strip().strip('"').strip("'")
    return out


def extract_answer(stdout: str) -> str:
    m = re.search(r"<hb_result>\s*(\{.*?\})\s*</hb_result>", stdout, re.S)
    if not m:
        return ""
    try:
        return json.loads(m.group(1)).get("answer", "")
    except Exception:
        return ""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dataset", default=str(BASE / "dataset.json"))
    ap.add_argument("--agent", default="/usr/local/bin/dsh")
    ap.add_argument("--base-url", default=None)
    ap.add_argument("--key", default=None)
    ap.add_argument("--model", default=None)
    ap.add_argument("--env-file", default="/root/mini-harness/.env")
    ap.add_argument("--timeout", type=int, default=180)
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--only", default=None)
    ap.add_argument("--out", default=str(BASE / "local_results.jsonl"))
    args = ap.parse_args()

    env = parse_env(args.env_file)
    base_url = args.base_url or env.get("DEEPSEEK_BASE_URL") or "https://api.deepseek.com/v1"
    if base_url.rstrip("/").endswith("api.deepseek.com"):
        base_url = base_url.rstrip("/") + "/v1"
    key = args.key or env.get("DEEPSEEK_API_KEY") or os.environ.get("DEEPSEEK_API_KEY", "")
    model = args.model or env.get("DEEPSEEK_MODEL") or "deepseek-chat"
    if not key:
        raise SystemExit("缺少 API Key：请用 --key 指定，或在 .env / 环境变量中设置 DEEPSEEK_API_KEY")

    tasks = json.loads(Path(args.dataset).read_text(encoding="utf-8"))
    if args.only:
        tasks = [t for t in tasks if t["id"] == args.only]
    if args.limit:
        tasks = tasks[: args.limit]

    results = []
    for i, t in enumerate(tasks, 1):
        cmd = [args.agent, "--baseurl", base_url, "--key", key, "--model", model, "prompt", t["prompt"]]
        print(f"[{i}/{len(tasks)}] {t['id']} 开始", flush=True)
        t0 = time.time()
        try:
            p = subprocess.run(cmd, capture_output=True, text=True, timeout=args.timeout, cwd=str(BASE))
            answer = extract_answer(p.stdout)
            status = "ok" if answer else "no_answer"
            err = p.stderr[-500:] if p.returncode else ""
        except subprocess.TimeoutExpired:
            answer, status, err = "", "timeout", "timeout"
        row = {
            "id": t["id"],
            "prompt": t["prompt"],
            "answer": answer,
            "status": status,
            "seconds": round(time.time() - t0, 1),
            "error": err,
        }
        results.append(row)
        with open(args.out, "a", encoding="utf-8") as f:
            f.write(json.dumps(row, ensure_ascii=False) + "\n")
        print(f"[{i}/{len(tasks)}] {t['id']} {status} {time.time()-t0:.1f}s | {answer[:100]}", flush=True)

    print(f"\n结果已写入 {args.out}，运行 python3 {BASE/'score.py'} {args.out} 判分")


if __name__ == "__main__":
    main()
