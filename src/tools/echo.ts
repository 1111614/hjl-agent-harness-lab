/**
 * 回显工具：把模型传入的文本原样返回。
 *
 * 作用不是实用，而是验证「模型 → 工具 → 日志 → 模型」这条回路：
 * 结果文本与入参完全一致时，任何环节的丢失或改写都会立刻暴露。
 */

import type { Plugin, PluginContext } from '../core/plugin.js';
import { defineTool } from '../core/tools.js';

export const echoTool = defineTool({
  name: 'echo',
  description: '把收到的文本原样返回，用于验证工具调用回路。',
  parameters: {
    type: 'object',
    properties: {
      text: { type: 'string', description: '要回显的文本' },
    },
    required: ['text'],
  },
  async execute(args: { text: string }): Promise<string> {
    return args.text;
  },
});

/** 插件入口：echo 没有专属配置。 */
export default {
  name: 'echo',
  register({ tools }: PluginContext): void {
    tools.register(echoTool);
  },
} satisfies Plugin;
