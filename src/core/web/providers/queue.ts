const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 搜索 backend 的串行队列：同一时刻只发一个请求，并在请求之间留间隔。
 * 360/搜狗对并发和频率非常敏感，串行+退避能显著降低验证码概率。
 */
export function createSerialQueue(delayMs = 250): <T>(task: () => Promise<T>) => Promise<T> {
  let tail: Promise<void> = Promise.resolve();
  return <T>(task: () => Promise<T>): Promise<T> => {
    const run = tail.then(task, task);
    tail = run.then(
      () => sleep(delayMs),
      () => sleep(delayMs)
    );
    return run;
  };
}

export { sleep };
