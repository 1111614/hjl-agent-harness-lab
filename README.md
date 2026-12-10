# hjl — 最简 TypeScript Agent 内核

对照 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的 `packages/core`
实现的一个零依赖 TS 内核，用来给后续的爬虫 agent 打底。

它保留了原仓库最核心的骨架——**仅追加的会话事件日志、由日志派生的模型历史、
类型化工具注册表与执行流水线、可替换的 Agent 契约与主循环、模型调用 seam**——
同时移除了所有为多 agent、持久化、插件化服务的机制。

约 1400 行源码、7 个核心模块 + 一个 preset 层、18 个测试用例，不依赖 Cordis、任何事件总线或测试框架。

---

## 快速开始

要求 Node 22.6+（需要原生 TypeScript 类型剥离）；开发时使用 Node 26 LTS（v26.13.1 验证通过）。

```bash
npm install
cp .env.example .env    # 填入 DeepSeek / Tavily Key；不填也能回退 MockModel / Bing
npm run demo
```

`dev` / `demo` / `start` / `tui` 都通过 `node --env-file-if-exists=.env` 加载变量（无需 dotenv）。
没有 `DEEPSEEK_API_KEY` 时 `src/index.ts` 会自动回退到 `MockModel`，因此离线也能跑完整 demo。

---

## 目录结构

```
.
├── src/
│   ├── core/
│   │   ├── types.ts        # 会话日志词汇：SessionEvent、TurnEndReason
│   │   ├── llm.ts          # 对话/模型词汇：Message、ToolSchema、ModelClient.chat
│   │   ├── session.ts      # 仅追加事件日志；seq、lastTurn、deriveMessages 投影
│   │   ├── prompt.ts       # buildModelRequest：system + 派生历史 + 工具 schema
│   │   ├── tools.ts        # defineTool、ToolRegistry、参数校验、executeCall
│   │   ├── agent.ts        # 契约层：Agent、AgentFactory、AgentRegistry、状态类型
│   │   ├── agent-loop.ts   # 默认驱动器：AgentLoop / createAgent + turn/step 主循环
│   │   └── plugin.ts       # 插件契约：Plugin、PluginContext、只读 config
│   ├── preset/
│   │   ├── preset.ts       # Preset 定义与字段校验；persona/提示词/工具子集/flags
│   │   ├── registry.ts     # Host 侧 preset 名单与内容修订号（不含模型、会话）
│   │   ├── view.ts         # 会话视图：按授权清单裁剪工具、渲染系统提示词
│   │   ├── projection.ts   # 从日志投影 preset/selected，重建同一组合
│   │   └── index.ts        # preset 层公共入口
│   ├── plugins/
│   │   ├── loader.ts       # 配置化插件加载（内置映射 + 动态 import）
│   │   ├── config.ts       # plugins.json 读取与结构化错误
│   │   └── preset-loader.ts # presets/*.json 加载 + 启动期工具授权校验
│   ├── adapters/
│   │   ├── mock-model.ts   # 通用 mock：按工具 schema 选择调用，不识别工具名
│   │   └── deepseek-model.ts # DeepSeek / OpenAI 兼容适配器（环境变量配置）
│   ├── tools/
│   │   ├── echo.ts         # 内置插件：回显
│   │   ├── fetch-url.ts    # 内置插件：抓取 + 外链提取
│   │   └── web-search.ts   # 内置插件：Tavily 主源 + Bing 兜底
│   ├── index.ts            # 读配置、加载插件/preset、跑 demo
│   ├── tui.ts              # 交互式 TUI，preset 从 presets/*.json 加载
│   └── tui-render.ts       # 极简 Markdown → ANSI 渲染（标题/加粗/代码/表格）
│
├── presets/
│   ├── demo.json           # demo preset：echo + fetch_url
│   ├── local.json          # local preset：echo
│   └── researcher.json     # researcher preset：web-search + fetch_url
│
├── fixtures/plugins/       # 加载器测试用 .mjs 插件
├── plugins.json            # 插件清单、插件配置、defaultPreset
│
├── test/
│   ├── kernel.test.ts      # 回路、多轮、校验失败、异常、步数上限、重复注册
│   ├── preset.test.ts      # preset 字段校验、工具可见性切换、日志投影
│   ├── plugin-loader.test.ts# 内置/自定义插件、重复注册、缺配置
│   ├── host-config.test.ts # 配置缺失/JSON 错误
│   ├── preset-loader.test.ts# preset 目录加载与未知工具校验
│   ├── fetch-url.test.ts   # 外链提取、超时/非 200
│   ├── web-search.test.ts  # Bing 解析、Tavily 优先级/回退、错误路径
│   └── tui-render.test.ts  # 标题/加粗/代码/表格/分隔行渲染
│
├── .env.example            # 所需环境变量说明（真实模型/搜索用）
├── tsconfig.json           # 构建配置（src → dist，含 .d.ts）
├── tsconfig.test.json      # 测试类型检查配置（noEmit，包含 test/）
└── package.json
```

