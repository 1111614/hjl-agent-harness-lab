/**
 * 网页抓取工具：为后续爬虫 agent 预留的最小版本。
 *
 * 返回「标题 + 正文纯文本片段」与页面外链，而不是整页 HTML。
 * 当前实现刻意保持简单：无缓存、无重试、不解析 DOM。
 *
 * 插件配置（由 plugins.json 的 config 提供）：
 *   maxChars   正文片段默认长度（默认 400）
 *   maxLinks   页面外链上限（默认 20）
 *   timeoutMs  请求超时（默认 10000）
 */

import type { Plugin, PluginConfig, PluginContext } from '../core/plugin.js';
import { defineTool, type ToolDefinition } from '../core/tools.js';

const DEFAULT_MAX_CHARS = 400;
const DEFAULT_MAX_LINKS = 20;
const DEFAULT_TIMEOUT_MS = 10_000;

export interface FetchUrlConfig {
  readonly maxChars?: number;
  readonly maxLinks?: number;
  readonly timeoutMs?: number;
}

export interface ExtractedLink {
  readonly text: string;
  readonly url: string;
}

const BLOCKED_TEXT = [
  '举报',
  '反馈',
  '下载',
  '客户端',
  'app',
  '安卓',
  'iphone',
  'ipad',
  '微博',
  '抖音号',
  '备案',
  '网备',
  '证书',
  '首页',
  '官网',
  '更多',
  '关注',
];

const BLOCKED_PATH_PARTS = [
  'feedback',
  'download',
  'apps',
  'beian',
  'certificate',
  'expressnews',
];

