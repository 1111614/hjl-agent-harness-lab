/**
 * 网页搜索工具：Tavily 主源 + Bing 中文站兜底。
 *
 * 零第三方依赖，只用原生 fetch。插件配置（plugins.json 的 config）：
 *   tavilyApiKey     直接提供 Key（不推荐写入版本库）
 *   tavilyApiKeyEnv  读取 Key 的环境变量名（默认 TAVILY_API_KEY）
 *   timeoutMs        请求超时（默认 15000）
 *   maxResults       默认返回条数（默认 5，上限 10；Bing 上限 5）
 *   summaryLimit     单条摘要截断（默认 300）
 *   totalLimit       整体结果截断（默认 4000）
 *
 * 失败一律返回 `Error: ...` 字符串而不抛异常，保证轮次不中断。
 */

import type { Plugin, PluginConfig, PluginContext } from '../core/plugin.js';
import { defineTool, type ToolDefinition } from '../core/tools.js';

const TAVILY_ENDPOINT = 'https://api.tavily.com/search';
const BING_ENDPOINT = 'https://cn.bing.com/search';
const TIMEOUT_MS = 15_000;
const DEFAULT_MAX_RESULTS = 5;
const BING_MAX_RESULTS = 5;
const TAVILY_MAX_RESULTS = 10;
const SUMMARY_LIMIT = 300;
const TOTAL_LIMIT = 4000;
const DEFAULT_API_KEY_ENV = 'TAVILY_API_KEY';

const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

export interface WebSearchConfig {
  readonly tavilyApiKey?: string;
  readonly tavilyApiKeyEnv?: string;
  readonly timeoutMs?: number;
  readonly maxResults?: number;
  readonly summaryLimit?: number;
  readonly totalLimit?: number;
}

type WebSearchArgs = {
  readonly query: string;
  readonly max_results?: number;
};

interface Settings {
  readonly timeoutMs: number;
  readonly defaultMaxResults: number;
  readonly summaryLimit: number;
  readonly totalLimit: number;
  readonly apiKey?: string;
  readonly apiKeyEnv: string;
}

interface SearchResult {
  readonly title: string;
  readonly url: string;
  readonly summary: string;
}

interface SearchOutcome {
  readonly source: string;
  readonly results: readonly SearchResult[];
  readonly answer?: string;
}

export function createWebSearchTool(
  config: WebSearchConfig = {},
): ToolDefinition<WebSearchArgs> {
  const settings = resolveSettings(config);

  return defineTool({
    name: 'web-search',
    description: `Search the web. Uses Tavily when ${settings.apiKeyEnv} is set, otherwise Bing (cn.bing.com).`,
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '搜索关键词' },
        max_results: {
          type: 'integer',
          description: `最多返回条数，默认 ${String(settings.defaultMaxResults)}（Bing 上限 5）`,
        },
      },
      required: ['query'],
    },
    async execute(args: WebSearchArgs): Promise<string> {
      const query = args.query.trim();
      if (query.length === 0) return failure('query must not be empty');

      const requested = args.max_results ?? settings.defaultMaxResults;
      const maxResults = Math.min(Math.max(requested, 1), TAVILY_MAX_RESULTS);
      const apiKey = settings.apiKey ?? process.env[settings.apiKeyEnv]?.trim();

      try {
        if (apiKey !== undefined && apiKey.length > 0) {
          try {
            const outcome = await searchTavily(query, maxResults, apiKey, settings.timeoutMs);
            return formatOutcome(outcome, settings.summaryLimit, settings.totalLimit);
          } catch (tavilyError) {
            // Tavily 失败时仍尝试兜底源，但把原因写进来源行。
            const outcome = await searchBing(query, maxResults, settings.timeoutMs);
            return formatOutcome({
              ...outcome,
              source: `${outcome.source}（Tavily 回退：${messageOf(tavilyError)}）`,
            }, settings.summaryLimit, settings.totalLimit);
          }
        }

        const outcome = await searchBing(query, maxResults, settings.timeoutMs);
        return formatOutcome(outcome, settings.summaryLimit, settings.totalLimit);
      } catch (error) {
        return failure(messageOf(error));
      }
    },
  });
}

/** 默认实例：保留给测试/直接调用；插件注册使用配置化实例。 */
export const webSearchTool = createWebSearchTool();

export default {
  name: 'web-search',
  register({ tools, config }: PluginContext): void {
    tools.register(createWebSearchTool(readConfig(config)));
  },
} satisfies Plugin;

