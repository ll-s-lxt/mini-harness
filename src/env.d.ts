/// <reference types="node" />

declare namespace NodeJS {
  interface ProcessEnv {
    DEEPSEEK_API_KEY?: string;
    DEEPSEEK_BASE_URL?: string;
    DEEPSEEK_MODEL?: string;
    AGENT_MAX_TURNS?: string;
    AGENT_COMMAND_TIMEOUT?: string;
    AGENT_ALLOW_DANGEROUS?: string;
    AGENT_EXTRA_PROMPT?: string;
    /** tui | repl；默认 TTY 下走 TUI */
    MH_UI?: string;
    /** 启动时指定的 preset id */
    MH_PRESET?: string;
    /** 单个或用逗号分隔的多个 backend：360,sogou,toutiao,bing,tavily,serper,mock；auto/留空=全部可用 */
    SEARCH_PROVIDER?: string;
    /** 与 SEARCH_PROVIDER 等价的列表写法，优先级高于 SEARCH_PROVIDER */
    SEARCH_PROVIDERS?: string;
    TAVILY_API_KEY?: string;
    SERPER_API_KEY?: string;
    /** 网页请求代理开关：默认继承 HTTP(S)_PROXY，设为 off 强制直连 */
    MH_WEB_PROXY?: string;
    /** 覆盖 presets.json */
    AGENT_PRESETS_FILE?: string;
    /** 覆盖 presets.local.json；设为空字符串可关闭 */
    AGENT_PRESETS_OVERLAY?: string;
  }
}
