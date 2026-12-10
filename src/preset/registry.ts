/**
 * Host 侧的 preset 名单。
 *
 * 对应 deepseek-harness `packages/preset/agent-preset-registry` 的注册表职责，
 * 但只保留：注册、按名解析、列出、内容修订号。
 *
 * 它不是工具注册表，也不持有会话或模型；工具可见性由 Host 的 ToolRegistry
 * 通过 {@link ToolRegistry.visibleFor} 计算（见 core/tools.ts）。
 */

import { createHash } from 'node:crypto';
import { validatePreset, type Preset } from './preset.js';

/** 已登记的 preset 及其内容修订号。 */
export interface ResolvedPreset {
  readonly name: string;
  /** 配置内容的稳定摘要；内容变化时 revision 随之变化。 */
  readonly revision: string;
  readonly definition: Preset;
}

export class PresetRegistry {
  private readonly presets = new Map<string, ResolvedPreset>();

  /** 校验并登记一份 preset；同名重复注册直接报错。 */
  register(input: unknown): ResolvedPreset {
    const definition = validatePreset(input);
    if (this.presets.has(definition.name)) {
      throw new Error(`preset "${definition.name}" is already registered`);
    }
    const resolved: ResolvedPreset = {
      name: definition.name,
      revision: revisionOf(definition),
      definition,
    };
    this.presets.set(definition.name, resolved);
    return resolved;
  }

  /** 按名解析；未知名字报错，调用方负责决定如何降级。 */
  resolve(name: string): ResolvedPreset {
    const resolved = this.presets.get(name);
    if (resolved === undefined) throw new Error(`unknown preset "${name}"`);
    return resolved;
  }

  list(): readonly ResolvedPreset[] {
    return [...this.presets.values()];
  }
}

/**
 * 内容修订号：对归一化后的定义做 SHA-256 截断。
 *
 * 不用自增计数器，是因为修订号要能跨进程复现：同一个定义重建出来
 * 必须得到同一个 revision，消费方才能判断日志里的组合是否仍可用。
 */
function revisionOf(preset: Preset): string {
  const canonical = JSON.stringify({
    name: preset.name,
    persona: preset.persona,
    systemPrompt: preset.systemPrompt,
    tools: preset.tools,
    flags: preset.flags,
  });
  return createHash('sha256').update(canonical).digest('hex').slice(0, 12);
}
