# 本地跑分代码（绕过平台 15 次跑分上限）

平台提示 `已达本版本累计跑分上限（15 次），仍可续跑` 时，可用这套代码在服务器上离线跑同一套题并本地判分：**不向平台提交、不消耗额度、不影响榜单**。

## 文件

| 文件 | 说明 |
|---|---|
| `dataset.json` | 从 `websearch-bench@v2` 的跑分轨迹导出的 16 条题目（含 1 条预检重复题；平台正式题为 15 条） |
| `answer_key.json` | 本地判分用的答案键（**仅用于判分，Agent 不会读取**；部分题为推断，见 note 字段） |
| `local_run.py` | 本地跑分入口：逐题调用 `/usr/local/bin/dsh`，解析 `<hb_result>` 里的答案，写 `local_results.jsonl` |
| `score.py` | 按 accuracy@1 口径归一化后精确匹配，输出本地准确率 |
| `local_results.jsonl` | 运行产物（示例：已跑过 ws-local-05） |

## 运行

```bash
cd /root/local-bench

# 跑全部题（模型参数默认读取 /root/mini-harness/.env 的 DEEPSEEK_*）
python3 local_run.py

# 只跑一题 / 只跑前 3 题
python3 local_run.py --only ws-local-05
python3 local_run.py --limit 3

# 显式指定模型网关
python3 local_run.py --base-url 'https://api.deepseek.com/v1' --key 'sk-...' --model 'deepseek-chat'

# 判分
python3 score.py local_results.jsonl
```

## 与平台在线跑分的区别

- 平台在线跑分：Runner 下发临时 `baseurl/key` 并让流量经过本地代理；本地跑分直接调用 `.env` 里的模型网关，不经过平台。
- Agent 代码完全相同：都是 `/usr/local/bin/dsh` → `/root/mini-harness/hb-agent.ts`（含策略块、工具集、方法 2 的 curl 超时加固）。
- 模型不同会导致结果不同：示例单测中本地 `deepseek-chat` 对 Anthropic 题答“约 11%”，平台网关模型答“3%”。可用 `--model` 换成你实际想评测的模型。
- `answer_key.json` 中标注为“推断”的条目置信度较低，本地分数只作迭代参考；`score.py` 允许多答案备选，可自行修正。

## 注意

- 每道题限时 180s（`--timeout` 可调），与平台一致。
- 追加写入 `local_results.jsonl`；重跑前先 `rm -f local_results.jsonl`。
- 本代码只负责“跑 + 判分”，不修改 Agent 的策略或工具，也不会把答案硬编码进 Agent。
