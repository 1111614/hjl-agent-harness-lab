/**
 * 从会话日志投影当前 preset。
 *
 * 对应 deepseek-harness 的 `agentPreset` Session 投影：
 * 日志里的 `preset/selected` 事件是真相，消费方读投影而不是读运行时对象。
 */

import type { Session } from '../core/session.js';
import type { PresetRegistry, ResolvedPreset } from './registry.js';

export interface PresetSelection {
  readonly preset: string;
  readonly revision: string;
  /** 切换发生前，会话是否仍处于空白期（尚未跑过轮次）。 */
  readonly blankBefore: boolean;
}

/** 取最后一条 `preset/selected`；没有切换记录时返回 null。 */
export function projectPreset(session: Session): PresetSelection | null {
  const events = session.eventsSnapshot();
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event.type === 'preset/selected') return event.data;
  }
  return null;
}

/**
 * 按日志重建当前组合定义。
 *
 * 记录里的 revision 与当前注册表不一致时抛错——这表示同一份历史
 * 已经无法用当前配置复现，调用方应拒绝恢复而不是悄悄换一个组合。
 */
export function presetFromSession(
  registry: PresetRegistry,
  session: Session,
): ResolvedPreset | null {
  const selection = projectPreset(session);
  if (selection === null) return null;

  const resolved = registry.resolve(selection.preset);
  if (resolved.revision !== selection.revision) {
    throw new Error(
      `preset "${selection.preset}" revision ${selection.revision} is no longer available`,
    );
  }
  return resolved;
}