### 各模块职责

| 文件 | 职责 |
|---|---|
| `core/types.ts` | 仅会话日志词汇：`SessionEventMap`、`TurnEndReason`、事件信封；无对话/模型类型 |
| `core/llm.ts` | 对话与模型词汇：`Message`、`ContentBlock`、`ToolSchema`、`ModelRequest/Response`、`ModelClient.chat` |
| `core/session.ts` | 唯一真相：事件数组。`append` 冻结信封、`deriveMessages` 带缓存地投影出模型历史 |
| `core/prompt.ts` | 纯函数组装 `ModelRequest`，不做过滤或改写——模型看到的必须等于日志记录的 |
| `core/tools.ts` | 注册表 + 固定四段流水线：查找 → 解析校验参数 → 执行 → 归一化结果；失败永远变成 `isError` 结果 |
| `core/agent.ts` | 纯契约层：`Agent`、`AgentOptions`、`TurnResult`、`AgentFactory`、`AgentRegistry`；不含循环逻辑 |
| `core/agent-loop.ts` | 默认驱动器：`AgentLoop`（实现 `AgentFactory`）、`createAgent` 工厂、`LoopAgent` 主循环；每轮从 preset 视图取提示词与工具；`maxSteps` 默认 12，最后一步前注入收尾提示 |
| `preset/preset.ts` | `Preset = { name, persona, systemPrompt, tools, flags }`；拒绝 `model`/`provider` 等 Host 字段 |
| `preset/registry.ts` | Host 侧名单：`register/resolve/list`；revision 为内容摘要 |
| `preset/view.ts` | `PresetView`：调用 `ToolRegistry.visibleFor()` 裁剪工具，切换时 dispose 旧视图 |
| `preset/projection.ts` | `projectPreset(session)` / `presetFromSession(registry, session)` |
| `preset/index.ts` | preset 层公共出口 |
| `core/plugin.ts` | 插件契约：`name`、`register(ctx)`；ctx 提供 `ToolRegistry` 与只读 `config`；`enabled: false` 的条目被跳过 |
| `plugins/loader.ts` | 读 `plugins` 配置；内置名映射、自定义相对路径动态 import；失败返回结构化错误 |
| `plugins/config.ts` | 读取 `plugins.json`，缺文件/JSON 错误/缺 `defaultPreset` 转 `HostConfigError` |
| `plugins/preset-loader.ts` | 从 `presets/*.json` 加载 preset，并校验授权工具已注册 |
| `adapters/mock-model.ts` | 通用 mock：按工具 schema 的参数形状选择工具，不识别具体工具名 |
| `adapters/deepseek-model.ts` | 真实模型适配器：OpenAI 兼容 `chat/completions`，消息与 function calling 双向映射 |
| `tools/*.ts` | 内置插件模块；`defineTool` 参数类型需在 `execute` 上显式注解，插件专属配置从 ctx.config 读取 |
| `index.ts` | App 组装点：读配置、加载插件/preset、选定模型、创建 agent 并跑两轮对话 |

---

## 脚本

| 命令 | 用途 |
|---|---|
| `npm run dev` | 加载 `.env` 后用 tsx 运行 `src/index.ts demo`（与 `demo` 相同入口） |
| `npm run build` | `tsc` 编译 `src/` → `dist/`，并生成 `.d.ts` |
| `npm start` | 加载 `.env` 后运行编译产物 `dist/index.js demo` |
| `npm run demo` | 跑最小 demo：echo 回路 + fetch_url 回路 |
| `npm run tui` | 启动交互式终端界面；默认 preset 来自 `plugins.json` 的 `defaultPreset`，会话写入 `.dsh/sessions/<id>/session.jsonl` |
| `npm test` | 先 `tsc -p tsconfig.test.json --noEmit` 做测试类型检查，再 `node --test` 执行用例 |

