/**
 * TUI Markdown 渲染测试。
 *
 * 断言 ANSI 码与去标记后的文本；不依赖终端。
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { renderMarkdown } from '../dist/tui-render.js';

const CYAN = '\x1b[36m';
const BOLD = '\x1b[1m';
const RESET = '\x1b[0m';

test('标题去掉井号、按层级缩进并使用青色加粗', () => {
  assert.equal(
    renderMarkdown('## 结果'),
    `    ${CYAN}${BOLD}结果${RESET}`,
  );
  assert.equal(
    renderMarkdown('# 标题'),
    `  ${CYAN}${BOLD}标题${RESET}`,
  );
  assert.doesNotMatch(renderMarkdown('### 深层'), /#/);
});

test('行内 **bold** 去掉星号并加粗', () => {
  assert.equal(
    renderMarkdown('这是 **重点** 内容'),
    `这是 ${BOLD}重点${RESET} 内容`,
  );
  assert.doesNotMatch(renderMarkdown('**a** 与 **b**'), /\*\*/);
});

test('行内反引号转成青色代码样式', () => {
  assert.equal(
    renderMarkdown('运行 `npm test` 即可'),
    `运行 ${CYAN}npm test${RESET} 即可`,
  );
  assert.doesNotMatch(renderMarkdown('`x`'), /`/);
});

test('表格行转成 "· a — b"，分隔行被丢弃', () => {
  assert.equal(
    renderMarkdown('| 名称 | 值 |'),
    '· 名称 — 值',
  );
  assert.equal(
    renderMarkdown('| --- | :---: |'),
    '',
  );

  const mixed = renderMarkdown(['| a | b |', '| --- | --- |', '| 1 | 2 |'].join('\n'));
  assert.equal(mixed, '· a — b\n· 1 — 2');
});

test('空行与 "- " 列表原样保留（含行内格式）', () => {
  const input = ['第一行', '', '- 项目 **一**', '- 项目二'].join('\n');
  assert.equal(
    renderMarkdown(input),
    `第一行\n\n- 项目 ${BOLD}一${RESET}\n- 项目二`,
  );
});

test('color=false 时只去标记，不输出 ANSI', () => {
  const input = '## 标题\n**粗** 和 `code`\n| a | b |';
  assert.equal(
    renderMarkdown(input, { color: false }),
    '    标题\n粗 和 code\n· a — b',
  );
});
