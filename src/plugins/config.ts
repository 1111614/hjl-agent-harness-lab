/**
 * Host 配置文件读取：缺文件、JSON 语法错误、缺默认 preset 都转成
 * 带 code 的结构化错误，方便 App 统一打印后退出。
 */

import { readFileSync } from 'node:fs';

export type HostConfigErrorCode = 'read' | 'parse' | 'shape';

export class HostConfigError extends Error {
  readonly code: HostConfigErrorCode;

  constructor(code: HostConfigErrorCode, message: string) {
    super(message);
    this.name = 'HostConfigError';
    this.code = code;
  }
}

export interface HostConfig {
  /** 原始 JSON；插件加载器只读取其中的 plugins 字段。 */
  readonly raw: unknown;
  readonly defaultPreset: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function readHostConfig(url: URL): HostConfig {
  let text: string;
  try {
    text = readFileSync(url, 'utf8');
  } catch (error) {
    throw new HostConfigError('read', `cannot read ${url.pathname}: ${messageOf(error)}`);
  }

  let raw: unknown;
  try {
    raw = JSON.parse(text) as unknown;
  } catch (error) {
    throw new HostConfigError('parse', `invalid JSON in ${url.pathname}: ${messageOf(error)}`);
  }

  if (!isRecord(raw) || typeof raw.defaultPreset !== 'string' || raw.defaultPreset.trim() === '') {
    throw new HostConfigError('shape', '"defaultPreset" must be a non-empty string');
  }

  return { raw, defaultPreset: raw.defaultPreset.trim() };
}
