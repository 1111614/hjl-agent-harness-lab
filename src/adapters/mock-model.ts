/**
 * 脚本化假模型：不访问网络，按工具 schema 选择一次工具调用。
 *
 * 不识别具体工具名：从 request.tools 里按参数形状挑选
 *   - 输入含 URL 且某工具声明 url 参数 → 该工具；
 *   - 否则优先 query 参数（搜索类）、text 参数（回显类）；
 *   - 都不匹配时选第一个工具，并把用户文本填入第一个 string 参数。
 *
 * 工具结果回来后返回通用的摘要回复，适合离线演示与测试；真实 provider
 * 只需另实现 ModelClient。
 */

import type {
  AssistantMessage,
  Message,
  ModelClient,
  ModelRequest,
  ModelResponse,
  ToolResultMessage,
  ToolSchema,
} from '../core/llm.js';

export class MockModel implements ModelClient {
  private callCounter = 0;

  async chat(request: ModelRequest): Promise<ModelResponse> {
    const user = lastUserMessage(request.messages);
    if (user === undefined) {
      return { message: text('我没有收到用户消息。') };
    }

    const results = toolResultsAfter(request.messages, user.index);
    if (results.length === 0) {
      return { message: this.firstResponse(user.text, request.tools) };
    }

    return { message: finalReply(results[results.length - 1]) };
  }

  /** 本轮的第一次响应：按 schema 选一个工具并调用。 */
  private firstResponse(
    userText: string,
    tools: readonly ToolSchema[],
  ): AssistantMessage {
    const tool = selectTool(tools, userText);
    if (tool === undefined) {
      return text('当前 preset 没有可用工具，我直接回答。');
    }

    return {
      role: 'assistant',
      content: [
        { type: 'text', text: `我先调用 ${tool.name} 工具。` },
        {
          type: 'tool-call',
          callId: this.nextCallId(),
          name: tool.name,
          arguments: JSON.stringify(argumentsFor(tool, userText)),
        },
      ],
    };
  }

  private nextCallId(): string {
    this.callCounter += 1;
    return `mock-call-${this.callCounter}`;
  }
}

function hasProperty(tool: ToolSchema, name: string): boolean {
  return Object.prototype.hasOwnProperty.call(tool.parameters.properties, name);
}

function selectTool(
  tools: readonly ToolSchema[],
  userText: string,
): ToolSchema | undefined {
  if (tools.length === 0) return undefined;

  const url = extractUrl(userText);
  if (url !== undefined) {
    const takesUrl = tools.find(tool => hasProperty(tool, 'url'));
    if (takesUrl !== undefined) return takesUrl;
  }

  const takesQuery = tools.find(tool => hasProperty(tool, 'query'));
  if (takesQuery !== undefined) return takesQuery;

  const takesText = tools.find(tool => hasProperty(tool, 'text'));
  if (takesText !== undefined) return takesText;

  return tools[0];
}

function argumentsFor(tool: ToolSchema, userText: string): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  const url = extractUrl(userText);

  if (hasProperty(tool, 'url')) args.url = url ?? userText;
  if (hasProperty(tool, 'query')) args.query = userText;
  if (hasProperty(tool, 'text')) args.text = userText;

  if (Object.keys(args).length === 0) {
    const firstString = Object.keys(tool.parameters.properties)
      .find(key => tool.parameters.properties[key]?.type === 'string');
    if (firstString !== undefined) args[firstString] = userText;
  }

  return args;
}

function text(content: string): AssistantMessage {
  return { role: 'assistant', content: [{ type: 'text', text: content }] };
}

function lastUserMessage(messages: readonly Message[]): { index: number; text: string } | undefined {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message.role === 'user') return { index: i, text: message.content };
  }
  return undefined;
}

function toolResultsAfter(messages: readonly Message[], userIndex: number): ToolResultMessage[] {
  return messages
    .slice(userIndex + 1)
    .filter((message): message is ToolResultMessage => message.role === 'tool');
}

function finalReply(result: ToolResultMessage): AssistantMessage {
  const status = result.isError ? '失败' : '成功';
  return text(
    `工具 ${result.name} 执行${status}。原始结果摘要：${summarize(result.content)}`,
  );
}

function extractUrl(input: string): string | undefined {
  const match = /https?:\/\/[^\s"'<>，。；）]+/u.exec(input);
  return match?.[0];
}

/** 压成单行并限制长度，避免落网页面时刷屏。 */
function summarize(content: string, limit = 160): string {
  const singleLine = content.replace(/\s+/g, ' ').trim();
  return singleLine.length > limit ? `${singleLine.slice(0, limit)}…` : singleLine;
}
