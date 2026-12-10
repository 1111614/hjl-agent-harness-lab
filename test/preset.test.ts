/**
 * Preset 边界测试。
 *
 * 覆盖：
 *   1. 字段校验：缺 tools、出现 model 等 Host 字段时拒绝加载
 *   2. 切换 preset 后，模型可见工具随授权清单变化，未授权工具不可见
 *   3. `preset/selected` 写入日志，消费方可从日志投影重建当前 preset
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { createAgent } from '../dist/core/agent-loop.js';
import type { ModelClient, ModelRequest, ModelResponse } from '../dist/core/llm.js';
import { ToolRegistry, defineTool } from '../dist/core/tools.js';
import {
  presetFromSession,
  PresetRegistry,
  projectPreset,
} from '../dist/preset/index.js';

function text(content: string) {
  return { role: 'assistant' as const, content: [{ type: 'text' as const, text: content }] };
}

/** Host 的全局工具注册表：preset 只能按名字取子集，不能增删。 */
function makeTools(): ToolRegistry {
  const tools = new ToolRegistry();
  tools.register(defineTool({
    name: 'echo',
    description: 'Echo text',
    parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
    readOnly: true,
    async execute(args: { text: string }) {
      return `echo: ${args.text}`;
    },
  }));
  tools.register(defineTool({
    name: 'write_file',
    description: 'Write a file',
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    async execute(args: { path: string }) {
      return `wrote: ${args.path}`;
    },
  }));
  return tools;
}

function setupPresets() {
  const presets = new PresetRegistry();
  const reader = presets.register({
    name: 'reader',
    persona: 'You read.',
    systemPrompt: '',
    tools: ['echo'],
    flags: { includeRuntimeContext: false, readOnly: true },
  });
  const writer = presets.register({
    name: 'writer',
    persona: 'You write.',
    systemPrompt: '',
    tools: ['echo', 'write_file'],
    flags: { includeRuntimeContext: false, readOnly: false },
  });
  return { presets, reader, writer };
}

/** 记录每次请求的工具声明，用于观察可见性。 */
function capturingModel(seen: string[][]): ModelClient {
  return {
    async chat(request: ModelRequest): Promise<ModelResponse> {
      seen.push(request.tools.map(tool => tool.name));
      return { message: text('done') };
    },
  };
}

test('preset 加载：缺 tools 或出现 model 字段时拒绝', () => {
  const presets = new PresetRegistry();

  assert.throws(
    () => presets.register({ name: 'broken', persona: 'p', systemPrompt: '' }),
    /"tools"/,
  );

  assert.throws(
    () => presets.register({
      name: 'with-model',
      persona: 'p',
      systemPrompt: '',
      tools: [],
      model: 'deepseek-chat',
    }),
    /unsupported field "model"/,
  );

  assert.throws(
    () => presets.register({
      name: 'bad-flag',
      persona: 'p',
      systemPrompt: '',
      tools: [],
      flags: { readOnly: 'yes' },
    }),
    /flag "readOnly" must be a boolean/,
  );

  const ok = presets.register({
    name: 'reader',
    persona: 'p',
    systemPrompt: '',
    tools: ['echo'],
  });
  assert.equal(ok.name, 'reader');
  assert.match(ok.revision, /^[0-9a-f]{12}$/);
});

test('切换 preset 后可见工具随授权清单变化，未授权工具不可见', async () => {
  const tools = makeTools();
  const { reader, writer } = setupPresets();
  const seen: string[][] = [];
  const model = capturingModel(seen);

  // 授权清单本身决定可见集合；未知名字在视图构建时暴露。
  assert.deepEqual(tools.visibleFor(['echo']).map(tool => tool.name), ['echo']);
  assert.throws(() => tools.visibleFor(['write_file', 'missing']), /"missing" is not registered/);

  const readerAgent = createAgent({
    id: 'reader-agent',
    preset: reader,
    model,
    tools,
    maxSteps: 1,
  });
  await readerAgent.run('one');
  assert.deepEqual(seen[0], ['echo'], 'reader 只能看到授权工具');

  const switching = createAgent({
    id: 'switch-agent',
    preset: reader,
    model,
    tools,
    maxSteps: 1,
  });
  switching.selectPreset(writer);
  await switching.run('two');
  assert.deepEqual(seen[1], ['echo', 'write_file'], '切换后按新清单重建视图');
  assert.equal(switching.preset.name, 'writer');
  assert.equal(readerAgent.preset.name, 'reader', '旧会话的视图不受影响');
});

test('preset/selected 写入日志，可从日志投影出当前 preset', async () => {
  const tools = makeTools();
  const { presets, reader, writer } = setupPresets();
  const agent = createAgent({
    id: 'projection-agent',
    preset: reader,
    model: capturingModel([]),
    tools,
    maxSteps: 1,
  });

  assert.equal(projectPreset(agent.session), null, '未切换时没有选择记录');

  agent.selectPreset(writer);

  const event = agent.session
    .eventsSnapshot()
    .find(candidate => candidate.type === 'preset/selected');
  assert.ok(event !== undefined, '切换必须写日志');
  if (event.type !== 'preset/selected') assert.fail('expected preset/selected');

  assert.deepEqual(event.data, {
    preset: 'writer',
    revision: writer.revision,
    blankBefore: true,
  });

  assert.deepEqual(projectPreset(agent.session), event.data);

  const rebuilt = presetFromSession(presets, agent.session);
  assert.equal(rebuilt?.name, 'writer');
  assert.equal(rebuilt?.revision, writer.revision);
  assert.deepEqual(rebuilt?.definition.tools, ['echo', 'write_file']);

  // 跑过一轮后锁定，不能再切换。
  await agent.run('go');
  assert.throws(() => agent.selectPreset(reader), /locked after the first turn/);
});
