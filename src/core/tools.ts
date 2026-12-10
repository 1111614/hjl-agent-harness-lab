/**
 * 工具注册表与执行流水线。
 *
 * 对应 deepseek-harness `packages/core/tools`（src/index.ts、contracts.ts、
 * json-schema.ts、pipeline.ts、batch.ts 与 tool-executor-native）。
 *
 * 保留：
 *   - defineTool、注册表、schema 投影
 *   - 参数解析与校验、错误转结构化结果、按模型顺序执行
 *   - 固定流水线：查找 → 校验 → 执行 → 归一化
 *
 * 砍掉：
 *   - tools/pre-execute、tools/post-execute、tools/result 等 waterfall 钩子
 *   - guard（单调拒绝）、条件工具（when）、执行器抽象与 PTC
 *   - 并行池、独占屏障、展示层
 */

import type {
  JsonSchema,
  ObjectSchema,
  ToolCallBlock,
  ToolResultMessage,
  ToolSchema,
} from './llm.js';

/**
 * 一个可注册工具。
 *
 * `A` 由 TypeScript 从 `execute` 的参数注解推导：
 *
 * ```ts
 * const fetchUrl = defineTool({
 *   name: 'fetch_url',
 *   description: 'Fetch a URL and return its text.',
 *   parameters: {
 *     type: 'object',
 *     properties: { url: { type: 'string' } },
 *     required: ['url'],
 *   },
 *   async execute(args: { url: string }) { ... },   // A = { url: string }
 * })
 * ```
 *
 * 注意：推导只发生在编译期，运行期仍以 `parameters` schema 校验为准。
 * 必须给 `execute` 的参数写入类型注解；省略时 `A` 会退化为
 * `Record<string, unknown>`（成员类型为 `unknown`），编译期就失去检查。
 * 本内核不实现从 `parameters` schema 反推参数类型的机制。
 */
export interface ToolDefinition<A extends Record<string, unknown> = Record<string, unknown>> {
  readonly name: string;
  readonly description: string;
  readonly parameters: ObjectSchema;
  /** 只读工具；未声明视为有副作用。readOnly preset 下只有这些工具可执行。 */
  readonly readOnly?: boolean;
  execute(args: A): Promise<string>;
}

/** 声明工具；仅做类型收敛，不做副作用。 */
export function defineTool<A extends Record<string, unknown>>(
  definition: ToolDefinition<A>,
): ToolDefinition<A> {
  return definition;
}

export class ToolRegistry {
  /** 存储时擦除具体参数类型，执行前统一以 schema 校验结果为准。 */
  private readonly definitions = new Map<string, ToolDefinition<Record<string, unknown>>>();

  /**
   * 注册一个工具，返回注销函数。
   * 同名重复注册直接抛错——注册表不做「后写覆盖」。
   */
  register<A extends Record<string, unknown>>(definition: ToolDefinition<A>): () => void {
    if (this.definitions.has(definition.name)) {
      throw new Error(`tool "${definition.name}" is already registered`);
    }

    this.definitions.set(definition.name, {
      name: definition.name,
      description: definition.description,
      parameters: definition.parameters,
      readOnly: definition.readOnly,
      execute: args => definition.execute(args as A),
    });

    return () => {
      this.definitions.delete(definition.name);
    };
  }

  get(name: string): ToolDefinition<Record<string, unknown>> | undefined {
    return this.definitions.get(name);
  }

  list(): readonly ToolDefinition<Record<string, unknown>>[] {
    return [...this.definitions.values()];
  }

  /**
   * 按授权清单返回工具定义的可控视图。
   *
   * preset 只能看到这里列出的工具；顺序即调用方给定顺序。
   * 未知工具名直接报错——拼错的 preset 应在绑定前暴露，而不是静默降级。
   */
  visibleFor(toolNames: readonly string[]): readonly ToolDefinition<Record<string, unknown>>[] {
    const seen = new Set<string>();
    const visible: ToolDefinition<Record<string, unknown>>[] = [];

    for (const name of toolNames) {
      if (seen.has(name)) continue;
      const definition = this.definitions.get(name);
      if (definition === undefined) {
        throw new Error(`tool "${name}" is not registered`);
      }
      seen.add(name);
      visible.push(definition);
    }
    return visible;
  }

  /** 投影为模型可见声明；不暴露 execute 与任何实现细节。 */
  schemas(): ToolSchema[] {
    return this.list().map(definition => ({
      name: definition.name,
      description: definition.description,
      parameters: definition.parameters,
    }));
  }

  /**
   * 执行一次模型工具调用。
   *
   * 永不抛出：未知工具、坏 JSON、校验失败与执行异常都转成
   * `Error: <原因>` 的失败结果，交由模型决定下一步。
   */
  async executeCall(
    call: ToolCallBlock,
    options: { readonly readOnly?: boolean } = {},
  ): Promise<ToolResultMessage> {
    const definition = this.definitions.get(call.name);
    if (definition === undefined) {
      return failure(call, `Unknown tool "${call.name}"`);
    }
    if (options.readOnly === true && definition.readOnly !== true) {
      return failure(call, `Tool "${call.name}" is not permitted in read-only mode`);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(call.arguments);
    } catch (error) {
      return failure(call, `Invalid JSON arguments: ${errorMessage(error)}`);
    }

    if (!isPlainObject(parsed)) {
      return failure(call, 'Arguments must be a JSON object');
    }

    const errors = validateArguments(definition.parameters, parsed);
    if (errors.length > 0) {
      return failure(call, `Invalid arguments: ${errors.join('; ')}`);
    }

    try {
      const content = await definition.execute(parsed);
      return {
        role: 'tool',
        callId: call.callId,
        name: call.name,
        content,
        isError: false,
      };
    } catch (error) {
      return failure(call, errorMessage(error));
    }
  }
}

/** 按 schema 校验参数，返回人类可读的错误列表；空数组表示通过。 */
export function validateArguments(schema: ObjectSchema, value: unknown): string[] {
  const errors: string[] = [];
  validateValue(schema, value, 'arguments', errors);
  return errors;
}

function validateValue(
  schema: JsonSchema,
  value: unknown,
  path: string,
  errors: string[],
): void {
  switch (schema.type) {
    case 'string':
      if (typeof value !== 'string') errors.push(`${path}: expected string`);
      return;

    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        errors.push(`${path}: expected number`);
      }
      return;

    case 'integer':
      if (typeof value !== 'number' || !Number.isInteger(value)) {
        errors.push(`${path}: expected integer`);
      }
      return;

    case 'boolean':
      if (typeof value !== 'boolean') errors.push(`${path}: expected boolean`);
      return;

    case 'array':
      if (!Array.isArray(value)) {
        errors.push(`${path}: expected array`);
        return;
      }
      value.forEach((item, index) => {
        validateValue(schema.items, item, `${path}[${index}]`, errors);
      });
      return;

    case 'object': {
      if (!isPlainObject(value)) {
        errors.push(`${path}: expected object`);
        return;
      }
      for (const key of schema.required ?? []) {
        if (!(key in value)) errors.push(`${path}.${key}: required`);
      }
      for (const [key, child] of Object.entries(schema.properties)) {
        if (key in value) validateValue(child, value[key], `${path}.${key}`, errors);
      }
      return;
    }

    default:
      assertNever(schema);
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function failure(call: ToolCallBlock, reason: string): ToolResultMessage {
  return {
    role: 'tool',
    callId: call.callId,
    name: call.name,
    content: `Error: ${reason}`,
    isError: true,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function assertNever(value: never): never {
  throw new Error(`unhandled schema type: ${JSON.stringify(value)}`);
}
