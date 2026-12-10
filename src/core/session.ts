/**
 * 内存版会话事件日志。
 *
 * 对应 deepseek-harness `packages/core/session`（src/index.ts 的 Session、
 * src/surface.ts 的派生投影）。
 *
 * 保留：
 *   - 仅追加的事件数组与连续 seq
 *   - `deriveMessages()` 把日志投影为模型可见历史（带缓存）
 *   - `lastTurn` / `eventsOfTurn` 等按轮次读取
 *
 * 砍掉：
 *   - SessionStore / prepare / enter / announce 生命周期
 *   - 持久化、fork、快照校验、无损 JSON 校验
 *   - surface 替换与内容世代、插件消息投影
 */

import type { Message } from './llm.js';
import type {
  SessionEvent,
  SessionEventMap,
  SessionEventType,
} from './types.js';

export type SessionEventListener = (event: SessionEvent) => void;

export class Session {
  readonly id: string;

  private readonly events: SessionEvent[] = [];

  /** 派生历史缓存；任何追加都会使其失效。 */
  private derived: Message[] | null = null;

  /** 追加事件的同步观察者（TUI 的 JSONL 落盘等）。 */
  private readonly listeners = new Set<SessionEventListener>();

  constructor(id: string = crypto.randomUUID()) {
    this.id = id;
  }

  /** 当前事件条数，同时也是下一个事件的序号。 */
  get seq(): number {
    return this.events.length;
  }

  /** 最近一次 `turn/start` 的编号；没有轮次时为 0。 */
  get lastTurn(): number {
    for (let i = this.events.length - 1; i >= 0; i -= 1) {
      const event = this.events[i];
      if (event.type === 'turn/start') return event.data.turn;
    }
    return 0;
  }

  /**
   * 追加一个类型化事件并返回它。
   *
   * 事件信封与 data 均做浅冻结，防止调用方事后修改日志；
   * 嵌套的消息对象不做深拷贝——本内核假定调用方不修改传入对象。
   */
  append<K extends SessionEventType>(
    type: K,
    data: SessionEventMap[K],
  ): SessionEvent {
    const event = Object.freeze({
      seq: this.events.length,
      type,
      data: Object.freeze({ ...data }),
    }) as unknown as SessionEvent;
    this.events.push(event);
    this.derived = null;
    for (const listener of this.listeners) listener(event);
    return event;
  }

  /**
   * 订阅每一次成功追加；回调在 append 返回前同步执行。
   * 返回注销函数。
   */
  onEvent(listener: SessionEventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** 返回日志的浅拷贝快照，调用方无法借此改写内部数组。 */
  eventsSnapshot(): readonly SessionEvent[] {
    return [...this.events];
  }

  /**
   * 读取某一轮（可再按事件类型过滤）的事件。
   * `preset/selected` 等不携带 turn 的事件会被跳过。
   */
  eventsOfTurn(turn: number, type?: SessionEventType): readonly SessionEvent[] {
    return this.events.filter(
      event =>
        (type === undefined || event.type === type)
        && 'turn' in event.data
        && event.data.turn === turn,
    );
  }

  /**
   * 把日志投影为模型可见的消息数组。
   *
   * 投影规则：只有 `user/message`、`assistant/message`、`tool/result`
   * 产生消息；turn/step 边界与其它仅日志事件被跳过。
   * 返回新数组，调用方修改不会污染缓存。
   */
  deriveMessages(): Message[] {
    if (this.derived !== null) return [...this.derived];

    const messages: Message[] = [];
    for (const event of this.events) {
      switch (event.type) {
        case 'user/message':
          messages.push(event.data.message);
          break;
        case 'assistant/message':
          messages.push(event.data.message);
          break;
        case 'tool/result':
          messages.push(event.data.message);
          break;
        default:
          break;
      }
    }

    this.derived = messages;
    return [...messages];
  }
}
