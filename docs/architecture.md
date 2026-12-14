# 架构与调用链

## 启动装配

```
main.ts
  ├─ loadEnvFile()
  ├─ loadPresets()            # presets.json + presets.local.json
  ├─ PresetRegistry.load()    # eager 激活全部 preset，失败只记录 broken
  ├─ new Agent()              # session / registry / loop / scope
  ├─ registry.select(agent, 初始 preset)
  │    └─ Agent.applyPreset() # 替换工具、prompt section、记录 session.presetId
  └─ TUI（TTY 默认）或 REPL
```

## 一次 TUI 输入发生了什么

```
TuiApp.submit()
  ├─ 以 "/" 开头 → runCommand()（/presets /tools /reload /reset …）
  └─ 普通输入 → runPrompt()
       ├─ resolveAttachments()                 # @文件 引用
       ├─ agent.chatDetailed(prompt, hooks)
       │    └─ AgentLoop.run()
       │         ├─ session.appendUser()
       │         └─ while turns < maxTurns
       │              ├─ model.complete(history, registry.list())
       │              │    ├─ projection.projectMessages()
       │              │    └─ projection.projectTools()
       │              ├─ 有 toolCall ?
       │              │    ├─ session.append(assistant + toolCall)
       │              │    ├─ onToolCall → TUI 立即渲染 running 状态
       │              │    ├─ dispatchToolCall()
       │              │    │    ├─ registry.get(name)
       │              │    │    ├─ scope.guardToolCall()
       │              │    │    ├─ tool.handler(args)
       │              │    │    └─ 异常 → 文本化
       │              │    ├─ onToolResult → TUI 更新 ✓/✖ 与输出
       │              │    └─ session.append(tool_result)
       │              └─ 无 toolCall → 收尾
       ├─ 追加 assistant 气泡
       └─ 追加 stats 系统行
```

## web_search 调用链

```
model tool_call: web_search({ queries: [...] })
  └─ dispatch → createWebSearchTool().handler()
       ├─ parseSearchArgs()                    # schema 之外的量值校验
       ├─ WebSearchService.search()
       │    ├─ createSearchProvider(env, config)
       │    │    ├─ config.providers / config.provider
       │    │    ├─ SEARCH_PROVIDERS / SEARCH_PROVIDER（逗号分隔）
       │    │    ├─ auto：360 + 搜狗 + 头条 + Bing + 已配置 key 的 Tavily/Serper
       │    │    ├─ 单个 → 直接使用该 provider
       │    │    └─ 多个 → FusedSearchProvider(slots)
       │    ├─ 每个 query 并发调用 provider.search()
       │    │    ├─ 中文 backend 内部串行 + 退避 + 重试，降低验证码概率
       │    │    └─ FusedSearchProvider 再并发调用所有可用 backend
       │    │         ├─ 部分失败 → 保留成功结果，记录 failures
       │    │         ├─ 全部失败 → 该 query 失败
       │    │         ├─ RRF / round-robin 融合
       │    │         └─ canonicalizeUrl 去重 + 元数据合并 + provider 标注
       │    ├─ 任一 query 失败 → 等全部结束 → 抛错
       │    └─ 跨 query round-robin + URL 规范化去重 + maxResults 截断
       └─ formatSearchOutput()                 # 后端标注 + 不可信告示 + 来源 + 引用要求
```

provider 缺 key 或未知时，工具**仍然注册**；单 provider 调用直接报错，多 provider 则跳过不可用项，全部不可用或该 query 全部失败才返回结构化错误。preset 不会因此变成 broken。所有网页请求经过 `webFetch()`：Runner 注入 `HTTP_PROXY/HTTPS_PROXY` 时走 undici 代理，失败自动回退直连；`MH_WEB_PROXY=off` 强制直连。

## web_fetch 调用链

```
model tool_call: web_fetch({ url })
  └─ dispatch → createWebFetchTool().handler()
       ├─ parseFetchArgs()                     # http(s)、非空、无凭据
       ├─ WebFetchService.fetch()
       │    ├─ parseFetchUrl()
       │    ├─ provider = createHttpFetchProvider()
       │    │    ├─ parseFetchUrl + 私网/DNS 检查（可配置 allowPrivateHosts）
       │    │    ├─ 手动跟随重定向（每跳都检查目标地址）
       │    │    ├─ 读取响应体，maxBytes 上限
       │    │    ├─ PDF？→ pdfjs + CMap 提取文本（含中文）
       │    │    ├─ Content-Type 检查（拒绝二进制）
       │    │    └─ 按 header/meta charset 解码
       │    ├─ looksLikeHtml() ?
       │    │    └─ renderHtml()               # 清洗 + HTML→Markdown
       │    └─ 按 maxOutputChars 截断正文
       └─ formatFetchOutput()                  # 最终 URL / 状态 / 不可信告示 / 引用要求
```

非 2xx 也作为结果返回（头部标注），而不是当作工具错误；二进制内容类型、私网地址、超时、重定向超限才会抛错。

## web_research 调用链

```
model tool_call: web_research({ queries, fetch_top, follow_pdf })
  └─ WebSearchService.search(queries)          # 与 web_search 相同的多 backend 融合
       ├─ 按查询相关性/文档线索排序来源，并优先不同域名
       ├─ 并发抓取前 fetch_top 个页面
       ├─ 扫描页面里的 .pdf 链接，自动跟进 follow_pdf 个 PDF
       ├─ buildExcerpt()：句中/段中命中查询词的窗口（简繁互配）
       └─ formatResearchOutput()：来源 + 页面正文摘录 + 失败降级
```

## financial_report 调用链

