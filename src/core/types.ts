/**
 * 会话日志词汇。
 *
 * 对应 deepseek-harness `packages/core/session/src/types.ts`（SessionEventMap）
 * 与 `agent-loop` 的轮次结束原因。
 *
 * 保留：
 *   - SessionEventMap 的 turn / step / message / tool-result 子集
 *   - `preset/selected`：空白会话切换 preset 的日志事实
 *   - TurnEndReason 与带序号的 SessionEvent 信封
 *
 * 砍掉：
 *   - surface 替换操作（surfaceOp）、assistant stream / attempt 事件
 *   - request/header、request/context 等请求快照事件
 *   - 插件投影扩展点、session/end-seed、持久化格式版本
 */

import type {
  AssistantMessage,
  ToolResultMessage,
  UserMessage,
} from './llm.js';

/** 一轮对话结束的原因。 */
export type TurnEndReason =
  | { readonly kind: 'completed' }
  | { readonly kind: 'max-steps'; readonly limit: number }
  | { readonly kind: 'error'; readonly message: string }
  /** 用户在轮次进行中请求取消；在最近的步骤边界生效。 */
  | { readonly kind: 'cancelled' };

/**
 * 仅追加会话日志的事件词汇。
 *
 * 工具调用本身不再单独记一条 `tool/call`——它已完整存在于
 * `assistant/message` 的 tool-call 内容块里。
 */
export interface SessionEventMap {
  /** 打开第 turn 轮。 */
  'turn/start': { turn: number };
  /** 关闭第 turn 轮并记录原因；达到步数上限强制收尾时带 truncated 标记。 */
  'turn/end': { turn: number; reason: TurnEndReason; truncated?: true };
  /** 打开第 turn 轮的第 step 步（一次模型调用 + 其工具执行）。 */
  'step/start': { turn: number; step: number };
  /** 关闭该步。 */
  'step/end': { turn: number; step: number };
  /** 用户输入进入模型可见历史。 */
  'user/message': { turn: number; step: number; message: UserMessage };
  /** 模型本步的输出。 */
  'assistant/message': { turn: number; step: number; message: AssistantMessage };
  /** 一次工具调用的最终结果。 */
  'tool/result': { turn: number; step: number; message: ToolResultMessage };
  /**
   * 会话在空白期切换了 preset。
   * 记录切换前是否仍为空白，以及当时绑定的 preset 名与修订号；
   * 恢复会话时按这对值重建同一组合。
   */
  'preset/selected': { preset: string; revision: string; blankBefore: boolean };
}

export type SessionEventType = keyof SessionEventMap;

/** 带序号的事件信封；判别字段在 `type` 上。 */
export type SessionEvent = {
  [K in SessionEventType]: {
    readonly seq: number;
    readonly type: K;
    readonly data: SessionEventMap[K];
  };
}[SessionEventType];
