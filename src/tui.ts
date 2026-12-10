/**
 * 最小 TUI：零第三方依赖，只用 node:readline 与 ANSI 转义码。
 *
 * Host 负责：全局工具注册表、会话、模型适配器、preset 名单。
 * preset 负责：persona、提示词、授权工具子集、flags。
 *
 * 每一轮结束后，会话事件会同步追加到
 * `.dsh/sessions/<sessionId>/session.jsonl`（绝对路径显示在状态栏下方）。
 */

import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createInterface, emitKeypressEvents, type Interface } from 'node:readline';

import { DeepSeekModel, deepSeekConfigFromEnv } from './adapters/deepseek-model.js';
import { MockModel } from './adapters/mock-model.js';
import { AgentRegistry } from './core/agent.js';
import { AgentLoop } from './core/agent-loop.js';
import { isToolCall } from './core/llm.js';
import type { ResolvedPreset } from './preset/index.js';
import { loadPlugins } from './plugins/loader.js';
import { readHostConfig } from './plugins/config.js';
import { assertPresetTools, loadPresets } from './plugins/preset-loader.js';
import { renderMarkdown } from './tui-render.js';

// ---------------------------------------------------------------------------
// 颜色（遵循 NO_COLOR）
// ---------------------------------------------------------------------------

const COLOR = process.env.NO_COLOR === undefined;
const paint = (code: string, text: string): string =>
  COLOR ? `\x1b[${code}m${text}\x1b[0m` : text;

const cyan = (text: string) => paint('36', text);
const yellow = (text: string) => paint('33', text);
const green = (text: string) => paint('32', text);
const gray = (text: string) => paint('90', text);
const userBar = (text: string) =>
  COLOR ? `\x1b[48;5;236m\x1b[97m${text}\x1b[0m` : text;

const LOGO = [
  '  █████╗  ██████╗ ███████╗███╗   ██╗████████╗',
  ' ██╔══██╗██╔════╝ ██╔════╝████╗  ██║╚══██╔══╝',
  ' ███████║██║  ███╗█████╗  ██╔██╗ ██║   ██║   ',
  ' ██╔══██║██║   ██║██╔══╝  ██║╚██╗██║   ██║   ',
  ' ██║  ██║╚██████╔╝███████╗██║ ╚████║   ██║   ',
  ' ╚═╝  ╚═╝ ╚═════╝ ╚══════╝╚═╝  ╚═══╝   ╚═╝   ',
  '            a g e n t - h a r n e s s        ',
];

// ---------------------------------------------------------------------------
// Host 组装
// ---------------------------------------------------------------------------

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

const deepSeekConfig = deepSeekConfigFromEnv();
const model = deepSeekConfig === undefined ? new MockModel() : new DeepSeekModel(deepSeekConfig);
// 状态栏固定显示 provider/model；preset 切换不参与。
const modelLabel = deepSeekConfig === undefined
  ? 'mock/mock-model'
  : `deepseek/${deepSeekConfig.model ?? 'deepseek-chat'}`;

const sessionId = `tui-${Date.now()}`;
const agent = new AgentRegistry(new AgentLoop()).create({
  id: sessionId,
  preset: defaultPreset,
  runtimeContext: `cwd: ${process.cwd()}`,
  model,
  tools,
});

// 会话日志：每 append 一条事件，同步写一行 JSONL。
const tracePath = resolve('.dsh', 'sessions', sessionId, 'session.jsonl');
mkdirSync(dirname(tracePath), { recursive: true });
writeFileSync(tracePath, '');
agent.session.onEvent(event => {
  appendFileSync(
    tracePath,
    `${JSON.stringify({
      seq: event.seq,
      time: new Date().toISOString(),
      type: event.type,
      data: event.data,
    })}\n`,
  );
});

// ---------------------------------------------------------------------------
// 状态与渲染
// ---------------------------------------------------------------------------

type TuiStatus = 'idle' | 'thinking' | 'tool';

const STATUS_LABEL: Readonly<Record<TuiStatus, string>> = {
  idle: '就绪',
  thinking: '思考中',
  tool: '工具调用中',
};