`npm test` 会自动触发 `pretest`（即 `tsc`），保证测试运行的 `dist/` 是最新构建——
测试针对编译产物执行，因为 Node 原生 TS 不支持源码中的 `.js` 相对导入。

### TUI

```bash
npm run tui
```

- 行式 readline 输入：用户消息、工具调用/结果、模型回复依次输出，每轮结束打印状态栏与 trace。
- `/tools` 按当前 preset 授权裁剪；`/preset use <名称>` 仅在空白会话切换。
- Esc 请求取消当前轮；Ctrl+C 取消当前工作或退出。
- preset 从 `presets/*.json` 加载，默认名称来自 `plugins.json` 的 `defaultPreset`（当前 `researcher`，授权 `web-search` / `fetch_url`）；模型由 Host 在启动时选定。
- `researcher` 的 system prompt 含工具使用硬规则：同一问题最多 2 次 `web-search`、每次最多 `fetch` 2 个链接，信息足够立即作答。
- 每轮最多 12 步；距离上限还剩一步时，系统提示会追加「请立即基于已有结果作答，不要再调用工具」；达到上限时 `turn/end` 带 `truncated: true`，TUI 提示「达到步数上限（12），已强制收尾」。
- 命令：`/help`、`/tools`、`/preset`、`/preset use <名称>`、`/quit`；Esc 请求取消当前轮，Ctrl+C 取消或退出。
- 每条会话事件同步追加到 `.dsh/sessions/<sessionId>/session.jsonl`（`seq`、`time`、`type`、`data`），
  trace 绝对路径显示在状态栏下方。
- 助手回复在终端展示前经过 `tui-render.ts`：`#` 标题青色加粗、`**bold**` 加粗、`` `code` `` 青色、
  表格行折叠为 `· a — b`；会话日志仍保存原始 Markdown。`NO_COLOR=1` 时只去标记不输出 ANSI。
- 设置 `NO_COLOR=1` 可关闭 ANSI 颜色，便于日志采集。

---

## 与原仓库的设计对照

### 保留

| 设计 | 原仓库位置 | 本实现 |
|---|---|---|
| 事件溯源会话日志 | `packages/core/session` | `core/session.ts`：仅追加、连续 seq、派生带缓存 |
| 消息/事件类型词汇 | `session/src/types.ts`、`dsh-llm` | `core/types.ts`：精简事件子集 |
| 工具注册表与执行流水线 | `packages/core/tools` | `core/tools.ts`：四段固定流水线，错误结构化 |
| 契约与实现分离 | `packages/core/agent` + `agent-loop` | `core/agent.ts`（契约 + 注册表）与 `core/agent-loop.ts`（驱动器）分离 |
| 主循环 | `agent-loop/src/agent.ts` | `core/agent-loop.ts`：turn → step → 模型 → 工具 → 写回 |
| 模型调用 seam | `dsh-llm` + `prepareCall` | `core/llm.ts`：`ModelClient.chat` 单方法接口 |
| 提示词作为请求输入 | `packages/core/system-prompt` | `core/prompt.ts` 纯函数组装（无分段/变量机制） |
| preset 组合边界 | `packages/preset/*` | `preset/`：persona、提示词、工具子集、flags；模型与注册表留在 Host |

### 简化 / 砍掉

| 能力 | 原仓库 | 本实现的影响 |
|---|---|---|
| JSONL / SQLite 持久化 | `dsh-session-persistence*` | 仅内存，进程退出即失；无 resume / fork |
| 取消与拦截钩子 | `AbortSignal`、`agent/pre-step` 等 | 只有步骤边界的协作式取消；不能 steer / 重试 / 改写入参 |
| 多 agent 父子作用域 | `dsh-scope`、`agent.ctx` | 单进程单 agent，无按 agent 隔离的注册世界 |
| 流式分片 | `agent/assistant-stream` | 模型一次性返回完整消息，终端无逐字输出 |
| 重试与失败恢复 | `agent/request-error`、`TOOL_*` 恢复结果 | 模型异常直接结束轮次；工具失败仍是普通结果 |
| PTC 执行器 | `tool-executor-ptc` | 只有直接工具调用 |
| YAML 配置系统 / bundle | `packages/bundle` + Cordis Config | 组装写在 `index.ts`；preset 由代码登记，不读 YAML |
| 技能 / 模式 / 压缩 / 委派 | preset 内的插件行 | 本内核 preset 只有 persona、提示词、工具子集与 flags |
| 模型默认选择器、并行工具调度、压缩 | `agent-default-model`、`batch.ts` | 模型构造时固定；工具串行；无压缩 |