function resolveSettings(config: WebSearchConfig): Settings {
  const apiKey = typeof config.tavilyApiKey === 'string' && config.tavilyApiKey.trim().length > 0
    ? config.tavilyApiKey.trim()
    : undefined;
  const apiKeyEnv = typeof config.tavilyApiKeyEnv === 'string'
    && config.tavilyApiKeyEnv.trim().length > 0
    ? config.tavilyApiKeyEnv.trim()
    : DEFAULT_API_KEY_ENV;

  return {
    timeoutMs: positive(config.timeoutMs, TIMEOUT_MS),
    defaultMaxResults: Math.min(
      Math.max(positive(config.maxResults, DEFAULT_MAX_RESULTS), 1),
      TAVILY_MAX_RESULTS,
    ),
    summaryLimit: positive(config.summaryLimit, SUMMARY_LIMIT),
    totalLimit: positive(config.totalLimit, TOTAL_LIMIT),
    apiKeyEnv,
    ...(apiKey === undefined ? {} : { apiKey }),
  };
}

function readConfig(config: PluginConfig): WebSearchConfig {
  return {
    tavilyApiKey: stringOrUndefined(config.tavilyApiKey),
    tavilyApiKeyEnv: stringOrUndefined(config.tavilyApiKeyEnv),
    timeoutMs: optionalPositive(config.timeoutMs),
    maxResults: optionalPositive(config.maxResults),
    summaryLimit: optionalPositive(config.summaryLimit),
    totalLimit: optionalPositive(config.totalLimit),
  };
}

function stringOrUndefined(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function optionalPositive(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.trunc(value)
    : undefined;
}

function positive(value: unknown, fallback: number): number {
  return optionalPositive(value) ?? fallback;
}

async function searchTavily(
  query: string,
  maxResults: number,
  apiKey: string,
  timeoutMs: number,
): Promise<SearchOutcome> {
  const response = await fetch(TAVILY_ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      api_key: apiKey,
      query,
      max_results: maxResults,
      include_answer: true,
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!response.ok) {
    const detail = (await response.text()).slice(0, 200);
    throw new Error(`Tavily HTTP ${response.status}${detail.length > 0 ? `: ${detail}` : ''}`);
  }

  const payload = (await response.json()) as {
    answer?: unknown;
    results?: unknown;
  };

  const rawResults = Array.isArray(payload.results) ? payload.results : [];
  const results: SearchResult[] = [];
  for (const item of rawResults) {
    if (typeof item !== 'object' || item === null) continue;
    const record = item as Record<string, unknown>;
    const title = typeof record.title === 'string' ? record.title : '';
    const url = typeof record.url === 'string' ? record.url : '';
    const content = typeof record.content === 'string' ? record.content : '';
    if (url.length === 0) continue;
    results.push({
      title: title.trim().length > 0 ? title : url,
      url,
      summary: content,
    });
  }

  if (results.length === 0) throw new Error('Tavily returned no parsable results');

  const answer = typeof payload.answer === 'string' && payload.answer.trim().length > 0
    ? payload.answer
    : undefined;

  return {
    source: 'Tavily',
    results,
    ...(answer === undefined ? {} : { answer }),
  };
}

async function searchBing(
  query: string,
  maxResults: number,
  timeoutMs: number,
): Promise<SearchOutcome> {
  const count = Math.min(maxResults, BING_MAX_RESULTS);
  const url = `${BING_ENDPOINT}?q=${encodeURIComponent(query)}&count=${String(count)}`;

  const response = await fetch(url, {
    headers: {
      'user-agent': USER_AGENT,
      accept: 'text/html,application/xhtml+xml',
      'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
    },
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!response.ok) throw new Error(`Bing HTTP ${response.status}`);

  const html = await response.text();
  const results = parseBingHtml(html).slice(0, BING_MAX_RESULTS);
  if (results.length === 0) throw new Error('Bing returned no parsable results');

  return { source: 'Bing', results };
}

/**
 * 从 Bing 结果页提取 `b_algo` 块。
 *
 * 每个块内：标题取 `h2 > a` 的文本，链接取该 a 的 href，摘要取
 * `b_caption` 下的段落。Bing 改版时这里最容易失效，因此解析为空会显式报错。
 */
function parseBingHtml(html: string): SearchResult[] {
  const blocks = html.split(/<li[^>]*class="[^"]*\bb_algo\b[^"]*"[^>]*>/i).slice(1);
  const results: SearchResult[] = [];

  for (const block of blocks) {
    const titleAnchor = /<h2\b[^>]*>[\s\S]*?<a\b([^>]*)>([\s\S]*?)<\/a>/i.exec(block);
    if (titleAnchor === null) continue;

    const href = /\bhref="([^"]*)"/i.exec(titleAnchor[1] ?? '')?.[1];
    const title = cleanTitle(textOf(titleAnchor[2] ?? ''));
    if (href === undefined || href.length === 0 || title.length === 0) continue;

    const caption =
      /<p[^>]*class="[^"]*\bb_lineclamp[^"]*"[^>]*>([\s\S]*?)<\/p>/i.exec(block)
      ?? /<div[^>]*class="[^"]*\bb_caption\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(block);

    results.push({
      title,
      url: resolveBingUrl(href),
      summary: caption === null ? '' : cleanSummary(textOf(caption[1] ?? '')),
    });
  }

  return results;
}

