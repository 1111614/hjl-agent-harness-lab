/**
 * Preset JSON 加载与启动期授权校验。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

import { ToolRegistry } from '../dist/core/tools.js';
import { PresetRegistry } from '../dist/preset/index.js';
import {
  assertPresetTools,
  loadPresets,
  PresetLoadError,
} from '../dist/plugins/preset-loader.js';

function presetErrorCode(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    return error instanceof PresetLoadError ? error.code : 'unexpected';
  }
  return 'none';
}

test('presets 目录可加载 demo/researcher/local', () => {
  const presets = loadPresets();
  assert.deepEqual(
    presets.list().map(preset => preset.name).sort(),
    ['demo', 'local', 'researcher'],
  );
});

test('preset JSON 语法错误返回 parse 错误', () => {
  const dir = mkdtempSync(join(tmpdir(), 'presets-'));
  writeFileSync(join(dir, 'broken.json'), '{ not json', 'utf8');

  try {
    assert.equal(
      presetErrorCode(() => loadPresets(pathToFileURL(dir + sep))),
      'parse',
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('重复 preset 名返回 duplicate 错误', () => {
  const dir = mkdtempSync(join(tmpdir(), 'presets-'));
  const preset = {
    name: 'same',
    persona: '',
    systemPrompt: '',
    tools: [],
  };
  writeFileSync(join(dir, 'a.json'), JSON.stringify(preset), 'utf8');
  writeFileSync(join(dir, 'b.json'), JSON.stringify(preset), 'utf8');

  try {
    assert.equal(
      presetErrorCode(() => loadPresets(pathToFileURL(dir + sep))),
      'duplicate',
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('preset 授权不存在的工具时启动校验报错', () => {
  const presets = new PresetRegistry();
  presets.register({
    name: 'broken',
    persona: '',
    systemPrompt: '',
    tools: ['ghost_tool'],
  });

  assert.throws(
    () => assertPresetTools(presets, new ToolRegistry()),
    /preset "broken" authorizes an unavailable tool: tool "ghost_tool" is not registered/,
  );
});
