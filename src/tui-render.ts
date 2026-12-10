/**
 * 极简 Markdown → ANSI 渲染。
 *
 * 只做行级与行内替换，不解析嵌套结构、不引入第三方依赖：
 *   - `#` / `##` / `###` 标题 → 去掉井号，青色加粗，按层级缩进两空格
 *   - `**bold**` → ANSI 加粗
 *   - `` `code` `` → ANSI 青色
 *   - 表格行 → `· 单元格 — 单元格`；分隔行丢弃
 *
 * 渲染只作用于内容；调用方（TUI）负责外层前缀颜色。
 * `color: false` 时只去标记、不输出 ANSI，便于 NO_COLOR 场景。
 */

const ESC = '\x1b[';
const RESET = `${ESC}0m`;

export interface RenderMarkdownOptions {
  /** 是否输出 ANSI 转义码，默认 true。 */
  readonly color?: boolean;
}

export function renderMarkdown(
  text: string,
  options: RenderMarkdownOptions = {},
): string {
  const color = options.color ?? true;

  const cyanBold = (value: string): string =>
    color ? `${ESC}36m${ESC}1m${value}${RESET}` : value;
  const cyan = (value: string): string =>
    color ? `${ESC}36m${value}${RESET}` : value;
  const bold = (value: string): string =>
    color ? `${ESC}1m${value}${RESET}` : value;

  const inline = (value: string): string =>
    value
      .replace(/\*\*(.+?)\*\*/g, (_match, content: string) => bold(content))
      .replace(/`([^`]+)`/g, (_match, content: string) => cyan(content));

  const lines = text.split('\n');
  const rendered: string[] = [];

  for (const line of lines) {
    // 标题：1~3 级，每级缩进两个空格。
    const heading = /^(#{1,3})\s+(.*)$/.exec(line);
    if (heading !== null) {
      const level = (heading[1] ?? '').length;
      rendered.push(`${'  '.repeat(level)}${cyanBold(heading[2] ?? '')}`);
      continue;
    }

    // 表格：只处理以 | 开头且含 | 的行。
    if (line.startsWith('|') && line.includes('|')) {
      const cells = line
        .split('|')
        .map(cell => cell.trim())
        .filter(cell => cell.length > 0);

      if (cells.length === 0) continue;
      // 分隔行（--- / :---: / ---:）整行丢弃。
      if (cells.every(cell => /^:?-+:?$/.test(cell))) continue;

      rendered.push(`· ${cells.map(cell => inline(cell)).join(' — ')}`);
      continue;
    }

    rendered.push(inline(line));
  }

  return rendered.join('\n');
}