/**
 * 还原 Bing 链接：相对路径按 cn.bing.com 解析，`/ck/a?...&u=a1<base64>` 跳转
 * 则解码出目标地址。
 */
function resolveBingUrl(href: string): string {
  const value = decodeEntities(href).trim();
  const absolute = value.startsWith('//') ? `https:${value}` : value;

  let url: URL;
  try {
    url = new URL(absolute, 'https://cn.bing.com');
  } catch {
    return absolute;
  }

  if (url.pathname.includes('/ck/a')) {
    const target = url.searchParams.get('u');
    if (target !== null && target.startsWith('a1')) {
      const decoded = decodeBingTarget(target.slice(2));
      if (decoded !== undefined) return decoded;
    }
  }

  return url.toString();
}

function decodeBingTarget(encoded: string): string | undefined {
  try {
    const normalized = encoded.replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
    const decoded = Buffer.from(padded, 'base64').toString('utf8');
    return /^https?:\/\//i.test(decoded) ? decoded : undefined;
  } catch {
    return undefined;
  }
}

function textOf(fragment: string): string {
  return decodeEntities(fragment.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

/** Bing 标题常以 "..." 结尾，去掉尾缀省略号。 */
function cleanTitle(text: string): string {
  return stripTrailingEllipsis(text);
}

/** Bing 摘要常以 "… 阅读更多" 结尾，去掉链接文案与尾缀省略号。 */
function cleanSummary(text: string): string {
  return stripTrailingEllipsis(text.replace(/阅读更多\s*$/u, ''));
}

/** 反复剥离末端的省略号（`...` 或 `…`）及其前面的空白/分隔符。 */
function stripTrailingEllipsis(text: string): string {
  const pattern = /[\s·,，、:：\-]*(?:\.{3,}|…+)$/u;
  let value = text.trim();
  while (pattern.test(value)) {
    value = value.replace(pattern, '').trim();
  }
  return value;
}

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ensp: ' ',
  emsp: ' ',
  thinsp: ' ',
  middot: '·',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
};

function decodeEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_match, decimal: string) =>
      String.fromCodePoint(Number.parseInt(decimal, 10)))
    .replace(/&([a-z][a-z0-9]+);/gi, (match, name: string) =>
      NAMED_ENTITIES[name.toLowerCase()] ?? match);
}

function formatOutcome(
  outcome: SearchOutcome,
  summaryLimit: number,
  totalLimit: number,
): string {
  const lines: string[] = [`来源: ${outcome.source}`, `结果数: ${outcome.results.length}`];

  if (outcome.answer !== undefined) {
    lines.push('', `答案: ${truncate(oneLine(outcome.answer), summaryLimit)}`);
  }

  outcome.results.forEach((result, index) => {
    lines.push('', `${index + 1}. ${result.title}`);
    lines.push(`   链接: ${result.url}`);
    const summary = truncate(oneLine(result.summary), summaryLimit);
    if (summary.length > 0) lines.push(`   摘要: ${summary}`);
  });

  return truncate(lines.join('\n'), totalLimit);
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function truncate(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

function failure(reason: string): string {
  return `Error: web-search failed: ${reason}`;
}

function messageOf(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  // fetch 的 "fetch failed" 太笼统，带上 cause（DNS / 连接被拒 / 超时）便于定位。
  // target 是 ES2020，lib 没有 Error.cause 类型，这里结构化读取。
  const cause = (error as Error & { readonly cause?: unknown }).cause;
  if (cause instanceof Error && cause.message !== error.message) {
    return `${error.message} (${cause.message})`;
  }
  return error.message;
}