export function extractLinks(
  html: string,
  baseUrl: string,
  maxLinks = DEFAULT_MAX_LINKS,
): ExtractedLink[] {
  const scoped = contentScope(stripChrome(html));
  const links: ExtractedLink[] = [];
  const seen = new Set<string>();
  const anchor =
    /<a\b[^>]*?\shref\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a>/gi;

  for (const match of scoped.matchAll(anchor)) {
    if (links.length >= maxLinks) break;

    const href = decodeEntities((match[1] ?? match[2] ?? '').trim());
    if (href === '' || /^(#|javascript:|mailto:|tel:)/i.test(href)) continue;

    let url: URL;
    try {
      url = new URL(href, baseUrl);
    } catch {
      continue;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') continue;

    const text = decodeEntities(match[3].replace(/<[^>]+>/g, ' '))
      .replace(/\s+/g, ' ')
      .trim();

    if (isBlockedText(text)) continue;
    if (isBlockedPath(url.pathname)) continue;

    url.hash = '';
    const key = normalizedUrlKey(url);
    if (seen.has(key)) continue;

    seen.add(key);
    links.push({ text: text.length > 0 ? text : '链接', url: url.href });
  }

  return links;
}

/** 去掉全站页脚/导航，避免整页兜底时把站点 chrome 当正文。 */
function stripChrome(html: string): string {
  return html
    .replace(/<footer\b[^>]*>[\s\S]*?<\/footer>/gi, ' ')
    .replace(/<nav\b[^>]*>[\s\S]*?<\/nav>/gi, ' ');
}

/**
 * 优先取 article，其次 main，再其次 class/id 像正文的 section；
 * 都没有时才回退整页。
 */
function contentScope(html: string): string {
  const articles: string[] = [];
  for (const match of html.matchAll(/<article\b[^>]*>([\s\S]*?)<\/article>/gi)) {
    articles.push(match[1] ?? '');
  }
  if (articles.length > 0) return articles.join('\n');

  const mains: string[] = [];
  for (const match of html.matchAll(/<main\b[^>]*>([\s\S]*?)<\/main>/gi)) {
    mains.push(match[1] ?? '');
  }
  if (mains.length > 0) return mains.join('\n');

  const contentSection =
    /(?:class|id)\s*=\s*["'][^"']*(?:article|content|post|entry|body|main|story|detail|text)[^"']*["']/i;
  const sections: string[] = [];
  for (const match of html.matchAll(/<section\b([^>]*)>([\s\S]*?)<\/section>/gi)) {
    if (contentSection.test(match[1] ?? '')) sections.push(match[2] ?? '');
  }
  if (sections.length > 0) return sections.join('\n');

  return html;
}

function isBlockedText(text: string): boolean {
  const lower = text.toLowerCase();
  return BLOCKED_TEXT.some(keyword => lower.includes(keyword));
}

function isBlockedPath(pathname: string): boolean {
  const lower = pathname.toLowerCase();
  return BLOCKED_PATH_PARTS.some(part => lower.includes(part));
}

/** 去 scheme、www、fragment 和尾斜杠，保留 host/path/query。 */
function normalizedUrlKey(url: URL): string {
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  const port = url.port.length > 0 ? `:${url.port}` : '';
  let pathname = url.pathname;
  while (pathname.length > 1 && pathname.endsWith('/')) {
    pathname = pathname.slice(0, -1);
  }
  return `${host}${port}${pathname}${url.search}`;
}

export function createFetchUrlTool(config: FetchUrlConfig = {}): ToolDefinition<{
  url: string;
  maxChars?: number;
}> {
  const maxChars = positive(config.maxChars, DEFAULT_MAX_CHARS);
  const maxLinks = positive(config.maxLinks, DEFAULT_MAX_LINKS);
  const timeoutMs = positive(config.timeoutMs, DEFAULT_TIMEOUT_MS);

  return defineTool({
    name: 'fetch_url',
    description: '抓取一个网页，返回页面标题、正文纯文本片段与页面外链。',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: '完整 URL，需以 http:// 或 https:// 开头' },
        maxChars: { type: 'integer', description: `正文片段最大字符数，默认 ${String(maxChars)}` },
      },
      required: ['url'],
    },
    async execute(args: { url: string; maxChars?: number }): Promise<string> {
      const response = await fetch(args.url, {
        redirect: 'follow',
        signal: AbortSignal.timeout(timeoutMs),
        headers: { 'user-agent': 'dsh-lite-demo/0.1' },
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status} ${response.statusText}`);
      }

      const html = await response.text();
      const title = extractTitle(html) ?? '(无标题)';
      const links = extractLinks(html, args.url, maxLinks);
      const limit = args.maxChars ?? maxChars;
      const text = htmlToText(html);
      const snippet = text.length > limit ? `${text.slice(0, limit)}…` : text;
      const linkSection = links.length > 0
        ? `\n页面外链：\n${links.map(link => `- ${link.text}: ${link.url}`).join('\n')}`
        : '';

      return `标题: ${title}\n正文片段: ${snippet}${linkSection}`;
    },
  });
}

/** 默认实例：保留给测试/直接调用；插件注册使用配置化实例。 */
export const fetchUrlTool = createFetchUrlTool();

export default {
  name: 'fetch-url',
  register({ tools, config }: PluginContext): void {
    tools.register(createFetchUrlTool(readConfig(config)));
  },
} satisfies Plugin;

function readConfig(config: PluginConfig): FetchUrlConfig {
  return {
    maxChars: optionalPositive(config.maxChars),
    maxLinks: optionalPositive(config.maxLinks),
    timeoutMs: optionalPositive(config.timeoutMs),
  };
}

function optionalPositive(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.trunc(value)
    : undefined;
}

function positive(value: unknown, fallback: number): number {
  return optionalPositive(value) ?? fallback;
}

function extractTitle(html: string): string | undefined {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const raw = match?.[1];
  if (raw === undefined) return undefined;
  const title = decodeEntities(raw).replace(/\s+/g, ' ').trim();
  return title.length > 0 ? title : undefined;
}

/** 去掉脚本/样式/注释与标签，压缩空白，得到可读正文。 */
function htmlToText(html: string): string {
  return decodeEntities(
    html
      .replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/\s+/g, ' ')
    .trim();
}

function decodeEntities(input: string): string {
  return input
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}
