/**
 * Agent preset 的定义与校验。
 *
 * 对应 deepseek-harness `packages/preset/agent-preset`（声明式 preset 行）。
 *
 * 保留：
 *   - name / persona / systemPrompt / tools / flags 五个配置面
 *   - tools 是「授权工具名清单」，不含实现
 *   - flags：includeRuntimeContext、readOnly
 *
 * 明确不包含（按 dsh 边界）：
 *   - model / provider / reasoningEffort：模型路由属于 Host 平面
 *   - 注册表、会话、持久化、宿主服务
 *   - 技能 / 模式 / 压缩 / 委派：本内核尚未实现，仅保留扩展空间
 *
 * preset 不是安全沙箱：它只描述组合，执行仍在 Host 进程内。
 */

/** preset 的开关；两项都会在加载时归一为布尔值。 */
export interface PresetFlags {
  /** 是否把 Host 提供的运行时上下文并入系统提示词。 */
  readonly includeRuntimeContext: boolean;
  /** 只读模式：工具派发会拒绝未声明 readOnly 的工具。 */
  readonly readOnly: boolean;
}

/** 一份 preset 组合定义；不含任何模型或生命周期字段。 */
export interface Preset {
  readonly name: string;
  /** 人设文本，置于系统提示词最前。 */
  readonly persona: string;
  /** 附加系统提示词段。 */
  readonly systemPrompt: string;
  /** 授权工具名清单；顺序即模型可见顺序。 */
  readonly tools: readonly string[];
  readonly flags: PresetFlags;
}

const PRESET_FIELDS: ReadonlySet<string> = new Set([
  'name',
  'persona',
  'systemPrompt',
  'tools',
  'flags',
]);

const FLAG_FIELDS: ReadonlySet<string> = new Set([
  'includeRuntimeContext',
  'readOnly',
]);

function fail(message: string): never {
  throw new Error(`invalid preset: ${message}`);
}

/**
 * 校验并归一化一份 preset 配置。
 *
 * 拒绝未知字段——`model` / `provider` / `reasoningEffort` 因此会在加载时
 * 直接报错，而不是被静默带入组合。`tools` 必填（可以为空数组）。
 */
export function validatePreset(input: unknown): Preset {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    fail('config must be an object');
  }

  const record = input as Record<string, unknown>;
  const name = record.name;
  if (typeof name !== 'string' || name.trim().length === 0) {
    fail('"name" must be a non-empty string');
  }
  const label = `preset "${name}"`;

  for (const key of Object.keys(record)) {
    if (!PRESET_FIELDS.has(key)) {
      fail(`${label}: unsupported field "${key}"`);
    }
  }

  if (typeof record.persona !== 'string') {
    fail(`${label}: "persona" must be a string`);
  }
  if (typeof record.systemPrompt !== 'string') {
    fail(`${label}: "systemPrompt" must be a string`);
  }

  const tools = record.tools;
  if (
    !Array.isArray(tools)
    || tools.some(tool => typeof tool !== 'string' || tool.trim().length === 0)
  ) {
    fail(`${label}: "tools" must be an array of tool names`);
  }
  if (new Set(tools).size !== tools.length) {
    fail(`${label}: "tools" contains duplicates`);
  }

  const flags = { includeRuntimeContext: false, readOnly: false };
  const rawFlags = record.flags;
  if (rawFlags !== undefined) {
    if (typeof rawFlags !== 'object' || rawFlags === null || Array.isArray(rawFlags)) {
      fail(`${label}: "flags" must be an object`);
    }
    const flagRecord = rawFlags as Record<string, unknown>;
    for (const key of Object.keys(flagRecord)) {
      if (!FLAG_FIELDS.has(key)) {
        fail(`${label}: unsupported flag "${key}"`);
      }
    }
    for (const key of FLAG_FIELDS) {
      const value = flagRecord[key];
      if (value !== undefined && typeof value !== 'boolean') {
        fail(`${label}: flag "${key}" must be a boolean`);
      }
    }
    flags.includeRuntimeContext = flagRecord.includeRuntimeContext === true;
    flags.readOnly = flagRecord.readOnly === true;
  }

  return {
    name: name.trim(),
    persona: record.persona,
    systemPrompt: record.systemPrompt,
    tools: [...tools],
    flags,
  };
}

/**
 * 把 preset 渲染成系统提示词。
 *
 * 只做拼接：persona → systemPrompt → read-only 说明 → 可选运行时上下文。
 * 运行时上下文来自 Host，preset 只决定是否包含它。
 */
export function renderSystemPrompt(preset: Preset, runtimeContext?: string): string {
  const parts: string[] = [];
  if (preset.persona.trim().length > 0) parts.push(preset.persona.trim());
  if (preset.systemPrompt.trim().length > 0) parts.push(preset.systemPrompt.trim());
  if (preset.flags.readOnly) {
    parts.push('This session is read-only: do not modify files or external state.');
  }
  if (
    preset.flags.includeRuntimeContext
    && runtimeContext !== undefined
    && runtimeContext.trim().length > 0
  ) {
    parts.push(`# Runtime context\n${runtimeContext.trim()}`);
  }
  return parts.join('\n\n');
}
