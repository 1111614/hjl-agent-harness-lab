/**
 * DeepSeek（OpenAI 兼容）模型适配器。
 *
 * 负责两个方向的映射：
 *   1. 内核 ModelRequest → OpenAI /chat/completions 请求体
 *      （messages 的角色/工具消息、tools 的 function calling 声明）
 *   2. 响应里的 content + tool_calls → 内核 AssistantMessage
 *
 * 配置来自环境变量（见 .env.example）：
 *   - DEEPSEEK_API_KEY   必填；缺失时 deepSeekConfigFromEnv() 返回 undefined，
 *                        调用方据此回退到 MockModel
 *   - DEEPSEEK_BASE_URL  可选，默认 https://api.deepseek.com/v1
 *   - DEEPSEEK_MODEL     可选，默认 deepseek-chat
 *
 * 密钥只从环境读取，不写入代码、日志或异常消息。
 */

import type {
  AssistantMessage,
  ContentBlock,
  Message,
  ModelClient,
  ModelRequest,
  ModelResponse,
  ToolSchema,
} from '../core/llm.js';

export interface DeepSeekConfig {
  readonly apiKey: string;
  /** 形如 https://api.deepseek.com/v1 ，末尾斜杠会被去掉。 */
  readonly baseUrl?: string;
  /** 默认 `deepseek-chat`。 */
  readonly model?: string;
  /** 单次请求超时，默认 60 秒。 */
  readonly timeoutMs?: number;
}

const DEFAULT_BASE_URL = 'https://api.deepseek.com/v1';
const DEFAULT_MODEL = 'deepseek-chat';
const DEFAULT_TIMEOUT_MS = 60_000;

/**
 * 从环境变量解析配置；没有 API Key 时返回 undefined，便于调用方回退。
 * 空字符串按未设置处理。
 */
export function deepSeekConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): DeepSeekConfig | undefined {
  const apiKey = env.DEEPSEEK_API_KEY?.trim();
  if (apiKey === undefined || apiKey.length === 0) return undefined;

  const baseUrl = env.DEEPSEEK_BASE_URL?.trim();
  const model = env.DEEPSEEK_MODEL?.trim();

  return {
    apiKey,
    ...(baseUrl === undefined || baseUrl.length === 0 ? {} : { baseUrl }),
    ...(model === undefined || model.length === 0 ? {} : { model }),
  };
}

export class DeepSeekModel implements ModelClient {
  private readonly endpoint: string;
  private readonly apiKey: string;
  private readonly model: string;
  private readonly timeoutMs: number;

  constructor(config: DeepSeekConfig) {
    const apiKey = config.apiKey.trim();
    if (apiKey.length === 0) throw new Error('DeepSeek API key is required');

    const baseUrl = (config.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.endpoint = `${baseUrl}/chat/completions`;
    this.apiKey = apiKey;
    this.model = config.model ?? DEFAULT_MODEL;
    this.timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  async chat(request: ModelRequest): Promise<ModelResponse> {
    const body = {
      model: this.model,
      messages: toWireMessages(request),
      ...(request.tools.length > 0 ? { tools: toWireTools(request.tools) } : {}),
      stream: false,
    };

    const response = await fetch(this.endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!response.ok) {
      // 只截取响应体片段，避免把整页错误内容打进日志；不含密钥。
      const detail = (await response.text()).slice(0, 300);
      throw new Error(
        `DeepSeek API error HTTP ${response.status}${detail.length > 0 ? `: ${detail}` : response.statusText}`,
      );
    }

    const payload = (await response.json()) as ChatCompletionResponse;
    return { message: parseAssistantMessage(payload) };
  }
}

// ---------------------------------------------------------------------------
// 请求映射
// ---------------------------------------------------------------------------

interface WireFunctionCall {
  readonly name?: string;
  readonly arguments?: string;
}

interface WireToolCall {
  readonly id?: string;
  readonly type?: string;
  readonly function?: WireFunctionCall;
}

interface WireMessage {
  readonly role: 'system' | 'user' | 'assistant' | 'tool';
  readonly content: string | null;
  readonly tool_calls?: readonly WireToolCall[];
  readonly tool_call_id?: string;
}

interface WireTool {
  readonly type: 'function';
  readonly function: {
    readonly name: string;
    readonly description: string;
    readonly parameters: unknown;
  };
}

interface ChatCompletionResponse {
  readonly choices?: ReadonlyArray<{
    readonly message?: {
      readonly content?: unknown;
      readonly tool_calls?: readonly WireToolCall[];
    };
  }>;
  readonly error?: { readonly message?: string };
}

function toWireMessages(request: ModelRequest): WireMessage[] {
  const messages: WireMessage[] = [];
  if (request.system.length > 0) {
    messages.push({ role: 'system', content: request.system });
  }
  for (const message of request.messages) {
    messages.push(toWireMessage(message));
  }
  return messages;
}

function toWireMessage(message: Message): WireMessage {
  switch (message.role) {
    case 'user':
      return { role: 'user', content: message.content };

    case 'tool':
      // OpenAI 工具消息通过 tool_call_id 与助手的调用配对，不依赖名字。
      return {
        role: 'tool',
        content: message.content,
        tool_call_id: message.callId,
      };

    case 'assistant': {
      const textParts: string[] = [];
      const toolCalls: WireToolCall[] = [];

      for (const block of message.content) {
        if (block.type === 'text') {
          if (block.text.length > 0) textParts.push(block.text);
        } else {
          toolCalls.push({
            id: block.callId,
            type: 'function',
            function: { name: block.name, arguments: block.arguments },
          });
        }
      }

      const text = textParts.join('\n').trim();
      return {
        role: 'assistant',
        content: text.length > 0 ? text : null,
        ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
      };
    }
  }
}

function toWireTools(tools: readonly ToolSchema[]): WireTool[] {
  return tools.map(tool => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    },
  }));
}

// ---------------------------------------------------------------------------
// 响应映射
// ---------------------------------------------------------------------------

function parseAssistantMessage(payload: ChatCompletionResponse): AssistantMessage {
  if (payload.error?.message !== undefined) {
    throw new Error(`DeepSeek API error: ${payload.error.message}`);
  }

  const wire = payload.choices?.[0]?.message;
  if (wire === undefined) {
    throw new Error('DeepSeek response did not include choices[0].message');
  }

  const content: ContentBlock[] = [];

  if (typeof wire.content === 'string' && wire.content.length > 0) {
    content.push({ type: 'text', text: wire.content });
  }

  (wire.tool_calls ?? []).forEach((call, index) => {
    const name = call.function?.name;
    if (typeof name !== 'string' || name.length === 0) return;

    content.push({
      type: 'tool-call',
      // 理论上 provider 总是给 id；缺失时合成一个，保证调用与结果仍能配对。
      callId: typeof call.id === 'string' && call.id.length > 0
        ? call.id
        : `deepseek-call-${index}`,
      name,
      // 内核要求保留原始 JSON 字符串；provider 缺失时给空对象，交给工具校验处理。
      arguments: typeof call.function?.arguments === 'string'
        ? call.function.arguments
        : '{}',
    });
  });

  return { role: 'assistant', content };
}
