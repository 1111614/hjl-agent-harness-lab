/**
 * web-search 工具单元测试。
 *
 * 生产代码只走真实 fetch；本文件通过替换 `globalThis.fetch` 注入固定响应，
 * 验证请求构造、Bing 结果解析、Tavily 映射与错误路径。
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { webSearchTool } from '../dist/tools/web-search.js';

type FetchCapture = { url: string; init?: RequestInit };

function withFetch(
  handler: (url: string, init?: RequestInit) => Response,
  run: (captured: FetchCapture[]) => Promise<void>,
): Promise<void> {
  const originalFetch = globalThis.fetch;
  const captured: FetchCapture[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.toString()
        : input.url;
    captured.push({ url, init });
    return handler(url, init);
  }) as typeof fetch;

  return run(captured).finally(() => {
    globalThis.fetch = originalFetch;
  });
}

function withoutTavilyKey(): void {
  delete process.env.TAVILY_API_KEY;
}

test('Tavily HTTP 错误后回退 Bing', async () => {
  const originalKey = process.env.TAVILY_API_KEY;
  process.env.TAVILY_API_KEY = 'test-key';

  const bingHtml = `<li class="b_algo">
    <h2><a href="https://example.com/result">回退结果</a></h2>
    <div class="b_caption"><p class="b_lineclamp2">来自 Bing 的摘要。</p></div>
  </li>`;

  try {
    await withFetch(
      url => url.includes('api.tavily.com')
        ? new Response('upstream down', { status: 502 })
        : new Response(bingHtml, { status: 200, headers: { 'content-type': 'text/html' } }),
      async captured => {
        const output = await webSearchTool.execute({ query: 'fallback test' });

        assert.match(output, /^来源: Bing（Tavily 回退：Tavily HTTP 502/);
        assert.match(output, /结果数: 1/);
        assert.match(output, /1\. 回退结果/);
        assert.equal(captured.length, 2);
        assert.match(captured[0]?.url ?? '', /api\.tavily\.com/);
        assert.match(captured[1]?.url ?? '', /cn\.bing\.com/);
      },
    );
  } finally {
    if (originalKey === undefined) delete process.env.TAVILY_API_KEY;
    else process.env.TAVILY_API_KEY = originalKey;
  }
});

test('Bing 兜底：解析 b_algo 的标题、跳转链接与摘要', async () => {
  const target = 'https://github.com/deepseek-ai/deepseek-harness';
  const encoded = Buffer.from(target).toString('base64url');
  const html = `<html><body>
    <li class="b_algo" data-id iid=SERP.1>
      <h2><a target="_blank" href="https://www.deepseek.com/"><strong>DeepSeek Harness</strong> 官方站点 ...</a></h2>
      <div class="b_caption"><p class="b_lineclamp2">官方站点&ensp;·&ensp;DeepSeek Harness 是一个 Agent 产品。 … 阅读更多</p></div>
    </li>
    <li class="b_algo" data-id iid=SERP.2>
      <h2><a href="/ck/a?!&amp;&amp;u=a1${encoded}&amp;ntb=1">GitHub 仓库…</a></h2>
      <div class="b_caption"><p class="b_lineclamp2">开源仓库与文档。</p></div>
    </li>
  </body></html>`;

  withoutTavilyKey();
  await withFetch(
    () => new Response(html, { status: 200, headers: { 'content-type': 'text/html' } }),
    async captured => {
      const output = await webSearchTool.execute({ query: 'DeepSeek Harness 是什么' });

      assert.match(output, /^来源: Bing$/m);
      assert.match(output, /结果数: 2/);
      assert.match(output, /1\. DeepSeek Harness 官方站点\n/);
      assert.match(output, /链接: https:\/\/www\.deepseek\.com\//);
      assert.match(output, /摘要: 官方站点 · DeepSeek Harness 是一个 Agent 产品。\n/);
      assert.match(output, /2\. GitHub 仓库\n/);
      assert.match(output, new RegExp(`链接: ${target.replace(/\./g, '\\.')}`));
      assert.match(output, /摘要: 开源仓库与文档。/);
      assert.doesNotMatch(output, /阅读更多/);
      assert.doesNotMatch(output, /\.\.\.|…/);

      assert.equal(captured.length, 1);
      assert.match(captured[0].url, /^https:\/\/cn\.bing\.com\/search\?q=/);
      assert.match(captured[0].url, /count=5/);
      const headers = captured[0].init?.headers as Record<string, string>;
      assert.match(headers['user-agent'], /Mozilla/);
    },
  );
});

test('有 TAVILY_API_KEY 时优先走 Tavily，并映射答案与结果', async () => {
  const originalKey = process.env.TAVILY_API_KEY;
  process.env.TAVILY_API_KEY = 'test-key';

  try {
    await withFetch(
      () => new Response(JSON.stringify({
        answer: 'DeepSeek Harness 是 DeepSeek 开源的 Agent 框架。',
        results: [
          { title: 'DeepSeek Harness', url: 'https://github.com/deepseek-ai/deepseek-harness', content: 'Agent framework.' },
        ],
      }), { status: 200, headers: { 'content-type': 'application/json' } }),
      async captured => {
        const output = await webSearchTool.execute({
          query: 'DeepSeek Harness 是什么',
          max_results: 2,
        });

        assert.match(output, /^来源: Tavily$/m);
        assert.match(output, /答案: DeepSeek Harness 是 DeepSeek 开源的 Agent 框架。/);
        assert.match(output, /1\. DeepSeek Harness/);

        assert.equal(captured[0].url, 'https://api.tavily.com/search');
        const body = JSON.parse(String(captured[0].init?.body)) as Record<string, unknown>;
        assert.deepEqual(
          Object.keys(body).sort(),
          ['api_key', 'include_answer', 'max_results', 'query'],
        );
        assert.equal(body['api_key'], 'test-key');
        assert.equal(body['query'], 'DeepSeek Harness 是什么');
        assert.equal(body['max_results'], 2);
        assert.equal(body['include_answer'], true);
      },
    );
  } finally {
    if (originalKey === undefined) delete process.env.TAVILY_API_KEY;
    else process.env.TAVILY_API_KEY = originalKey;
  }
});

test('Bing 非 200 或解析为空时返回结构化错误字符串而不抛异常', async () => {
  withoutTavilyKey();

  await withFetch(
    () => new Response('busy', { status: 503 }),
    async () => {
      const output = await webSearchTool.execute({ query: 'anything' });
      assert.match(output, /^Error: web-search failed: Bing HTTP 503$/);
    },
  );

  await withFetch(
    () => new Response('<html><body>no results</body></html>', { status: 200 }),
    async () => {
      const output = await webSearchTool.execute({ query: 'anything' });
      assert.match(output, /^Error: web-search failed: Bing returned no parsable results$/);
    },
  );
});
