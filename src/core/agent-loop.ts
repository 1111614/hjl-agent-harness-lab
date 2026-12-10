/**
 * Agent 的默认驱动器（主循环）。
 *
 * 对应 deepseek-harness `packages/core/agent-loop`（src/agent.ts 的
 * ReactLoopAgent 与 src/index.ts 的 AgentLoop 工厂）。
 *
 * 保留：
 *   - 主循环：认领输入 → 开 turn → 逐步组装请求 → 调模型 → 分发工具
 *     → 写回日志 → 判步数上限 → 关闭 turn
 *   - AgentLoop 类（实现 AgentFactory）与 createAgent 便捷工厂
 *   - 每轮从当前 preset 视图取系统提示词与可见工具；切换时重建视图
 *   - 日志驱动与错误归一化（模型异常收敛为 turn/end error）
 *
 * 砍掉：
 *   - inbox 队列与唤醒、相位机、发起方作用域
 *   - AbortSignal 取消、pre-step / request-error / turn-stopping 等钩子
 *   - agent/* 事件、request header 记录、模型选择投影
 *   - 流式结算、崩溃恢复、并行工具调度、压缩
 */

import type { ResolvedPreset } from '../preset/registry.js';
import { PresetView } from '../preset/view.js';
import type { Agent, AgentFactory, AgentOptions, TurnResult } from './agent.js';
import type { AssistantMessage, ModelClient } from './llm.js';
import { isToolCall } from './llm.js';
import type { TurnEndReason } from './types.js';
import { Session } from './session.js';
import { buildModelRequest } from './prompt.js';
import type { ToolRegistry } from './tools.js';

/** 单轮对话允许的默认最大步数；防止模型陷入无限工具循环。 */
export const DEFAULT_MAX_STEPS = 12;

/** 接近步数上限时注入的系统提示，促使模型收尾。 */
const TOOL_BUDGET_WARNING = '请立即基于已有结果作答，不要再调用工具';

/** 默认驱动器工厂：把 Agent 构造委托给 LoopAgent。 */
export class AgentLoop implements AgentFactory {
  createAgent(options: AgentOptions): Agent {
    return new LoopAgent(options);
  }
}

/** 便捷工厂；等价于 `new AgentLoop().createAgent(options)`。 */
export function createAgent(options: AgentOptions): Agent {
  return new LoopAgent(options);
}

/**
 * 默认 Agent 实现。
 *
 * 行为与原 SimpleAgent 完全一致：turn/step 日志、日志派生历史、
 * 工具结果写回、maxSteps 上限、异常收敛。区别仅在模块边界与模型 seam
 * （`ModelClient.chat` 返回 `ModelResponse`）。
 */
export class LoopAgent implements Agent {
  readonly id: string;
  readonly session: Session;
  readonly maxSteps: number;

  private readonly model: ModelClient;
  private readonly tools: ToolRegistry;
  private readonly runtimeContext: string | undefined;
  /** 当前 preset 的派生视图；切换时先 dispose 再重建。 */
  private view: PresetView;
  private currentStatus: Agent['status'] = 'idle';
  private cancelRequested = false;

  constructor(options: AgentOptions) {
    if (
      options.maxSteps !== undefined
      && (!Number.isInteger(options.maxSteps) || options.maxSteps < 1)
    ) {
      throw new RangeError(
        `maxSteps must be a positive integer, received ${String(options.maxSteps)}`,
      );
    }

    this.id = options.id;
    this.session = new Session(options.id);
    this.maxSteps = options.maxSteps ?? DEFAULT_MAX_STEPS;
    this.model = options.model;
    this.tools = options.tools;
    this.runtimeContext = options.runtimeContext;
    this.view = new PresetView(options.preset, options.tools, options.runtimeContext);
  }

  get status(): Agent['status'] {
    return this.currentStatus;
  }

  get preset(): ResolvedPreset {
    return this.view.binding;
  }

  cancel(): void {
    if (this.currentStatus === 'running') this.cancelRequested = true;
  }

