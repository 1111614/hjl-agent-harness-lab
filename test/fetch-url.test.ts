/**
 * fetch_url 外链提取测试。
 *
 * 覆盖相对路径转绝对地址、重复 URL 去重、跳过非 http(s) 链接。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

import { ToolRegistry } from '../dist/core/tools.js';
import { createFetchUrlTool, extractLinks } from '../dist/tools/fetch-url.js';

test('extractLinks：相对路径转绝对地址、去重并跳过非 http 链接', () => {
  const html = `<html><body>
    <a href="/video/BV1xx411c7mD">视频一</a>
    <a href="https://www.bilibili.com/video/BV1xx411c7mD">视频一重复</a>
    <a href="//www.bilibili.com/video/BV2yy411c7mD"><span>视频二</span></a>
    <a href="#comments">评论</a>
    <a href="javascript:void(0)">脚本</a>
    <a href="mailto:test@example.com">邮件</a>
    <a href="ftp://example.com/file">FTP</a>
  </body></html>`;

  const links = extractLinks(html, 'https://www.bilibili.com/list/1');

  assert.deepEqual(links, [
    { text: '视频一', url: 'https://www.bilibili.com/video/BV1xx411c7mD' },
    { text: '视频二', url: 'https://www.bilibili.com/video/BV2yy411c7mD' },
  ]);
});

test('extractLinks：优先正文容器，空文本显示“链接”，规范化 URL 去重', () => {
  const html = `<html><body>
    <nav><a href="/">首页</a><a href="/download/app">下载客户端</a></nav>
    <article>
      <a href="/news/1">相关阅读</a>
      <a href="/news/1#comments">相关阅读重复</a>
      <a href="/story/2"><span></span></a>
      <a href="https://example.com/">站点</a>
      <a href="http://www.example.com">镜像</a>
      <a href="https://weibo.com/u/123">作者主页</a>
      <a href="https://weibo.com/u/123/#top">作者主页重复</a>
      <a href="/feedback">举报</a>
      <a href="/apps/android">安卓 App</a>
      <a href="/beian">备案信息</a>
      <a href="https://weibo.com/u/456">微博</a>
      <a href="https://www.douyin.com/user/abc">抖音号</a>
      <a href="/download/file.apk">下载</a>
      <a href="/news/3">更多</a>
    </article>
    <footer><a href="/about">关于我们</a></footer>
  </body></html>`;

  assert.deepEqual(extractLinks(html, 'https://example.com/list'), [
    { text: '相关阅读', url: 'https://example.com/news/1' },
    { text: '链接', url: 'https://example.com/story/2' },
    { text: '站点', url: 'https://example.com/' },
    { text: '作者主页', url: 'https://weibo.com/u/123' },
  ]);
});

test('extractLinks：无正文容器时整页提取，并过滤页脚导航与风控链接', () => {
  const html = `<html><body>
    <nav><a href="/">首页</a><a href="/download">下载</a></nav>
    <div><a href="/news/1">正文链接</a><a href="/feedback">反馈</a></div>
    <footer><a href="/beian">备案</a><a href="/about">关于我们</a></footer>
  </body></html>`;

  assert.deepEqual(extractLinks(html, 'https://example.com/'), [
    { text: '正文链接', url: 'https://example.com/news/1' },
  ]);
});

test('extractLinks：URL 路径命中风控词时过滤', () => {
  const html = `<article>
    <a href="/feedback/list">客服</a>
    <a href="/apps/web">入口</a>
    <a href="/beian/123">信息</a>
    <a href="/certificate/abc">资质</a>
    <a href="/expressNews/1">资讯</a>
    <a href="/download/app">资源</a>
  </article>`;

  assert.deepEqual(extractLinks(html, 'https://example.com'), []);
});

test('extractLinks：正文没有外链时返回空列表，不抛异常', () => {
  const html = `<article><p>纯文本，没有链接。</p></article>
    <footer><a href="/download">下载</a></footer>`;

  assert.deepEqual(extractLinks(html, 'https://example.com'), []);
});

test('fetch_url：非 200 与超时都返回 isError 工具结果', async () => {
  const server = createServer((req, res) => {
    if (req.url === '/slow') {
      setTimeout(() => {
        res.statusCode = 200;
        res.end('ok');
      }, 200);
      return;
    }
    res.statusCode = 500;
    res.end('err');
  });

  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    assert.ok(address !== null && typeof address !== 'string');

    const tools = new ToolRegistry();
    tools.register(createFetchUrlTool({ timeoutMs: 50 }));
    const call = (path: string) => tools.executeCall({
      type: 'tool-call',
      callId: path,
      name: 'fetch_url',
      arguments: JSON.stringify({ url: `http://127.0.0.1:${String(address.port)}${path}` }),
    });

    const non200 = await call('/err');
    assert.equal(non200.isError, true);
    assert.match(non200.content, /HTTP 500/);

    const timeout = await call('/slow');
    assert.equal(timeout.isError, true);
    assert.match(timeout.content, /timeout|aborted/i);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
