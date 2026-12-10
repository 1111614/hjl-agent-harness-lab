/**
 * Preset JSON 加载与启动期工具授权校验。
 *
 * preset 文件只声明授权工具名；工具实例由插件加载器提供。
 * 文件读取、JSON 语法、重复 preset 名与非法规格都转成带 code 的错误。
 */

import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type { ToolRegistry } from '../core/tools.js';
import { PresetRegistry } from '../preset/index.js';

const DEFAULT_PRESET_DIR = new URL('../../presets/', import.meta.url);

export type PresetLoadErrorCode = 'read' | 'parse' | 'duplicate' | 'invalid';

export class PresetLoadError extends Error {
  readonly code: PresetLoadErrorCode;
  readonly file: string | undefined;

  constructor(code: PresetLoadErrorCode, message: string, file?: string) {
    super(message);
    this.name = 'PresetLoadError';
    this.code = code;
    this.file = file;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function loadPresets(directory: URL = DEFAULT_PRESET_DIR): PresetRegistry {
  const registry = new PresetRegistry();
  const dirPath = fileURLToPath(directory);

  let files: string[];
  try {
    files = readdirSync(dirPath)
      .filter(file => file.endsWith('.json'))
      .sort();
  } catch (error) {
    throw new PresetLoadError('read', `cannot read preset directory ${dirPath}: ${messageOf(error)}`);
  }

  if (files.length === 0) {
    throw new PresetLoadError('read', `no preset JSON files found in ${dirPath}`);
  }

  const seen = new Set<string>();

  for (const file of files) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(new URL(file, directory), 'utf8')) as unknown;
    } catch (error) {
      if (error instanceof SyntaxError) {
        throw new PresetLoadError('parse', `invalid JSON in preset ${file}: ${messageOf(error)}`, file);
      }
      throw new PresetLoadError('read', `cannot read preset ${file}: ${messageOf(error)}`, file);
    }

    const name = isRecord(parsed) && typeof parsed.name === 'string' ? parsed.name : undefined;
    if (name !== undefined && seen.has(name)) {
      throw new PresetLoadError('duplicate', `duplicate preset name "${name}" in ${file}`, file);
    }

    try {
      seen.add(registry.register(parsed).name);
    } catch (error) {
      throw new PresetLoadError('invalid', `invalid preset ${file}: ${messageOf(error)}`, file);
    }
  }

  return registry;
}

/**
 * 启动阶段校验每个 preset 授权的工具都已注册。
 * 未知工具会在创建 Agent 之前暴露，而不是等首次组装请求。
 */
export function assertPresetTools(presets: PresetRegistry, tools: ToolRegistry): void {
  for (const preset of presets.list()) {
    try {
      tools.visibleFor(preset.definition.tools);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`preset "${preset.name}" authorizes an unavailable tool: ${detail}`);
    }
  }
}
