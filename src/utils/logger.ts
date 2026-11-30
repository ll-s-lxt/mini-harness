/** 极简日志：无依赖，颜色可通过 NO_COLOR 关闭 */

const useColor = !process.env.NO_COLOR && process.stdout.isTTY;

const paint = (code: string, s: string) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : s);

const stamp = () => new Date().toTimeString().slice(0, 8);

export const log = {
  info: (msg: string) => console.log(`${paint("90", stamp())} ${msg}`),
  tool: (msg: string) => console.log(`${paint("90", stamp())} ${paint("36", msg)}`),
  ok: (msg: string) => console.log(`${paint("90", stamp())} ${paint("32", msg)}`),
  warn: (msg: string) => console.warn(`${paint("90", stamp())} ${paint("33", msg)}`),
  error: (msg: string) => console.error(`${paint("90", stamp())} ${paint("31", msg)}`),
  dim: (msg: string) => console.log(paint("90", msg)),
};
