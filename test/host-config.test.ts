/**
 * Host 配置读取：缺文件、JSON 语法错误、正常配置。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { HostConfigError, readHostConfig } from '../dist/plugins/config.js';

function errorCode(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    return error instanceof HostConfigError ? error.code : 'unexpected';
  }
  return 'none';
}

test('plugins.json 缺失返回 read 错误', () => {
  const missing = pathToFileURL(join(tmpdir(), `missing-${String(Date.now())}.json`));
  assert.equal(errorCode(() => readHostConfig(missing)), 'read');
});

test('plugins.json JSON 语法错误返回 parse 错误', () => {
  const dir = mkdtempSync(join(tmpdir(), 'host-config-'));
  const file = join(dir, 'plugins.json');
  writeFileSync(file, '{ this is not json', 'utf8');

  try {
    assert.equal(errorCode(() => readHostConfig(pathToFileURL(file))), 'parse');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('defaultPreset 缺失或形状非法返回 shape 错误', () => {
  const dir = mkdtempSync(join(tmpdir(), 'host-config-'));
  const file = join(dir, 'plugins.json');

  try {
    for (const body of [
      JSON.stringify({ plugins: [] }),
      JSON.stringify({ defaultPreset: 42, plugins: [] }),
      JSON.stringify({ defaultPreset: '', plugins: [] }),
    ]) {
      writeFileSync(file, body, 'utf8');
      assert.equal(errorCode(() => readHostConfig(pathToFileURL(file))), 'shape');
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('合法配置返回 defaultPreset 与原始配置', () => {
  const dir = mkdtempSync(join(tmpdir(), 'host-config-'));
  const file = join(dir, 'plugins.json');
  writeFileSync(
    file,
    JSON.stringify({ defaultPreset: 'researcher', plugins: [] }),
    'utf8',
  );

  try {
    const config = readHostConfig(pathToFileURL(file));
    assert.equal(config.defaultPreset, 'researcher');
    assert.deepEqual(config.raw, { defaultPreset: 'researcher', plugins: [] });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