let status: TuiStatus = 'idle';
let running = false;
let cancelRequested = false;
let closed = false;

/** preset 切换后同步更新当前绑定。 */
let currentPreset: ResolvedPreset = defaultPreset;

const terminalWidth = (): number =>
  Math.max(40, Math.min(process.stdout.columns ?? 80, 100));

function printBanner(): void {
  console.log(LOGO.map(line => cyan(line.trimEnd())).join('\n'));
  console.log(gray('/help 帮助 · Esc 取消 · Ctrl+C 取消或退出'));
  console.log();
}

function printUserBar(question: string): void {
  const content = `  ${question}`;
  const width = terminalWidth();
  console.log(userBar(content.length >= width ? content : content.padEnd(width)));
}

function printAssistantText(text: string): void {
  // 只在渲染时转换 Markdown；session.jsonl 仍保存原始文本。
  const lines = renderMarkdown(text, { color: COLOR }).split('\n');
  lines.forEach((line, index) => {
    if (index === 0) console.log(`${gray('●')} ${line}`);
    else console.log(line.length > 0 ? `  ${line}` : '');
  });
}

function printSeparator(): void {
  console.log(cyan('─'.repeat(terminalWidth())));
}

function printStatus(): void {
  console.log(`${cyan(modelLabel)} ${gray('·')} ${STATUS_LABEL[status]} ${gray('·')} 待处理 0`);
}

function printTrace(): void {
  console.log(gray(`trace: ${tracePath}`));
}

const toolStartedAt = new Map<string, number>();

agent.session.onEvent(event => {
  if (event.type === 'assistant/message') {
    const calls = event.data.message.content.filter(isToolCall);
    if (calls.length > 0) {
      // 有工具调用时只渲染调用行，模型的前置说明不单独成段。
      for (const call of calls) {
        toolStartedAt.set(call.callId, Date.now());
        console.log(`${yellow('●')} ${cyan(call.name)} ${call.arguments}`);
      }
      return;
    }

    const text = event.data.message.content
      .filter(block => block.type === 'text')
      .map(block => block.text)
      .join('');
    if (text.trim().length > 0) printAssistantText(text);
    return;
  }

  if (event.type === 'tool/result') {
    const result = event.data.message;
    const started = toolStartedAt.get(result.callId);
    const elapsed = started === undefined ? 0 : Date.now() - started;
    toolStartedAt.delete(result.callId);
    status = 'tool';
    console.log(`${green('●')} ▸ ${cyan(result.name)} ${gray(`· ${String(elapsed)}ms`)}`);
  }
});

// ---------------------------------------------------------------------------
// 命令与轮次
// ---------------------------------------------------------------------------

function printHelp(): void {
  console.log(gray('命令:'));
  console.log('  /help              显示命令');
  console.log('  /tools             列出当前 preset 可见工具');
  console.log('  /preset            列出 preset');
  console.log('  /preset use <名称> 切换 preset（仅空白会话）');
  console.log('  /quit              退出');
}

function listTools(): void {
  const visible = tools.visibleFor(currentPreset.definition.tools);
  console.log(gray(`当前 preset: ${currentPreset.name}，可见工具 ${String(visible.length)} 个`));
  for (const definition of visible) {
    console.log(`  ${cyan(definition.name)} ${gray('—')} ${definition.description}`);
  }
}

function listPresets(): void {
  for (const preset of presets.list()) {
    const marker = preset.name === currentPreset.name ? '*' : ' ';
    const suffix = preset.name === defaultPreset.name ? gray(' [default]') : '';
    console.log(`${marker} ${cyan(preset.name)} ${gray(`(rev ${preset.revision})`)}${suffix}`);
  }
}

function usePreset(name: string): void {
  if (name.length === 0) {
    console.log(gray('用法: /preset use <名称>'));
    return;
  }
  try {
    const resolved = presets.resolve(name);
    agent.selectPreset(resolved);
    currentPreset = resolved;
    status = 'idle';
    console.log(gray(`preset 已切换为 ${resolved.name} (rev ${resolved.revision})`));
  } catch (error) {
    console.log(gray(`切换失败: ${error instanceof Error ? error.message : String(error)}`));
  }
}

