/**
 * 对话与模型协议词汇（内核的模型 seam）。
 *
 * 对应 deepseek-harness `packages/llm/llm`——core 各包共享的消息、内容块、
 * 工具 schema 与模型调用类型。本内核把它视为 core 的一部分。
 *
 * 保留：
 *   - Message / ContentBlock（text、tool-call；工具结果以独立 role:'tool' 消息表达）
 *   - ToolSchema 及其 JSON Schema 子集（ObjectSchema 等）
 *   - ModelRequest / ModelResponse / ModelClient.chat 单方法 seam
 *
 * 砍掉：
 *   - 流式分片协议（仅保留最小 StreamChunk 占位，当前走非流式）
 *   - usage / token 统计、provider 能力协商、prepareCall、重试、适配器默认值
 *   - 图片等非文本内容块
 */

// ---------------------------------------------------------------------------
// 消息
// ---------------------------------------------------------------------------

/** 纯文本内容块。 */
export interface TextBlock {
  readonly type: 'text';
  readonly text: string;
}

/** 模型发起的一次工具调用；`arguments` 是模型产出的原始 JSON 字符串。 */
export interface ToolCallBlock {
  readonly type: 'tool-call';
  readonly callId: string;
  readonly name: string;
  /** 未经解析的 JSON 文本，与模型输出保持一致，便于日志审计。 */
  readonly arguments: string;
}

/**
 * 助手消息的内容块。
 *
 * 工具结果不作为内容块，而是独立的 `ToolResultMessage`（role: 'tool'）——
 * 这与 OpenAI 兼容协议及本内核的消息派生规则一致。
 */
export type ContentBlock = TextBlock | ToolCallBlock;

export interface UserMessage {
  readonly role: 'user';
  readonly content: string;
}

export interface AssistantMessage {
  readonly role: 'assistant';
  readonly content: readonly ContentBlock[];
}

/** 工具执行结果，回灌给模型的历史条目。 */
export interface ToolResultMessage {
  readonly role: 'tool';
  readonly callId: string;
  readonly name: string;
  readonly content: string;
  readonly isError: boolean;
}

export type Message = UserMessage | AssistantMessage | ToolResultMessage;

/** 类型守卫：从内容块数组中筛出工具调用。 */
export function isToolCall(block: ContentBlock): block is ToolCallBlock {
  return block.type === 'tool-call';
}

// ---------------------------------------------------------------------------
// 工具 schema（JSON Schema 的一个小子集，不做完整校验器）
// ---------------------------------------------------------------------------

interface SchemaBase {
  readonly description?: string;
}

export interface StringSchema extends SchemaBase {
  readonly type: 'string';
}

export interface NumberSchema extends SchemaBase {
  readonly type: 'number';
}

export interface IntegerSchema extends SchemaBase {
  readonly type: 'integer';
}

export interface BooleanSchema extends SchemaBase {
  readonly type: 'boolean';
}

export interface ArraySchema extends SchemaBase {
  readonly type: 'array';
  readonly items: JsonSchema;
}

export interface ObjectSchema extends SchemaBase {
  readonly type: 'object';
  readonly properties: Readonly<Record<string, JsonSchema>>;
  readonly required?: readonly string[];
}

export type JsonSchema =
  | StringSchema
  | NumberSchema
  | IntegerSchema
  | BooleanSchema
  | ArraySchema
  | ObjectSchema;

/** 暴露给模型的工具声明；`execute` 等实现细节绝不出现在这里。 */
export interface ToolSchema {
  readonly name: string;
  readonly description: string;
  readonly parameters: ObjectSchema;
}

// ---------------------------------------------------------------------------
// 模型调用
// ---------------------------------------------------------------------------

/** 一次完整的模型请求：系统指令 + 派生历史 + 可用工具声明。 */
export interface ModelRequest {
  /** 已渲染的系统提示词；空字符串表示不带系统消息。 */
  readonly system: string;
  /** 模型可见历史，按时间顺序。 */
  readonly messages: readonly Message[];
  /** 当前可调用的工具；为空数组表示不提供工具。 */
  readonly tools: readonly ToolSchema[];
}

/** 一次模型调用的结果。 */
export interface ModelResponse {
  /** 模型产出的完整 assistant 消息，将原样写入会话日志。 */
  readonly message: AssistantMessage;
  /** provider 报告的结束原因，仅用于诊断；本内核不据此改变控制流。 */
  readonly finishReason?: string;
}

/**
 * 模型客户端 seam。
 *
 * 实现方负责把 ModelRequest 翻译成具体协议请求，并把响应映射回 ModelResponse。
 * 内核其余部分不认识 provider、HTTP 或鉴权。
 */
export interface ModelClient {
  chat(request: ModelRequest): Promise<ModelResponse>;
}

/**
 * 流式分片占位。
 *
 * 当前内核只走非流式 `chat()`；保留最小联合类型，便于后续把
 * `ModelClient.chat` 扩展为流式实现时不必重新定义词汇。
 */
export type StreamChunk =
  | { readonly type: 'text-delta'; readonly text: string }
  | { readonly type: 'done' };
