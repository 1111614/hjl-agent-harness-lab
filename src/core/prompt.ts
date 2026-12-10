/**
 * 请求组装：system 指令 + 派生历史 + 工具 schema → ModelRequest。
 *
 * 对应 deepseek-harness `packages/core/system-prompt`（src/index.ts 的
 * assemble / renderPrompt）。
 *
 * 保留：
 *   - 把提示词、历史与工具声明组装为一次模型请求
 *   - 纯函数、无状态、不修改输入
 *
 * 砍掉：
 *   - section / context / variable 注册表与排序
 *   - system-prompt/assemble waterfall、变量插值、complete 段
 *   - KV cache 相关的前缀归并策略
 */

import type { Message, ModelRequest, ToolSchema } from './llm.js';

/**
 * 构造一次模型请求。
 *
 * 历史必须来自 `session.deriveMessages()`——不要在这里做过滤或改写，
 * 「模型看到的 = 日志里记录的」是本内核的核心不变式。
 */
export function buildModelRequest(
  system: string,
  messages: readonly Message[],
  tools: readonly ToolSchema[],
): ModelRequest {
  return Object.freeze({
    system: system.trim(),
    messages: Object.freeze([...messages]),
    tools: Object.freeze([...tools]),
  });
}
