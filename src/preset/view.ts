/**
 * 一次 preset 绑定对应的「会话视图」。
 *
 * 对应 deepseek-harness 中 preset 代际（generation）提供的注册视图：
 * - 工具只能看到 preset 授权清单里的定义（Host 仍是唯一的 ToolRegistry）
 * - 系统提示词只来自 preset 的 persona / systemPrompt / flags
 *
 * 视图是派生数据，不是注册表：切换 preset 时旧视图被 dispose，
 * 新视图按新清单重建，未授权工具对当前会话不可见。
 */

import type { ToolSchema } from '../core/llm.js';
import type { ToolDefinition, ToolRegistry } from '../core/tools.js';
import { renderSystemPrompt } from './preset.js';
import type { ResolvedPreset } from './registry.js';

export class PresetView {
  readonly binding: ResolvedPreset;
  readonly systemPrompt: string;

  private toolDefinitions: ToolDefinition[] = [];
  private toolSchemas: ToolSchema[] = [];
  private disposedFlag = false;

  constructor(binding: ResolvedPreset, tools: ToolRegistry, runtimeContext?: string) {
    this.binding = binding;
    this.systemPrompt = renderSystemPrompt(binding.definition, runtimeContext);
    this.toolDefinitions = [...tools.visibleFor(binding.definition.tools)];
    this.toolSchemas = this.toolDefinitions.map(definition => ({
      name: definition.name,
      description: definition.description,
      parameters: definition.parameters,
    }));
  }

  get tools(): readonly ToolDefinition[] {
    return this.toolDefinitions;
  }

  get schemas(): readonly ToolSchema[] {
    return this.toolSchemas;
  }

  get disposed(): boolean {
    return this.disposedFlag;
  }

  /** 释放视图持有的工具引用；重复调用无副作用。 */
  dispose(): void {
    if (this.disposedFlag) return;
    this.disposedFlag = true;
    this.toolDefinitions = [];
    this.toolSchemas = [];
  }
}
