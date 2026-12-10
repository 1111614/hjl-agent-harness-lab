/**
 * 内核单元测试。
 *
 * 运行方式：`npm test` → 先 `tsc` 构建，再由 Node 内置测试运行器执行。
 * 测试针对编译产物 `dist/`（Node 原生 TS 不支持源码里的 .js 相对导入），
 * 因此同时验证了「源码 + 编译产物」两层。
 *
 * 只用 node:test 与 node:assert，不引入第三方测试框架。
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { createAgent } from '../dist/core/agent-loop.js';
import type { Agent } from '../dist/core/agent.js';
import type {
  AssistantMessage,
  ModelClient,
  ModelRequest,
  ModelResponse,
} from '../dist/core/llm.js';
import { ToolRegistry, defineTool } from '../dist/core/tools.js';
import { PresetRegistry, type ResolvedPreset } from '../dist/preset/index.js';

// ---------------------------------------------------------------------------
// 测试替身
// ---------------------------------------------------------------------------

/** 按队列依次返回响应的假模型；用尽后抛错，暴露测试用例设计问题。 */
function scripted(responses: AssistantMessage[]): ModelClient {
  const queue = [...responses];
  return {
    async chat(): Promise<ModelResponse> {
      const next = queue.shift();
      if (next === undefined) throw new Error('mock model ran out of scripted responses');
      return { message: next };
    },
  };
}

function text(content: string): AssistantMessage {
  return { role: 'assistant', content: [{ type: 'text', text: content }] };
}

function toolCall(
  callId: string,
  name: string,
  args: Record<string, unknown>,
): AssistantMessage {
  return {
    role: 'assistant',
    content: [
      { type: 'tool-call', callId, name, arguments: JSON.stringify(args) },
    ],
  };
}

/** 每个测试都用独立的注册表，避免用例间共享状态。 */
function makeEchoTools(): ToolRegistry {
  const registry = new ToolRegistry();
  registry.register(
    defineTool({
      name: 'echo',
      description: 'Echo text back',
      parameters: {
        type: 'object',
        properties: { text: { type: 'string' } },
        required: ['text'],
      },
      async execute(args: { text: string }): Promise<string> {
        return `echo: ${args.text}`;
      },
    }),
  );
  return registry;
}

function makePreset(tools: string[] = ['echo']): ResolvedPreset {
  return new PresetRegistry().register({
    name: 'test',
    persona: 'test system prompt',
    systemPrompt: '',
    tools,
    flags: { includeRuntimeContext: false, readOnly: false },
  });
}

function makeAgent(options: {
  model: ModelClient;
  maxSteps?: number;
  id?: string;
}): Agent {
  return createAgent({
    id: options.id ?? 'test-agent',
    preset: makePreset(),
    model: options.model,
    tools: makeEchoTools(),
    ...(options.maxSteps === undefined ? {} : { maxSteps: options.maxSteps }),
  });
}

function eventTypes(agent: Agent): string[] {
  return agent.session.eventsSnapshot().map(event => event.type);
}

// ---------------------------------------------------------------------------
// 用例
// ---------------------------------------------------------------------------

test('正常工具回路：user → assistant(tool-call) → tool → assistant，turn 正常结束', async () => {
  const agent = makeAgent({
    model: scripted([
      toolCall('c1', 'echo', { text: 'hi' }),
      text('done'),
    ]),
  });

  const result = await agent.run('go');

  assert.deepEqual(result.reason, { kind: 'completed' });
  assert.deepEqual(eventTypes(agent), [
    'turn/start',
    'user/message',
    'step/start',
    'assistant/message',
    'tool/result',
    'step/end',
    'step/start',
    'assistant/message',
    'step/end',
    'turn/end',
  ]);

  const messages = agent.session.deriveMessages();
  assert.deepEqual(messages.map(message => message.role), [
    'user',
    'assistant',
    'tool',
    'assistant',
  ]);

  const toolResult = messages[2];
  assert.ok(toolResult.role === 'tool', '第三条消息应为工具结果');
  assert.equal(toolResult.callId, 'c1');
  assert.equal(toolResult.isError, false);
  assert.equal(toolResult.content, 'echo: hi');

  assert.equal(result.message?.content[0]?.type, 'text');
});

test('连续两轮 run：历史累积，结束后状态回到 idle', async () => {
  const agent = makeAgent({
    model: scripted([text('reply one'), text('reply two')]),
  });

  const first = await agent.run('first input');
  assert.equal(agent.status, 'idle');
  const second = await agent.run('second input');
  assert.equal(agent.status, 'idle');

  assert.equal(first.turn, 1);
  assert.equal(second.turn, 2);
  assert.equal(agent.session.lastTurn, 2);

  const messages = agent.session.deriveMessages();
  assert.deepEqual(messages.map(message => message.role), [
    'user',
    'assistant',
    'user',
    'assistant',
  ]);
  assert.deepEqual(
    messages.filter(message => message.role === 'user').map(message => message.content),
    ['first input', 'second input'],
  );
});