  selectPreset(preset: ResolvedPreset): void {
    if (this.currentStatus === 'running') {
      throw new Error(`agent "${this.id}": cannot switch preset while a turn is running`);
    }
    if (this.session.lastTurn > 0) {
      throw new Error(`agent "${this.id}": preset is locked after the first turn`);
    }
    if (
      this.view.binding.name === preset.name
      && this.view.binding.revision === preset.revision
    ) {
      return;
    }

    const blankBefore = this.session.lastTurn === 0;
    this.view.dispose();
    this.view = new PresetView(preset, this.tools, this.runtimeContext);
    this.session.append('preset/selected', {
      preset: preset.name,
      revision: preset.revision,
      blankBefore,
    });
  }

  async run(input: string): Promise<TurnResult> {
    if (this.currentStatus === 'running') {
      throw new Error(`agent "${this.id}" is already running`);
    }
    this.currentStatus = 'running';
    this.cancelRequested = false;

    const turn = this.session.lastTurn + 1;
    let reason: TurnEndReason = { kind: 'completed' };
    let lastMessage: AssistantMessage | null = null;

    this.session.append('turn/start', { turn });
    try {
      // 用户输入在第一个 step 之前入日志；step 记为 0 表示「尚未进入步骤」。
      this.session.append('user/message', {
        turn,
        step: 0,
        message: { role: 'user', content: input },
      });

      let step = 0;
      while (true) {
        if (this.cancelRequested) {
          reason = { kind: 'cancelled' };
          break;
        }
        if (step >= this.maxSteps) {
          reason = { kind: 'max-steps', limit: this.maxSteps };
          break;
        }
        step += 1;

        const outcome = await this.step(turn, step);
        if (outcome.message !== null) lastMessage = outcome.message;

        // 取消在本步结束处生效：已完成的消息与工具结果保持配对。
        if (this.cancelRequested) {
          reason = { kind: 'cancelled' };
          break;
        }

        if (outcome.reason !== null) {
          reason = outcome.reason;
          break;
        }
      }
    } catch (error) {
      reason = { kind: 'error', message: errorMessage(error) };
    } finally {
      // 无论成功、失败还是到达步数上限，都关闭轮次，保证日志配对完整。
      // 达到步数上限时在事件上额外标记 truncated，消费方据此提示“强制收尾”。
      this.session.append('turn/end', {
        turn,
        reason,
        ...(reason.kind === 'max-steps' ? { truncated: true as const } : {}),
      });
      this.currentStatus = 'idle';
    }

    return { turn, reason, message: lastMessage };
  }

  /**
   * 执行一步：从日志派生历史 → 组装请求 → 模型 → 工具 → 写回日志。
   * 返回 `reason === null` 表示本步产生了工具结果，应继续下一步。
   */
  private async step(
    turn: number,
    stepNumber: number,
  ): Promise<{ reason: TurnEndReason | null; message: AssistantMessage | null }> {
    this.session.append('step/start', { turn, step: stepNumber });

    let reason: TurnEndReason | null = null;
    let message: AssistantMessage | null = null;

    try {
      // 距离上限还剩一步时，把收尾要求并入本次系统提示。
      const systemPrompt = stepNumber >= this.maxSteps - 1
        ? `${this.view.systemPrompt}\n\n${TOOL_BUDGET_WARNING}`
        : this.view.systemPrompt;

      const request = buildModelRequest(
        systemPrompt,
        this.session.deriveMessages(),
        this.view.schemas,
      );

      const response = await this.model.chat(request);
      const assistant = response.message;
      this.session.append('assistant/message', {
        turn,
        step: stepNumber,
        message: assistant,
      });
      message = assistant;

      const calls = assistant.content.filter(isToolCall);
      if (calls.length === 0) {
        reason = { kind: 'completed' };
      } else {
        // 顺序执行：内核不调度并发；需要并行时在 ToolRegistry 内部改造。
        const readOnly = this.view.binding.definition.flags.readOnly;
        for (const call of calls) {
          const result = await this.tools.executeCall(call, { readOnly });
          this.session.append('tool/result', {
            turn,
            step: stepNumber,
            message: result,
          });
        }
      }
    } catch (error) {
      reason = { kind: 'error', message: errorMessage(error) };
    } finally {
      this.session.append('step/end', { turn, step: stepNumber });
    }

    return { reason, message };
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