---

## 一轮循环的数据流

```
AgentLoop.createAgent(options) → Agent.run(input)
  ├─ append turn/start
  ├─ append user/message
  ├─ while step < maxSteps
  │    ├─ append step/start
  │    ├─ messages = session.deriveMessages()        ← 日志是唯一来源
  │    ├─ request  = buildModelRequest(view.systemPrompt, messages, view.schemas)
  │    │             └─ view 由当前 preset 的授权清单与 flags 派生
  │    ├─ assistant = (await model.chat(request)).message  ← 模型 seam
  │    ├─ append assistant/message
  │    ├─ 没有 tool-call → 结束轮次（completed）
  │    ├─ 有 tool-call → 顺序执行 → append tool/result
  │    └─ append step/end（继续下一步，历史已含工具结果）
  └─ append turn/end { reason }
```

---

## Preset 与 Host 的边界

参照 dsh 的划分：preset 描述「这个会话能用什么」，Host 提供「运行所需的唯一设施」。

### 属于 preset

| 能力 | 本内核 | dsh 中的对应能力 |
|---|---|---|
| 人设 | `persona` | `@deepseek-ai/dsh-persona` |
| 提示词段 | `systemPrompt` | system-prompt section |
| 工具子集 | `tools: string[]`（授权清单） | preset 内的工具插件行 |
| 开关 | `flags.includeRuntimeContext` / `flags.readOnly` | 运行时上下文抑制 / 权限策略 |
| 技能、模式、压缩、委派 | **未实现**，仅保留扩展空间 | `skill-filesystem`、`plan-mode`、`compaction-*`、`tool-subagent` |

```ts
presets.register({
  name: 'reader',
  persona: 'You are a careful research assistant.',
  systemPrompt: 'Always cite the URL you read.',
  tools: ['fetch_url', 'echo'],        // 只能引用 Host 已注册的工具名
  flags: { includeRuntimeContext: true, readOnly: true },
});
```

`src/index.ts` 另外登记了 `researcher` preset，授权清单为 `['web-search', 'fetch_url']`。

### 属于 Host

- **模型路由**：`ModelClient` 由 Host 启动时选定一次，`provider` / `model` / `reasoningEffort` 不属于 preset；切换 preset 不改变状态栏里的模型标识。
- **宿主注册表**：全局唯一的 `ToolRegistry`、系统提示词组装器（`prompt.ts`）、`PresetRegistry` 名单。
- **会话与持久化**：`Session` 由 Host 创建并持有；preset 不新建会话、不落盘。
- **运行时上下文**：`runtimeContext` 由 Host 提供，preset 只用 `includeRuntimeContext` 决定是否并入提示词。

### 行为约定

- `ToolRegistry.visibleFor(names)` 是唯一裁剪入口；模型请求里的工具声明**只**来自当前 preset 的授权清单。
- `selectPreset()` 只允许在空白会话（尚未跑过轮次）上调用；切换时先 `dispose()` 旧 `PresetView`，再按新清单重建，并追加 `preset/selected { preset, revision, blankBefore }`。
- 消费方从日志投影恢复组合：`projectPreset(session)` 取最新选择，`presetFromSession(registry, session)` 校验 revision 后返回定义；revision 不匹配即拒绝重建。
- `flags.readOnly` 会在派发层拒绝未标记 `readOnly` 的工具；它只是组合约束，**preset 不是安全沙箱**——YAML 与插件仍执行在 Host 进程内。

## 已知边界

- **不持久化**：`Session` 只在内存；重启即丢，也不支持从日志恢复。
- **取消是协作式的**：Esc / `agent.cancel()` 在当前步骤结束后生效；已发出的模型调用与工具调用会先跑完（没有 AbortSignal 传到 provider）。`fetch_url` / `web-search` 自带超时兜底。
- **单 agent**：没有作用域隔离、父子委派或并发会话。
- **工具串行**：`step()` 内按模型给出的顺序逐个执行，没有并行池或独占屏障。
- **无重试**：模型失败即 `turn/end { kind: 'error' }`。
- **无流式**：`assistant/message` 一次性写入。
- **无压缩**：历史只增不减，长对话会持续推高 token。
- **preset 只能在空白期切换**：跑过第一轮后 `selectPreset()` 抛错，避免旧工具调用与新工具集不一致。
- **preset 不是安全沙箱**：`readOnly` 只是工具派发层的授权约束，不隔离进程、文件系统或网络。
- **`fetch_url` 是演示级实现**：正则剥标签、不解析 DOM、不处理 robots.txt，复杂页面可能丢内容。
- **`web-search` 的 Bing 兜底依赖 HTML 结构**：Bing 改版会让 `b_algo` 解析失效，此时返回结构化错误；生产使用建议配置 `TAVILY_API_KEY`。