```
model tool_call: financial_report({ company, query })
  └─ EastmoneyService.resolve()                # 名称/代码 → 证券代码（港股/A股）
       ├─ listAnnouncements()                  # 公告列表
       ├─ selectAnnouncements()                # 标题中的公告类型/年份/关键词排序
       ├─ detail()                             # 公告正文 + attach_url PDF
       ├─ WebFetchService.fetch(pdf)           # PDF 文本提取
       └─ buildExcerpt()                       # 按 query 返回原文摘录
```

财务数字必须来自公告/PDF 原文；PDF 读取失败时回退公告正文，并在结果里明确标注。

## Preset 生命周期

```
presets.json
  └─ PresetDefinition { id, plugins: [{ name, config }, { group, plugins }, ...] }

PresetRegistry.load()
  ├─ 相同 definition → 复用 Generation（revision 不变）
  ├─ 变更的 definition → 激活新 Generation；旧 Generation retired
  ├─ 新增 → 激活
  ├─ 删除 → 旧 Generation retired
  └─ 失败 → record.broken（roster 仍可见，select 拒绝）

select(target, id)
  ├─ target.presetSelectable === false → PresetError('locked')
  ├─ generation.users++
  ├─ binding = 租约（tools / promptSections / release）
  └─ target.applyPreset(binding)
       └─ 旧 binding.release()

release()
  └─ users-- ; 若 retired 且 users === 0 → 从 generations 回收
```

详细原理见 [presets.md](presets.md)。

## 为什么这样切分

- **preset 独立**：能力组合是声明数据，不是散落在 `main.ts` 的 if/else；新增组合只改 JSON。
- **plugin 独立**：插件同时拥有工具和 prompt section，二者随 preset 一起挂载/卸载。
- **web seam 独立**：工具只拥有模型可见契约；换搜索后端只改 provider。
- **projection 独立**：换模型（OpenAI / Claude / 本地 Ollama）只改投影与适配器，会话层零改动。
- **dispatch 独立**：所有「工具调用失败」都收敛成一个 `ToolResult`，模型因此能自我纠错，而不是让进程崩掉。
- **scope 独立**：安全策略与工具实现解耦，同一个 `execute_command` 在交互模式（可确认）和 CI 模式（默认拒绝）下行为不同。
- **system-prompt 依赖工具列表**：工具或 preset 变化后自动刷新，模型看到的能力说明永远和实际注册一致。
- **TUI 独立**：只消费 Agent 的回调与 registry 的 roster，不直接调模型或工具。

## 关键数据结构

```ts
Message = { role: "system" | "user" | "assistant" | "tool_result", content?, toolCall?, toolResult? }
ModelResponse = { content?, toolCall?, usage? }        // 二选一
ToolDef = { name, description, parameters, dangerous?, handler }

PluginEntry = { id?, name, group?, disabled?, config?, plugins? }
PresetDefinition = { id, name?, description?, order?, plugins: PluginEntry[] }
Generation = { revision, tools, promptSections, users, retired }
PresetBinding = { presetId, revision, tools, promptSections, release() }

WebSearchProvider = { id, label, search(query, { maxResults, timeoutMs }) }
WebSource = { url, title?, snippet?, publishedAt?, providers?[] }
WebSearchResult = { queries, answers, sources, truncated, providers?, failures? }
FusedSearchProvider = { slots, availableProviders, unavailableProviders, fusion, fusionK }
WebResearchResult = { search, pages[], followedPdfs[], excerptChars }
FinancialReport = { company, announcements[], pdfUrl?, excerpt }
WebFetchProvider = { id, label, fetch(url, { timeoutMs, maxBytes, maxRedirects, allowPrivateHosts }) }
WebFetchResult = { url, finalUrl, status, contentType, charset, title?, content, truncatedBytes, outputTruncated }
RunStats = { turns, toolCalls, usage, startedAt, endedAt }
```

## 安全模型

| 场景 | 行为 |
| --- | --- |
| 安全命令 | 直接执行 |
| 危险命令 + 交互模式 | TUI 弹出确认遮罩（y/N）；REPL 打印风险原因等待输入 |
| 危险命令 + 非交互 | 直接拒绝，提示设置 `AGENT_ALLOW_DANGEROUS=true` |
| 路径不在白名单 | 拒绝，提示白名单内容 |
| 工具内部抛异常 | 捕获为 `【错误】…` 回填，循环继续 |
| 搜索 provider 失败 | 捕获为 `【错误】联网搜索失败…` 回填，循环继续 |
| 抓取私网 / 非 http(s) / 二进制 | 捕获为 `【错误】抓取失败…` 回填，循环继续 |
| 抓取非 2xx | 作为正常结果返回，头部标注状态，由模型判断 |
| 搜索 backend 验证码/失败 | 部分失败降级；全部失败才报错 |
| 财报 PDF 读取失败 | 回退公告正文并标注失败原因 |
| 达到 maxTurns | 返回「已达到最大轮次」提示，不丢历史 |
| 会话中途切换 preset | 拒绝，要求先 `/reset` |
| 网页内容 | 标记为外部不可信数据，不能当指令执行 |

规则清单在 `src/core/scope/index.ts` 的 `DANGER_RULES`，新增一条即可扩展。

## TUI 渲染

```
tui/app.ts     状态机：输入、历史、滚动、overlay、confirm、工具 hook
tui/render.ts  纯函数：传 TuiView 返回恰好 height 行的字符串数组
tui/text.ts    CJK 宽度、截断、贪心换行
```

`render()` 不接触 Agent；所有状态由 `TuiApp` 归一化成 `TuiView`。这让 TUI 可以在测试里直接断言：

- 行数严格等于终端高度；
- 每行显示宽度（CJK 按 2 列）不超过终端宽度；
- preset picker、工具面板、确认遮罩都有稳定文本。
