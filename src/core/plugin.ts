/**
 * 插件模块契约。
 *
 * 插件只拿到 Host 的 ToolRegistry 和自己的只读配置；它不认识 App、
 * 会话或模型。App 通过加载器按配置装载插件，不直接 import 具体工具。
 */

import type { ToolRegistry } from './tools.js';

/** 插件配置：来自配置文件的 JSON 对象，提前归一化为只读。 */
export type PluginConfig = Readonly<Record<string, unknown>>;

export interface PluginContext {
  /** Host 唯一工具注册表；插件把自己的工具注册进来。 */
  readonly tools: ToolRegistry;
  /** 该插件专属配置；App 不读取、不解释这些字段。 */
  readonly config: PluginConfig;
}

export interface Plugin {
  /** 插件名，用于诊断与重复加载提示。 */
  readonly name: string;
  /** 注册工具或资源；可以异步。 */
  register(ctx: PluginContext): void | Promise<void>;
}
