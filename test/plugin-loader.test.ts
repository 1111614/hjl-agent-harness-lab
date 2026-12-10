/**
 * 插件加载器测试：内置/自定义加载、重复插件/工具、缺配置、enabled:false。
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { loadPlugins } from '../dist/plugins/loader.js';

const CUSTOM = '../../fixtures/plugins/custom-tool.mjs';
const CUSTOM_2 = '../../fixtures/plugins/custom-tool-2.mjs';
const NEEDS_CONFIG = '../../fixtures/plugins/needs-config.mjs';

test('内置插件按名字加载并注册工具', async () => {
  const result = await loadPlugins({ plugins: [{ name: 'echo' }] });

  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.loaded, ['echo']);
  assert.equal(result.tools.get('echo')?.name, 'echo');

  const call = await result.tools.executeCall({
    type: 'tool-call',
    callId: 'c1',
    name: 'echo',
    arguments: JSON.stringify({ text: 'hi' }),
  });
  assert.equal(call.isError, false);
  assert.equal(call.content, 'hi');
});

test('自定义相对路径插件可以加载，并收到自己的 config', async () => {
  const result = await loadPlugins({
    plugins: [
      { name: 'fixture-custom', module: CUSTOM, config: { suffix: '!' } },
    ],
  });

  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.loaded, ['fixture-custom']);

  const tool = result.tools.get('fixture_custom');
  assert.ok(tool !== undefined);
  assert.equal(await tool.execute({ text: 'x' }), 'fixture:x:!');
});

test('重复插件 name 返回结构化错误', async () => {
  const result = await loadPlugins({
    plugins: [
      { name: 'first', module: CUSTOM },
      { name: 'second', module: CUSTOM },
    ],
  });

  assert.deepEqual(result.loaded, ['fixture-custom']);
  assert.equal(result.errors.length, 1);
  assert.equal(result.errors[0]?.code, 'config');
  assert.match(result.errors[0]?.message ?? '', /duplicate plugin name "fixture-custom"/);
});

test('不同插件注册同名工具返回明确错误', async () => {
  const result = await loadPlugins({
    plugins: [
      { name: 'first', module: CUSTOM },
      { name: 'second', module: CUSTOM_2 },
    ],
  });

  assert.deepEqual(result.loaded, ['fixture-custom']);
  assert.equal(result.errors.length, 1);
  assert.equal(result.errors[0]?.code, 'register');
  assert.match(result.errors[0]?.message ?? '', /already registered/);
});

test('enabled:false 的插件被跳过', async () => {
  const result = await loadPlugins({
    plugins: [{ name: 'echo', enabled: false }],
  });

  assert.deepEqual(result.loaded, []);
  assert.deepEqual(result.errors, []);
  assert.equal(result.tools.get('echo'), undefined);
});

test('插件缺配置返回结构化错误，不抛出', async () => {
  const missing = await loadPlugins({
    plugins: [{ name: 'needs', module: NEEDS_CONFIG }],
  });
  assert.equal(missing.errors.length, 1);
  assert.equal(missing.errors[0]?.code, 'register');
  assert.match(missing.errors[0]?.message ?? '', /missing config\.token/);

  const malformed = await loadPlugins({});
  assert.equal(malformed.errors.length, 1);
  assert.equal(malformed.errors[0]?.code, 'config');
  assert.match(malformed.errors[0]?.message ?? '', /"plugins" must be an array/);
});