/** 返回 true 表示退出。 */
function handleCommand(command: string): boolean {
  const parts = command.split(/\s+/);
  const name = parts[0] ?? '';

  switch (name) {
    case '/help':
      printHelp();
      return false;
    case '/tools':
      listTools();
      return false;
    case '/preset':
      if (parts[1] === 'use') usePreset(parts.slice(2).join(' '));
      else listPresets();
      return false;
    case '/quit':
    case '/exit':
      return true;
    default:
      console.log(gray(`未知命令: ${name}（输入 /help 查看帮助）`));
      return false;
  }
}

async function runTurn(input: string): Promise<void> {
  if (running) {
    console.log(gray('上一轮尚未结束，请稍候或按 Esc 取消'));
    return;
  }

  printUserBar(input);
  running = true;
  cancelRequested = false;
  status = 'thinking';

  try {
    const result = await agent.run(input);
    status = 'idle';
    switch (result.reason.kind) {
      case 'completed':
        console.log(gray('本轮完成'));
        break;
      case 'cancelled':
        console.log(gray('本轮已取消'));
        break;
      case 'max-steps':
        console.log(gray(`达到步数上限（${String(result.reason.limit)}），已强制收尾`));
        break;
      case 'error':
        console.log(gray(`本轮失败: ${result.reason.message}`));
        break;
    }
  } catch (error) {
    status = 'idle';
    console.log(gray(`本轮结束: ${error instanceof Error ? error.message : String(error)}`));
  } finally {
    running = false;
  }

  printSeparator();
  printStatus();
  printTrace();
}

// ---------------------------------------------------------------------------
// 输入循环
// ---------------------------------------------------------------------------

const rl: Interface = createInterface({
  input: process.stdin,
  output: process.stdout,
  terminal: process.stdin.isTTY === true,
});
emitKeypressEvents(process.stdin, rl);

function shutdown(): void {
  if (closed) return;
  closed = true;
  rl.close();
}

process.stdin.on('keypress', (_input: string, key: { name?: string }) => {
  if (key.name === 'escape' && running && !cancelRequested) {
    cancelRequested = true;
    agent.cancel();
    console.log(gray('已请求取消当前轮…'));
  }
});

rl.on('SIGINT', () => {
  if (running) {
    if (!cancelRequested) {
      cancelRequested = true;
      agent.cancel();
      console.log(gray('\n已请求取消当前轮；空闲时再按 Ctrl+C 退出'));
      return;
    }
  }
  shutdown();
});

const lineQueue: string[] = [];
let inputClosed = false;
let waiting: ((line: string | null) => void) | null = null;

rl.on('line', line => {
  if (waiting !== null) {
    const resolve = waiting;
    waiting = null;
    resolve(line);
    return;
  }
  lineQueue.push(line);
});

rl.on('close', () => {
  closed = true;
  inputClosed = true;
  if (waiting !== null) {
    const resolve = waiting;
    waiting = null;
    resolve(null);
  }
});

/**
 * 取下一行输入；用队列而不是 rl.question，避免管道 EOF 的 close
 * 与提问竞争时丢掉已经缓冲的行。
 */
function nextLine(): Promise<string | null> {
  // 已缓冲的行不再补打提示符；只有真正等待输入时才显示 "> "。
  if (lineQueue.length > 0) return Promise.resolve(lineQueue.shift() as string);
  if (inputClosed) return Promise.resolve(null);

  process.stdout.write('> ');
  return new Promise(resolve => {
    waiting = resolve;
  });
}

async function main(): Promise<void> {
  printBanner();

  while (true) {
    const answer = await nextLine();
    if (answer === null) break;

    const input = answer.trim();
    if (input.length === 0) continue;

    if (input.startsWith('/')) {
      if (handleCommand(input)) break;
      continue;
    }

    await runTurn(input);
  }

  if (!closed) shutdown();
}

void main();
