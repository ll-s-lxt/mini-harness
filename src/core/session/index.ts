import type { Message, MessageRole } from "../agent/types.js";

/** 会话存储：只负责消息的增删查，不关心消息如何投影给模型 */
export class Session {
  private messages: Message[] = [];
  private selectedPreset?: string;

  constructor(systemPrompt?: string) {
    if (systemPrompt) this.messages.push({ role: "system", content: systemPrompt });
  }

  /** 会话记录的 preset；clear 不清除（preset 属于会话身份，不属于对话内容）。 */
  setPreset(id: string): void {
    this.selectedPreset = id;
  }

  get presetId(): string | undefined {
    return this.selectedPreset;
  }

  /** 尚未产生任何对话消息，此时允许切换 preset（对应 DSH 的 blank session）。 */
  get isEmpty(): boolean {
    return this.messages.every((message) => message.role === "system");
  }

  append(message: Message): this {
    this.messages.push(message);
    return this;
  }

  appendUser(content: string): this {
    return this.append({ role: "user", content });
  }

  getHistory(): Message[] {
    return [...this.messages];
  }

  get length(): number {
    return this.messages.length;
  }

  countBy(role: MessageRole): number {
    return this.messages.filter((m) => m.role === role).length;
  }

  lastMessage(role?: MessageRole): Message | undefined {
    const pool = role ? this.messages.filter((m) => m.role === role) : this.messages;
    return pool[pool.length - 1];
  }

  systemPrompt(): string | undefined {
    return this.messages.find((m) => m.role === "system")?.content;
  }

  /** 替换 system prompt，保留其余对话历史 */
  replaceSystemPrompt(content: string): void {
    this.messages = this.messages.filter((m) => m.role !== "system");
    this.messages.unshift({ role: "system", content });
  }

  /** 清空对话，但保留 system prompt */
  clear(): void {
    const sys = this.systemPrompt();
    this.messages = sys ? [{ role: "system", content: sys }] : [];
  }

  toJSON(): Message[] {
    return this.getHistory();
  }

  static fromJSON(messages: Message[]): Session {
    const s = new Session();
    const sys = messages.find((m) => m.role === "system");
    if (sys) s.append(sys);
    for (const m of messages) {
      if (m.role !== "system") s.append(m);
    }
    return s;
  }
}
