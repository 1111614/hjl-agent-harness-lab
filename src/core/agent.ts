/**
 * Agent 契约层。
 *
 * 对应 deepseek-harness `packages/core/agent`（src/types.ts、src/runtime-types.ts、
 * src/index.ts 中的 AgentRegistry）。
 *
 * 保留：
 *   - Agent 接口：id / session / status / run
 *   - AgentOptions、AgentStatus、TurnResult
 *   - AgentFactory 工厂契约与 AgentRegistry 注册表
 *
 * 砍掉：
 *   - 收件箱（followup / steer / inject）、cancel / whenIdle / runMaintenance
 *   - agent/* 事件、发起方作用域、会话投影、模型选择 API
 *   - AgentHandle 生命周期与工厂装载竞态处理
 *
 * 本文件不包含任何循环逻辑；实现见 core/agent-loop.ts。
 */

import type { ResolvedPreset } from '../preset/registry.js';
import type { AssistantMessage, ModelClient } from './llm.js';
import type { Session } from './session.js';
import type { ToolRegistry } from './tools.js';
import type { TurnEndReason } from './types.js';

export type AgentStatus = 'idle' | 'running';

export interface AgentOptions {
  /** Agent 标识，同时作为会话 id。 */
  readonly id: string;
  /** 组合定义：persona、提示词、授权工具清单与 flags。 */
  readonly preset: ResolvedPreset;
  /** Host 提供的运行时上下文；由 preset 的 includeRuntimeContext 决定是否并入。 */
  readonly runtimeContext?: string;
  /** Host 选定的模型适配器；preset 不参与模型路由。 */
  readonly model: ModelClient;
  /** Host 全局唯一的工具注册表；preset 只声明可见子集。 */
  readonly tools: ToolRegistry;
  /** 每轮最大步数；由具体驱动器解释（默认 10）。 */
  readonly maxSteps?: number;
}

export interface TurnResult {
  readonly turn: number;
  readonly reason: TurnEndReason;
  /** 本轮最后一条 assistant 消息；仅发生工具失败时也可能为 null。 */
  readonly message: AssistantMessage | null;
}

/** 公开的 Agent 契约；消费方只依赖这个接口，不依赖具体驱动器。 */
export interface Agent {
  readonly id: string;
  /** 该 agent 独占的会话日志与派生历史。 */
  readonly session: Session;
  /** 当前绑定并生效的 preset 定义。 */
  readonly preset: ResolvedPreset;
  readonly status: AgentStatus;
  /**
   * 在空白会话上切换 preset：销毁旧视图、按新清单重建，并写
   * `preset/selected` 事件。已跑过轮次的会话拒绝切换。
   */
  selectPreset(preset: ResolvedPreset): void;
  /**
   * 请求取消当前轮次。协作式：在最近的步骤边界生效，
   * 已经发出的模型调用与工具调用会先跑完。
   */
  cancel(): void;
  /**
   * 处理一条用户输入并跑完一整轮。
   *
   * 返回值描述轮次如何结束；模型或内核级异常被收敛为
   * `{ kind: 'error' }`，工具失败则是普通结果，不会抛出。
   * 同一 agent 重复调用 `run` 会抛错（单轮次串行）。
   */
  run(input: string): Promise<TurnResult>;
}

/** 驱动器工厂契约；`agent-loop` 是默认实现。 */
export interface AgentFactory {
  createAgent(options: AgentOptions): Agent;
}

/**
 * 实时 agent 注册表。
 *
 * 与原仓库相比只保留最小职责：装载工厂、创建 agent、按 id 查找。
 * 没有生命周期事件、作用域撤销或持久化会话查找。
 */
export class AgentRegistry {
  private factory: AgentFactory | undefined;
  private readonly agents = new Map<string, Agent>();

  constructor(factory?: AgentFactory) {
    this.factory = factory;
  }

  setFactory(factory: AgentFactory): void {
    this.factory = factory;
  }

  create(options: AgentOptions): Agent {
    const factory = this.factory;
    if (factory === undefined) {
      throw new Error('AgentRegistry has no factory registered');
    }

    const agent = factory.createAgent(options);
    if (this.agents.has(agent.id)) {
      throw new Error(`agent "${agent.id}" is already registered`);
    }
    this.agents.set(agent.id, agent);
    return agent;
  }

  get(id: string): Agent | undefined {
    return this.agents.get(id);
  }

  list(): readonly Agent[] {
    return [...this.agents.values()];
  }
}
