# Preset 插件管理：从 DSH 到 MiniHarness

这份文档记录两件事：

1. DeepSeek Harness（DSH）源码里 preset 插件管理的核心原理；
2. MiniHarness 如何用几百行 TypeScript 复刻其中最重要的语义。

DSH 仓库：[`deepseek-ai/deepseek-harness`](https://github.com/deepseek-ai/deepseek-harness)，本文分析基于 `master@4b399c3`（2026-11-22）。相关包：

| DSH 包 | 作用 |
| --- | --- |
| `packages/preset/agent-preset` | 一个普通插件，声明 `{ id, name, description, order, plugins }` |
| `packages/preset/agent-preset-registry` | 选择、激活、revision 保留、会话绑定 |
| `packages/preset/agent-preset-registry/src/mount.ts` | 每个 revision 的 Loader 子树与激活审计 |
| `packages/preset/agent-preset-registry/src/definition.ts` | entry list 结构校验 |
| `packages/preset/agent-preset-registry/src/index.ts` | `register / select / reload / inspect` |

## 1. DSH 的五个关键设计

### 1.1 Preset 不是目录，是普通插件行

DSH 的 preset 没有任何独立存储格式。它就是一个 Cordis 插件：

```yaml
- id: agent-preset-registry
  name: '@deepseek-ai/dsh-agent-preset-registry'
  config:
    default: standard
- id: preset-standard
  name: '@deepseek-ai/dsh-agent-preset'
  config:
    id: standard
    plugins: []          # 子插件 entry list
```

`agent-preset` 的 `src/index.ts` 只做一件事：把 config 交给 `ctx.agentPresets.register()`，并返回 disposer。它用 `EntryGroup` 标记保留子行里的 `!!js` 表达式，等子插件自己激活时再求值。

**要点：** preset 的“内容”就是一份普通插件声明；没有专门的 preset 目录、扫描器或安装器。

### 1.2 Eager activation，失败留在 roster

registry 的 `register()` 在声明加载时就调用 `activate()`：

```ts
record.ready = this.activate(record)
await record.ready
return unregister
```

`activate()` 校验 entry list、创建 scope、挂载 Loader 树、审计每个 row。任何失败都写进 `record.broken`，只打 warning，不抛到应用启动路径：

```ts
} catch (error) {
  record.broken = (error as Error).message
  this.owner.logger.warn(`agent preset ${record.config.id}: ${record.broken}`)
  await scope.dispose()
}
```

`list()` 仍返回失败的 preset，并带 `broken` 原因；`select()` 才会拒绝它。

**要点：** 一个坏掉的可选能力集不能拖垮整个 Host，但必须对用户可见、可修复。

### 1.3 一个 definition 对应一个 Generation，按引用保留

每个成功激活的 definition 有独立的 `Generation`：

```ts
interface Generation {
  scope: Scope
  key: ScopeKey
  mount: PresetMount
  users: number
  retired: boolean
}
```

- `retain()` 找到 definition 的当前 Generation，`users++`；
- Agent 通过 `bindScopeParent()` 把自己的 scope 挂到 Generation 的 scope 下；
- `select/recompose` 换 revision 时，Agent 的父链接 rebind 到新 Generation，旧 Generation `users--`；
- definition 更新或删除时，旧 Generation 标记 `retired = true`；
- `collect()` 只在 `retired && users === 0` 时真正 dispose。

因此：**reload 不会把正在运行的 Agent 的工具收走**。旧 revision 会活到最后一个引用释放。

### 1.4 选择绑定到 Session，并且第一次 turn 后锁定

`select()` 先做两道检查：

```ts
const boundary = this.owner.agents.turnBoundaryOf(agent.session)
if (boundary.openTurnStartSeq !== null || boundary.lastTurn > 0) {
  throw new RemoteError('agent-preset/locked', ...)
}
```

选择成功后把 `agent-preset/selected` 追加进 session 日志；`presetForSession()` 从 projection 读取。重启恢复时用当前 definition 解析记录的 preset id，找不到就拒绝。

新会话没有显式选择时，使用 `selectedDefault`（用户默认）覆盖部署 `default`。

**要点：** preset 是会话身份的一部分；它决定 KV prefix、工具集和 prompt，不能在对话中途悄悄换掉。

### 1.5 隔离、审计与 provider seam

`mount.ts` 做了三件额外的事：

- 每个 revision 有独立 scope 和 in-memory Loader 树；
- `auditRows()` 等待树稳定，报告 import 失败、activation 失败、缺少 Host service 的 pending row；
- `leakedServices()` 检查子树是否把 service 泄漏到 root realm；泄漏会让 mount 失败（provider 必须使用 isolate realm）。

工具层（`packages/web/tool-web`）只拥有 model-facing contract：schema、参数校验、结果格式化。provider 选择、网络访问、并发合并都在 `ctx.web` 后面。provider 不可用不影响工具注册，只会让执行返回结构化错误。

## 2. MiniHarness 的落地

### 2.1 数据模型

```text
presets.json
  └─ PresetDefinition { id, name, description, order, plugins: PluginEntry[] }
       └─ PluginEntry { name, id?, group?, disabled?, config?, plugins? }
            └─ HarnessPlugin.create(ctx, config)
                 └─ PluginBuild { tools, promptSections }

PresetRegistry
  ├─ records:  id -> { config, generation?, broken? }
  ├─ generations: key -> Generation { revision, tools, promptSections, users, retired }
  └─ defaultId

PresetBinding（租约）
  = { presetId, revision, tools, promptSections, pluginNames, release() }
```

实现位置：

| 文件 | 职责 |
| --- | --- |
| [src/core/preset/definition.ts](../src/core/preset/definition.ts) | `entryListProblem` / `flattenEntries`，支持嵌套 group 与 disabled |
| [src/core/preset/registry.ts](../src/core/preset/registry.ts) | eager activation、broken、revision、引用计数、select |
| [src/core/preset/loader.ts](../src/core/preset/loader.ts) | `presets.json` + `presets.local.json` 合并 |
| [src/core/plugins/catalog.ts](../src/core/plugins/catalog.ts) | 内置插件：shell / files / web / web-fetch / web-search / web-research / financial-report |
| [src/core/agent/index.ts](../src/core/agent/index.ts) | `PresetTarget` 实现：应用 binding、释放旧租约 |
| [src/core/session/index.ts](../src/core/session/index.ts) | `presetId` 记录与 `isEmpty` |
| [src/core/web/index.ts](../src/core/web/index.ts) | provider seam、多查询合并、跨 query 去重 |
| [src/core/web/fusion.ts](../src/core/web/fusion.ts) | 多 backend 并发、RRF / round-robin、URL 规范化 |
| [src/core/web/fetch.ts](../src/core/web/fetch.ts) | HTTP fetch provider、重定向、charset、私网防护、正文截断 |
| [src/core/web/http.ts](../src/core/web/http.ts) | 代理感知的 webFetch（HTTP_PROXY/HTTPS_PROXY + 直连回退） |
| [src/core/web/pdf.ts](../src/core/web/pdf.ts) | PDF 文本提取（pdfjs + CMap，支持中文） |
| [src/core/web/html.ts](../src/core/web/html.ts) | HTML 清洗与 Markdown 转换 |
| [src/core/web/providers/](../src/core/web/providers/) | Bing / 360 / 搜狗 / 头条 / Tavily / Serper / Mock |
| [src/core/web/eastmoney.ts](../src/core/web/eastmoney.ts) | 港股/A股证券解析、公告列表、公告正文/PDF |
| [src/core/tools/web-search.ts](../src/core/tools/web-search.ts) | `web_search` 的 schema / 校验 / 格式化 |
| [src/core/tools/web-fetch.ts](../src/core/tools/web-fetch.ts) | `web_fetch` 的 schema / 校验 / 格式化 |
| [src/core/tools/web-research.ts](../src/core/tools/web-research.ts) | `web_research`：搜索 + 正文摘录 + PDF 跟进 |
| [src/core/tools/financial-report.ts](../src/core/tools/financial-report.ts) | `financial_report`：公司公告/财报 PDF 查询 |

### 2.2 生命周期

```text
启动
  loadPresets()
    ├─ presets.json（缺失则内置 fallback）
    └─ presets.local.json（同名 id 整体覆盖）
  registry.load(bundle)
    for each definition:
      ├─ entryListProblem() 失败 → broken
      ├─ 未知插件 / 插件工厂抛错 / 工具重名 → broken
      └─ 成功 → Generation(revision++, tools, promptSections)
                 generation 立即进入 generations map（eager）

绑定
  registry.select(agent, id)
    ├─ agent.presetSelectable === false → locked
    ├─ definition broken → invalid
    ├─ generation.users++
    ├─ 生成 PresetBinding 租约
    └─ agent.applyPreset(binding)
         ├─ registry.replaceAll(tools)
         ├─ 替换 promptSections
         ├─ session.setPreset(id)
         └─ 旧 binding.release()

对话开始后
  agent.presetSelectable === false（session 里已有非 system 消息）
  → /preset 被拒绝，提示先 /reset

/reload
  registry.load(newBundle)
    ├─ definition 未变 → 复用原 Generation（revision 不变）
    ├─ definition 变了 → 激活新 Generation，旧 Generations retired
    └─ definition 删除 → 旧 Generation retired
  已有 Agent 继续持有旧 binding；旧 revision 的 tools/prompt 仍然有效
  binding.release() 后，若 retired && users === 0 → 从 generations 删除

/reset
  session 清空（保留 presetId）
  → presetSelectable 重新为 true
```

### 2.3 失败语义

| 情况 | 行为 |
| --- | --- |
| 某个 preset 引用未知插件 | 该 preset `broken`；其它 preset 正常；应用启动不失败 |
| 插件工厂抛错 / config 非法 | 该 preset `broken`，原因写进 roster |
| 两个插件注册同名工具 | 该 preset `broken`，指出两个插件 |
| `plugins` 不是数组 / group 结构非法 | 该 preset `broken`，原因来自 `entryListProblem` |
| 搜索 provider 缺 key / 未知 | preset 仍健康；工具可见；调用时返回 `【错误】联网搜索失败…` |
| 会话中途切换 preset | `PresetError('locked')`，要求先 `/reset` |
| 选择已删除的 preset | `PresetError('not-found')` |
| 旧 revision 被 reload 退役 | 已绑定的 Agent 继续使用；新选择拿新 revision |

### 2.4 插件契约

插件是一个稳定 name 加一个工厂：

```ts
export interface HarnessPlugin {
  name: string
  label: string
  description: string
  create(ctx: PluginContext, config?: Record<string, unknown>): PluginBuild | Promise<PluginBuild>
}

export interface PluginBuild {
  tools?: ToolDef[]
  promptSections?: PromptSection[]
}
```

新增一个插件只需要：

```ts
const timePlugin: HarnessPlugin = {
  name: 'time',
  label: '时间',
  description: '读取当前时间',
  create() {
    return {
      tools: [{
        name: 'get_time',
        description: '返回当前 ISO 时间',
        parameters: { type: 'object', properties: {}, required: [] },
        handler: async () => new Date().toISOString(),
      }],
      promptSections: [{ id: 'time', title: '时间', body: '需要当前时间时调用 get_time。' }],
    }
  },
}
```

然后在 `createBuiltinPlugins()` 里注册，preset 即可写 `{ "name": "time" }`。

### 2.5 web search / fetch 的 seam

与 DSH 一样，工具层不知道 provider 的存在：

```text
web_search (model-facing)
  ├─ schema: queries: string[]
  ├─ 参数校验：非空、数量上限、去重
  ├─ service.search(queries)
  │    ├─ provider = createSearchProvider(env, config)
  │    ├─ 单 provider 或 FusedSearchProvider(360/搜狗/头条/Bing/…)
  │    ├─ 每个 query 并发；中文 backend 内部串行/退避
  │    ├─ 部分 backend 失败 → 保留其余结果
  │    └─ RRF/round-robin + URL 规范化去重 + maxResults 截断
  └─ formatSearchOutput：不可信告示 + 来源 + backend 标注
```

provider 不可用时（缺 key、未知名字、验证码），`preset` 仍然成功激活；多 provider 会降级使用其它 backend —— 这是 DSH “stable registration” 的简化版。

`web_fetch` 同样只有 model-facing contract（只传 `url`）；HTTP provider 负责重定向、私网检查、charset、大小上限和 PDF 提取，service 负责 HTML→Markdown 与正文截断。`web_research` 在同一个 seam 上组合搜索 + 正文 + PDF；`financial_report` 则把“公司 → 公告 → PDF”做成一个通用工具。以后替换成浏览器渲染 provider 时，工具 schema 和 preset 声明都不用改。

搜索侧额外实现了多 backend 融合：`createSearchProvider` 在选到多个 backend 时返回 `FusedSearchProvider`，每个 query 并发调用所有可用 backend，再用 RRF（默认）或 round-robin 合并，规范化 URL 去重并记录来源。部分 backend 失败不影响其余结果；这层完全在 provider seam 后面，`createWebSearchTool()` 和 preset 声明不需要知道有几个 backend。

## 3. 与 DSH 的差异

MiniHarness 刻意没有复刻完整 Cordis 运行时，以下差异是有意为之：

| DSH | MiniHarness | 原因 |
| --- | --- | --- |
| Cordis Scope + isolate realm | 普通对象隔离 + 引用计数 | 项目目标是理解最小核心，不引入运行时 |
| Loader 树、`!!js` 表达式 | JSON entry list，`disabled` 只支持布尔 | 降低依赖与解析复杂度 |
| activation 审计等待 Host service | 插件工厂同步/异步完成即视为激活 | 没有 Host 服务注册表 |
| Web profile patch / 编辑器 | `presets.local.json` | 文件更容易观察与演示 |
| session 日志持久化 | 内存 Session + `presetId` | 原项目会话本来就是内存态 |
| 子 Agent 继承父 revision | 未实现 subagent | 当前 Agent 只有一个会话 |
| 单一 web provider | `FusedSearchProvider` 多 backend 融合 | MiniHarness 扩展：RRF/round-robin + URL 规范化 |

即便如此，五个核心语义都保留：**声明式组合、eager + broken 可见、revision 引用保留、会话锁定、provider 与 model-facing 分离**。

## 4. 测试覆盖

[`tests/preset.test.ts`](../tests/preset.test.ts) 覆盖：

- eager 激活、排序、默认项、per-preset 工具隔离；
- 未知插件 / 工厂异常 / 工具重名 → broken，其余 preset 正常；
- 嵌套 group、disabled 行、非法 entry list；
- reload 后旧 binding 继续用旧 revision，release 后回收；
- 未变更 reload 复用 revision；
- preset 删除后旧 binding 仍可用、新选择 not-found；
- base + local override 整体替换、损坏文件回退；
- Agent 集成：research preset 真调用 `web_search`（mock provider），会话后锁定，`reset` 后可切到 minimal 并替换工具集。

[`tests/web-search.test.ts`](../tests/web-search.test.ts) 覆盖 Bing 解析、多查询 round-robin、失败传播、参数校验、格式化与 provider 选择。

[`tests/web-fetch.test.ts`](../tests/web-fetch.test.ts) 覆盖 HTML→Markdown 清洗、最终 URL/状态、charset（含 GBK）、重定向、大小/正文截断、二进制拒绝、私网防护、工具错误格式化，以及 `presets.json` 中 `web-fetch` 的真实装配。

[`tests/search-fusion.test.ts`](../tests/search-fusion.test.ts) 覆盖 URL 规范化、RRF/round-robin 顺序、跨 backend 去重与元数据合并、部分/全部失败、单 provider 兼容、auto/列表/环境变量选择，以及融合结果经 `web_search` 工具的输出。

[`tests/web-research.test.ts`](../tests/web-research.test.ts) 覆盖来源相关性排序、正文摘录定位、PDF 链接跟进与失败降级。

[`tests/financial-report.test.ts`](../tests/financial-report.test.ts) 覆盖公告相关性排序、公司→公告→PDF→摘录、PDF 失败回退公告正文。
