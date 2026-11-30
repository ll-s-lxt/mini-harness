import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createComputerTools } from "../src/core/tools/computer.js";

const tools = createComputerTools({ cwd: process.cwd() });
const byName = (n: string) => {
  const t = tools.find((x) => x.name === n);
  if (!t) throw new Error(`缺少工具 ${n}`);
  return t;
};

test("write_file → read_file → list_dir 闭环", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "mh-"));
  const file = path.join(dir, "hello.txt");

  const w = await byName("write_file").handler({ path: file, content: "第一行\n第二行" });
  assert.match(w, /成功/);

  const r = await byName("read_file").handler({ path: file });
  assert.match(r, /第二行/);
  assert.match(r, /1: 第一行/);

  const l = await byName("list_dir").handler({ path: dir });
  assert.match(l, /hello\.txt/);

  assert.equal(await readFile(file, "utf-8"), "第一行\n第二行");
  await rm(dir, { recursive: true, force: true });
});

test("read_file 分页生效", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "mh-"));
  const file = path.join(dir, "lines.txt");
  await byName("write_file").handler({
    path: file,
    content: Array.from({ length: 10 }, (_, i) => `line-${i + 1}`).join("\n"),
  });

  const r = await byName("read_file").handler({ path: file, offset: "4", limit: "2" });
  assert.match(r, /4: line-4/);
  assert.match(r, /5: line-5/);
  assert.doesNotMatch(r, /6: line-6/);
  await rm(dir, { recursive: true, force: true });
});

test("search_files 按名称与内容检索", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "mh-"));
  await byName("write_file").handler({ path: path.join(dir, "a.ts"), content: "const needle = 42;" });
  await byName("write_file").handler({ path: path.join(dir, "b.md"), content: "无关内容" });

  const byNameHit = await byName("search_files").handler({ dir, name: "a.ts" });
  assert.match(byNameHit, /a\.ts/);
  assert.doesNotMatch(byNameHit, /b\.md/);

  const byContent = await byName("search_files").handler({ dir, content: "needle" });
  assert.match(byContent, /a\.ts:1/);
  await rm(dir, { recursive: true, force: true });
});

test("read_file 不存在的文件返回错误文本而不抛异常", async () => {
  const r = await byName("read_file").handler({ path: "/tmp/definitely-not-exist-xyz" });
  assert.match(r, /错误/);
});

test("execute_command 返回退出码", async () => {
  const ok = await byName("execute_command").handler({ command: "echo hi" });
  assert.match(ok, /退出码】0/);

  const bad = await byName("execute_command").handler({ command: "exit 3" });
  assert.match(bad, /退出码】3/);
});
