import { TuiApp, type TuiOptions } from "./app.js";

/** 启动 TUI，直到用户退出。 */
export async function runTui(options: TuiOptions): Promise<void> {
  const app = new TuiApp(options);
  await app.start();
}