---

## 扩展点

### 接真实模型

**已内置** [src/adapters/deepseek-model.ts](src/adapters/deepseek-model.ts)：走 OpenAI 兼容的
`POST {baseUrl}/chat/completions`，负责 messages（含 `assistant.tool_calls`、`tool.tool_call_id`）
与 tools（function calling 声明）的双向映射。配置只来自环境变量，密钥不会出现在代码、日志或异常信息中：

| 变量 | 必填 | 默认值 | 说明 |
|---|---|---|---|
| `DEEPSEEK_API_KEY` | 是 | — | 缺失时 `index.ts` 自动回退到 `MockModel` |
| `DEEPSEEK_BASE_URL` | 否 | `https://api.deepseek.com/v1` | 任意 OpenAI 兼容端点 |
| `DEEPSEEK_MODEL` | 否 | `deepseek-chat` | 模型名 |

`src/index.ts` 的选择逻辑：

```ts
const config = deepSeekConfigFromEnv();
const model = config === undefined ? new MockModel() : new DeepSeekModel(config);
```

要接其他 provider，实现同一个 `ModelClient` 接口即可，内核其余部分不用改：

```ts
import type { ModelClient, ModelRequest, ModelResponse } from './core/llm.js';

export class OpenAICompatibleModel implements ModelClient {
  constructor(private readonly config: {
    baseUrl: string;    // 例如 https://api.deepseek.com/v1
    apiKey: string;     // 从环境变量读取，勿硬编码
    model: string;      // 例如 deepseek-chat
  }) {}

  async chat(request: ModelRequest): Promise<ModelResponse> {
    const response = await fetch(`${this.config.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${this.config.apiKey}`,
      },
      body: JSON.stringify({
        model: this.config.model,
        messages: toProviderMessages(request),   // 自行实现消息映射
        tools: toProviderTools(request.tools),   // 自行实现 schema 映射
      }),
    });

    if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}`);

    const payload = await response.json();
    return { message: fromProviderChoice(payload) };  // 映射为 AssistantMessage
  }
}
```

要点：

- 工具调用的 `arguments` 必须保留为**原始 JSON 字符串**（与模型输出一致），否则日志审计会失真。
- `callId` 必须唯一，且与随后的工具结果配对。
- 真实适配器需要处理 provider 的 `tool_calls` 数组、`finish_reason` 与多段内容。

### 加爬虫工具

在 `src/tools/` 新建文件，用 `defineTool` 声明，然后在 `src/index.ts` 注册：

```ts
import { defineTool } from '../core/tools.js';

export const extractLinksTool = defineTool({
  name: 'extract_links',
  description: '提取网页中的所有链接。',
  parameters: {
    type: 'object',
    properties: { url: { type: 'string', description: '完整 URL' } },
    required: ['url'],
  },
  async execute(args: { url: string }): Promise<string> {
    const response = await fetch(args.url, { signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const html = await response.text();
    const links = [...html.matchAll(/href="([^"]+)"/g)].map(match => match[1]);
    return links.join('\n');
  },
});
```

```ts
tools.register(extractLinksTool);
```

注意：

- 参数类型必须在 `execute` 上写注解（如 `args: { url: string }`）；本内核不会从 schema 反推类型。
- 抛出的异常会自动变成 `Error: ...` 的 `isError` 工具结果，轮次继续。
- 需要并行、缓存、限速时，可以在工具内部实现，或替换 `ToolRegistry.executeCall` 的调度逻辑。

---

## 测试

```bash
npm test
```

- 6 个用例：正常工具回路、连续两轮、参数校验失败、模型异常、步数上限、重复注册。
- 使用 Node 内置 `node:test` + `node:assert/strict`，无第三方框架。
- `tsconfig.test.json` 以 `noEmit` 方式把 `test/` 纳入静态类型检查（依赖 `dist/**/*.d.ts`），
  因此 `npm test` 的顺序是：`pretest`（构建）→ 测试类型检查 → `node --test`。
