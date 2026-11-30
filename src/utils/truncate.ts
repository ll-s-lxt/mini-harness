/** 统一输出截断，避免超长内容撑爆模型上下文 */
export const DEFAULT_MAX_OUTPUT = 6000;

export function truncate(input: string, max: number = DEFAULT_MAX_OUTPUT): string {
  if (input.length <= max) return input;
  return `${input.slice(0, max)}\n...[输出过长已截断，原始共 ${input.length} 字符]`;
}
