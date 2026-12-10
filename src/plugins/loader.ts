/**
 * 插件加载器：从配置装载内置/自定义插件并注册到 ToolRegistry。
 *
 * 配置形态（plugins.json）：
 *   {
 *     "plugins": [
 *       { "name": "echo" },
 *       { "name": "web-search", "config": { "timeoutMs": 15000 } },
 *       { "name": "my-tool", "module": "./custom/my-tool.js", "config": { ... } }
 *     ]
 *   }
 *
 * - 有 `module` 时按 ESM 相对说明符解析（相对本加载器模块），动态 import；
 * - 否则 `name` 映射到内置模块表；
 * - 模块必须 default export 一个 Plugin；
 * - 单个插件失败只记录结构化错误，不中断其它插件，也不向外抛异常。
 */

import type { Plugin } from '../core/plugin.js';
import { ToolRegistry } from '../core/tools.js';

export type PluginErrorCode = 'config' | 'module' | 'export' | 'register';

export interface PluginLoadError {
  readonly plugin: string;
  readonly code: PluginErrorCode;
  readonly message: string;
}

export interface PluginLoadResult {
  readonly tools: ToolRegistry;
  readonly loaded: readonly string[];
  readonly errors: readonly PluginLoadError[];
}

type PluginModule = { readonly default?: unknown };

const BUILTINS: Readonly<Record<string, () => Promise<PluginModule>>> = {
  echo: () => import('../tools/echo.js'),
  'fetch-url': () => import('../tools/fetch-url.js'),
  'web-search': () => import('../tools/web-search.js'),
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPlugin(value: unknown): value is Plugin {
  return isRecord(value)
    && typeof value.name === 'string'
    && typeof value.register === 'function';
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function entryId(entry: unknown, index: number): string {
  if (isRecord(entry)) {
    if (typeof entry.name === 'string' && entry.name.length > 0) return entry.name;
    if (typeof entry.module === 'string' && entry.module.length > 0) return entry.module;
  }
  return `<plugins[${String(index)}]>`;
}

export async function loadPlugins(config: unknown): Promise<PluginLoadResult> {
  const tools = new ToolRegistry();
  const loaded: string[] = [];
  const errors: PluginLoadError[] = [];
  const seenPlugins = new Set<string>();

  const result: PluginLoadResult = { tools, loaded, errors };

  if (!isRecord(config) || !Array.isArray(config.plugins)) {
    errors.push({
      plugin: '<config>',
      code: 'config',
      message: '"plugins" must be an array',
    });
    return result;
  }

  for (const [index, raw] of config.plugins.entries()) {
    const id = entryId(raw, index);

    if (!isRecord(raw)) {
      errors.push({ plugin: id, code: 'config', message: 'entry must be an object' });
      continue;
    }
    if (raw.enabled === false) continue;

    const rawConfig = raw.config;
    if (rawConfig !== undefined && !isRecord(rawConfig)) {
      errors.push({ plugin: id, code: 'config', message: '"config" must be an object' });
      continue;
    }

    let module: PluginModule;
    try {
      if (raw.module !== undefined) {
        if (
          typeof raw.module !== 'string'
          || !(raw.module.startsWith('./') || raw.module.startsWith('../'))
        ) {
          errors.push({
            plugin: id,
            code: 'config',
            message: '"module" must be a relative ESM specifier ("./..." or "../...")',
          });
          continue;
        }
        module = await import(new URL(raw.module, import.meta.url).href) as PluginModule;
      } else if (
        typeof raw.name === 'string'
        && Object.prototype.hasOwnProperty.call(BUILTINS, raw.name)
      ) {
        module = await BUILTINS[raw.name]!();
      } else {
        errors.push({
          plugin: id,
          code: 'config',
          message: `unknown built-in plugin "${String(raw.name)}"`,
        });
        continue;
      }
    } catch (error) {
      errors.push({
        plugin: id,
        code: 'module',
        message: `failed to import module: ${messageOf(error)}`,
      });
      continue;
    }

    const plugin = module.default;
    if (!isPlugin(plugin)) {
      errors.push({
        plugin: id,
        code: 'export',
        message: 'module must default-export a plugin with name and register()',
      });
      continue;
    }

    if (seenPlugins.has(plugin.name)) {
      errors.push({
        plugin: id,
        code: 'config',
        message: `duplicate plugin name "${plugin.name}"`,
      });
      continue;
    }

    try {
      // 浅冻结：App 不解释字段，插件只读自己的配置对象。
      await plugin.register({
        tools,
        config: Object.freeze({ ...(isRecord(rawConfig) ? rawConfig : {}) }),
      });
      seenPlugins.add(plugin.name);
      loaded.push(plugin.name);
    } catch (error) {
      errors.push({
        plugin: id,
        code: 'register',
        message: `register() failed: ${messageOf(error)}`,
      });
    }
  }

  return result;
}