test('参数校验失败：工具返回结构化错误，isError=true，轮次不中断', async () => {
  const agent = makeAgent({
    model: scripted([
      // text 应为 string，这里故意传 number
      toolCall('c-bad', 'echo', { text: 123 }),
      text('saw the error and continued'),
    ]),
  });

  const result = await agent.run('bad args');

  assert.deepEqual(result.reason, { kind: 'completed' });

  const messages = agent.session.deriveMessages();
  assert.deepEqual(messages.map(message => message.role), [
    'user',
    'assistant',
    'tool',
    'assistant',
  ]);

  const toolResult = messages[2];
  assert.ok(toolResult.role === 'tool');
  assert.equal(toolResult.isError, true);
  assert.match(toolResult.content, /^Error: Invalid arguments: arguments\.text: expected string/);

  // 失败结果只会作为普通工具结果写入，轮次照常继续到最终回复。
  const finalAssistant = messages[3];
  assert.ok(finalAssistant.role === 'assistant');
  assert.equal(finalAssistant.content[0]?.type, 'text');
});

test('模型抛异常：step/end 与 turn/end 成对写入', async () => {
  const agent = makeAgent({
    model: {
      async chat(): Promise<ModelResponse> {
        throw new Error('provider down');
      },
    },
  });

  const result = await agent.run('boom');

  assert.deepEqual(result.reason, { kind: 'error', message: 'provider down' });

  const types = eventTypes(agent);
  const stepStarts = types.filter(type => type === 'step/start').length;
  const stepEnds = types.filter(type => type === 'step/end').length;
  assert.equal(stepStarts, 1);
  assert.equal(stepEnds, stepStarts, '每个 step/start 都必须有配对的 step/end');

  // 日志必须以 step/end → turn/end 收尾，不允许悬空的 step。
  assert.deepEqual(types.slice(-2), ['step/end', 'turn/end']);

  const turnEnd = agent.session.eventsOfTurn(1, 'turn/end')[0];
  assert.ok(turnEnd !== undefined);
  if (turnEnd.type !== 'turn/end') assert.fail('expected a turn/end event');
  assert.deepEqual(turnEnd.data.reason, { kind: 'error', message: 'provider down' });
});

test('步数上限：返回 max-steps 结果并标记 truncated', async () => {
  let call = 0;
  const systemPrompts: string[] = [];
  const agent = makeAgent({
    maxSteps: 3,
    model: {
      async chat(request: ModelRequest): Promise<ModelResponse> {
        systemPrompts.push(request.system);
        call += 1;
        return { message: toolCall(`loop-${call}`, 'echo', { text: `round ${call}` }) };
      },
    },
  });

  const result = await agent.run('loop forever');

  assert.deepEqual(result.reason, { kind: 'max-steps', limit: 3 });

  const types = eventTypes(agent);
  assert.equal(types.filter(type => type === 'step/start').length, 3);
  assert.equal(types.filter(type => type === 'step/end').length, 3);
  assert.equal(types[types.length - 1], 'turn/end');

  const turnEnd = agent.session.eventsOfTurn(1, 'turn/end')[0];
  assert.ok(turnEnd !== undefined);
  if (turnEnd.type !== 'turn/end') assert.fail('expected turn/end');
  assert.equal(turnEnd.data.truncated, true);

  // 距离上限还剩一步时开始注入收尾提示。
  assert.doesNotMatch(systemPrompts[0], /请立即基于已有结果作答/);
  assert.match(systemPrompts[1], /请立即基于已有结果作答/);
  assert.match(systemPrompts[2], /请立即基于已有结果作答/);

  const toolResults = agent.session
    .deriveMessages()
    .filter(message => message.role === 'tool');
  assert.equal(toolResults.length, 3);
});

test('重复注册工具：抛出 already registered 错误', () => {
  const registry = new ToolRegistry();
  const definition = defineTool({
    name: 'dup',
    description: 'duplicate me',
    parameters: { type: 'object', properties: {} },
    async execute(): Promise<string> {
      return 'ok';
    },
  });

  registry.register(definition);

  assert.throws(
    () => registry.register(definition),
    /tool "dup" is already registered/,
  );

  // 注销后可以重新注册同一个名字。
  const dispose = registry.register(
    defineTool({
      name: 'other',
      description: 'other',
      parameters: { type: 'object', properties: {} },
      async execute(): Promise<string> {
        return 'other';
      },
    }),
  );
  dispose();
  assert.equal(registry.get('other'), undefined);
});
