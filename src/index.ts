/**
 * 最小可运行 demo。
 *
 * 组装 Session + ToolRegistry + MockModel + AgentLoop，跑两轮对话：
 *   回合 1：工具调用回路（用户文本 → 工具调用 → 工具结果 → 最终回复）
 *   回合 2：网络工具回路（抓取 example.com，验证真实网络能力）
 *
 * 打印内容是会话日志的投影：看得到用户消息、模型响应、工具调用、
 * 工具结果、最终回复，以及完整的事件轨迹。
 */

import { AgentRegistry } from './core/agent.js';
import { AgentLoop } from './core/agent-loop.js';
import { loadPlugins } from './plugins/loader.js';
import { readHostConfig } from './plugins/config.js';
import { assertPresetTools, loadPresets } from './plugins/preset-loader.js';
import { MockModel } from './adapters/mock-model.js';
import { DeepSeekModel, deepSeekConfigFromEnv } from './adapters/deepseek-model.js';
import type { TurnResult } from './core/agent.js';
import type { Session } from './core/session.js';
import type { SessionEvent } from './core/types.js';

function fatal(scope: string, error: unknown): never {
  console.error(`${scope}: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

// App 只读配置并调用加载器；不 import 任何具体工具或 preset。
const hostConfig = (() => {
  try {
    return readHostConfig(new URL('../plugins.json', import.meta.url));
  } catch (error) {
    fatal('[config]', error);
  }
})();

const { tools, errors: pluginErrors } = await loadPlugins(hostConfig.raw);
if (pluginErrors.length > 0) {
  for (const error of pluginErrors) {
    console.error(`[plugin:${error.code}] ${error.plugin}: ${error.message}`);
  }
  process.exit(1);
}

const presets = (() => {
  try {
    const registry = loadPresets();
    assertPresetTools(registry, tools);
    return registry;
  } catch (error) {
    fatal('[preset]', error);
  }
})();

const defaultPreset = (() => {
  try {
    return presets.resolve(process.argv[2] ?? hostConfig.defaultPreset);
  } catch (error) {
    fatal('[preset]', error);
  }
})();

// 有 DEEPSEEK_API_KEY 就用真实模型，否则回退到脚本化 MockModel。
const deepSeekConfig = deepSeekConfigFromEnv();
const model = deepSeekConfig === undefined ? new MockModel() : new DeepSeekModel(deepSeekConfig);
const modelLabel = deepSeekConfig === undefined
  ? 'MockModel（未检测到 DEEPSEEK_API_KEY，使用离线假模型）'
  : `DeepSeekModel（${deepSeekConfig.model ?? 'deepseek-chat'} @ ${deepSeekConfig.baseUrl ?? 'https://api.deepseek.com/v1'}）`;

// 模型适配器由 Host 选定并注入；preset 不参与模型路由。
const registry = new AgentRegistry(new AgentLoop());
const agent = registry.create({
  id: 'demo-agent',
  preset: defaultPreset,
  runtimeContext: `cwd: ${process.cwd()}`,
  model,
  tools,
});

function printTurn(session: Session, result: TurnResult): void {
  const events = session.eventsOfTurn(result.turn);
  for (const event of events) printMessageEvent(event);

  console.log('─'.repeat(66));
  console.log(`事件轨迹: ${events.map(event => event.type).join(' → ')}`);
  console.log(`轮次 ${result.turn} 结束: ${formatReason(result)}`);
  console.log(`✅ 最终回复: ${finalText(result)}`);
}

function printMessageEvent(event: SessionEvent): void {
  switch (event.type) {
    case 'user/message':
      console.log(`👤 用户: ${event.data.message.content}`);
      break;

    case 'assistant/message':
      for (const block of event.data.message.content) {
        if (block.type === 'text') {
          console.log(`🤖 助手: ${block.text}`);
        } else {
          console.log(`🤖 助手 → 工具调用: ${block.name}(${block.arguments})`);
        }
      }
      break;

    case 'tool/result': {
      const message = event.data.message;
      console.log(
        `${message.isError ? '❌' : '🛠️ '} 工具结果 ${message.name}: ${oneLine(message.content)}`,
      );
      break;
    }

    default:
      break;
  }
}

function finalText(result: TurnResult): string {
  if (result.message === null) return '(无)';
  const parts: string[] = [];
  for (const block of result.message.content) {
    if (block.type === 'text') parts.push(block.text);
  }
  return parts.length > 0 ? parts.join(' ') : '(无文本内容)';
}

function formatReason(result: TurnResult): string {
  switch (result.reason.kind) {
    case 'completed':
      return 'completed（模型给出最终回复）';
    case 'max-steps':
      return `max-steps（达到步数上限 ${result.reason.limit}）`;
    case 'error':
      return `error（${result.reason.message}）`;
    case 'cancelled':
      return 'cancelled（本轮被取消）';
  }
}

function oneLine(content: string, limit = 200): string {
  const singleLine = content.replace(/\s+/g, ' ').trim();
  return singleLine.length > limit ? `${singleLine.slice(0, limit)}…` : singleLine;
}

async function main(): Promise<void> {
  console.log('=== 最简 TypeScript 内核 demo ===');
  console.log(
    `agent: ${agent.id} | preset: ${agent.preset.name} (rev ${agent.preset.revision})`
    + `\npresets: ${presets.list().map(preset => preset.name).join(', ')}`
    + `\ntools: ${agent.preset.definition.tools.join(', ')} (host: ${tools.list().map(tool => tool.name).join(', ')})`
    + `\nmodel: ${modelLabel}\n`,
  );

  console.log('=== 回合 1：工具调用回路 ===');
  printTurn(agent.session, await agent.run('你好，请把这句话回显给我。'));

  console.log('\n=== 回合 2：网络工具回路 ===');
  printTurn(
    agent.session,
    await agent.run('请抓取 https://example.com 的页面内容，看看标题是什么。'),
  );

  console.log(
    `\n会话统计: 事件数 ${agent.session.seq} | 消息数 ${agent.session.deriveMessages().length}`,
  );
}

void main();
