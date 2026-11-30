import type { ModelProvider } from "./types.js";
import { createDeepSeekProvider } from "../llm/deepseek.js";
import { createMockProvider } from "../llm/mock.js";
import type { Env } from "../../utils/env.js";

export interface ModelSelection {
  provider: ModelProvider;
  /** 人话描述，用于启动横幅和日志 */
  label: string;
}

/**
 * model-selection：按环境变量决定用哪个模型适配器。
 * 有 key 走真实 API，没 key 自动降级到 mock，保证仓库 clone 下来就能跑。
 */
export function selectModelProvider(env: Env): ModelSelection {
  const apiKey = env.DEEPSEEK_API_KEY?.trim();
  const model = env.DEEPSEEK_MODEL?.trim() || "deepseek-chat";
  const baseUrl = env.DEEPSEEK_BASE_URL?.trim() || "https://api.deepseek.com";

  if (apiKey) {
    return {
      provider: createDeepSeekProvider({ apiKey, baseUrl, model }),
      label: `${model} @ ${baseUrl}`,
    };
  }

  return {
    provider: createMockProvider(),
    label: "mock（未配置 DEEPSEEK_API_KEY）",
  };
}
