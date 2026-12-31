/**
 * Code Review Service
 *
 * Claude reads the files a finished task left in the workspace and gives a
 * score and a list of findings.
 *
 * SCHEDULE
 * - Haiku: every OLLAMA_REVIEW_INTERVAL-th local task (5; 1 with LM Studio)
 * - Opus: every OPUS_REVIEW_INTERVAL-th other task with complexity > 5
 *
 * A review fails on a score under REVIEW_QUALITY_THRESHOLD, a critical finding,
 * a syntax error, or when the task's own check failed. Then the task goes back
 * to the queue with the findings, once. With LM Studio the local model repairs
 * it, otherwise Haiku. If the second review fails too, a person has to look.
 */

import type { Prisma, PrismaClient, Task } from '@prisma/client';
import type { Server as SocketIOServer } from 'socket.io';
import fs from 'fs/promises';
import path from 'path';
import { z } from 'zod';
import { CLAUDE_MODELS, askClaude, claudeOnlyReviews, isClaudeEnabled } from './claude.js';
import { mcpBridge } from './mcpBridge.js';
import type { ReviewContext } from './taskPrompt.js';
import { createLogger } from '../logger.js';

const log = createLogger('CodeReview');

const Review = z.object({
  qualityScore: z.number().describe('0 to 10, 10 is excellent'),
  hasSyntaxErrors: z.boolean(),
  summary: z.string().describe('One or two sentences'),
  findings: z.array(
    z.object({
      severity: z.enum(['critical', 'high', 'medium', 'low']),
      category: z.string().describe('bug, security, performance, syntax, missing requirement, ...'),
      location: z.string().describe('File and function or line'),
      description: z.string().describe('What goes wrong, with an input that shows it'),
      suggestion: z.string().describe('How to fix it'),
    }),
  ),
});

export type CodeReviewFinding = z.infer<typeof Review>['findings'][number];

export type CodeReviewResult = z.infer<typeof Review> & {
  inputTokens: number;
  outputTokens: number;
  costUSD: number;
};

export interface ReviewDecision {
  shouldReview: boolean;
  reviewer: 'haiku' | 'opus' | null;
  reason: string;
}

// Task types that should NOT be reviewed
const SKIP_REVIEW_TYPES = ['review', 'decomposition', 'debug'];

// Review schedule configuration (can be overridden via env vars)
// With LM Studio Claude has no other work, and a review costs about a tenth of a cent
const OLLAMA_REVIEW_INTERVAL = parseInt(process.env.OLLAMA_REVIEW_INTERVAL || (claudeOnlyReviews() ? '1' : '5'), 10);
const OPUS_REVIEW_INTERVAL = parseInt(process.env.OPUS_REVIEW_INTERVAL || '10', 10);
const OPUS_MIN_COMPLEXITY = 5;
const REVIEW_QUALITY_THRESHOLD = parseInt(process.env.REVIEW_QUALITY_THRESHOLD || '6', 10);

// Sentinel review configuration
const SENTINEL_REVIEW_ENABLED = process.env.SENTINEL_REVIEW_ENABLED !== 'false'; // default: true
const SENTINEL_REVIEW_MODEL = process.env.SENTINEL_REVIEW_MODEL || CLAUDE_MODELS.haiku;

/** How often a task goes back to be repaired before a person has to look */
const MAX_FIXES = 1;

/** More than this is cut, and the reviewer is told (about 60,000 tokens) */
const MAX_CODE_CHARS = 200_000;

const REVIEW_SYSTEM = `You review code that another model wrote for a task. Check that it does what the task asks, and look for bugs, wrong results at the edges, and security problems. Do not report style, missing comments or missing features that the task does not ask for.

Report only what you can show with an input or a line of the code. An empty list of findings is a good answer for correct code.

Severity: critical = it does not run, gives wrong results for normal input, or loses data. high = wrong for an input the task clearly includes. medium and low = worth knowing, no repair needed.
Score: 9-10 correct and complete, 7-8 correct with small weaknesses, 4-5 partly wrong, 0-3 does not work.`;

/**
 * The files a task wrote or changed, as they are now. The log only has what
 * the first write said, not the corrections after it.
 */
export async function readTaskCode(prisma: PrismaClient, taskId: string): Promise<string | null> {
  const logs = await prisma.executionLog.findMany({
    where: { taskId, action: { in: ['file_write', 'file_edit'] } },
    orderBy: { timestamp: 'asc' },
  });
  const files = new Map<string, string>(); // path -> what the log says
  for (const { actionInput } of logs) {
    const input = actionInput as { path?: string; content?: string } | null;
    if (input?.path) files.set(input.path, input.content ?? files.get(input.path) ?? '');
  }

  const workspace = path.resolve(process.env.WORKSPACE_PATH || '/app/workspace');
  const blocks: string[] = [];
  for (const [name, logged] of files) {
    const file = path.resolve(workspace, name);
    const inside = file.startsWith(workspace + path.sep);
    const content = inside ? await fs.readFile(file, 'utf-8').catch(() => logged) : logged;
    if (content) blocks.push(`<file path="${name}">\n${content}\n</file>`);
  }
  const code = blocks.join('\n\n');
  if (!code) return null;
  return code.length > MAX_CODE_CHARS ? `${code.slice(0, MAX_CODE_CHARS)}\n\n(The rest is left out here because it is too long.)` : code;
}

export class CodeReviewService {
  private enabled: boolean = true;
  private reviewing = new Set<string>();

  // In-memory counters (will be persisted to Redis when MCP is ready)
  private ollamaTaskCounter: number = 0;
  private allTaskCounter: number = 0;

  constructor(
    private prisma: PrismaClient,
    private io: SocketIOServer
  ) {
    if (!isClaudeEnabled()) {
      log.warn('ANTHROPIC_API_KEY not set, auto-review disabled');
      this.enabled = false;
    }

    // Load counters from Redis if MCP is enabled
    this.loadCountersFromRedis().catch(() => {
      log.info('Using in-memory counters (Redis not available)');
    });
  }

  /**
   * Load review counters from Redis
   */
  private async loadCountersFromRedis(): Promise<void> {
    // TODO: Implement Redis counter loading when MCP bridge exposes get/set methods
    // For now, counters reset on service restart
  }

  /**
   * Save review counters to Redis
   */
  private async saveCountersToRedis(): Promise<void> {
    // TODO: Implement Redis counter saving when MCP bridge exposes get/set methods
  }

  /**
   * Determine if and how a task should be reviewed based on tiered schedule
   */
  getReviewDecision(task: Task, executedByModel: string | null): ReviewDecision {
    if (!this.isEnabled()) {
      return { shouldReview: false, reviewer: null, reason: 'Review service disabled' };
    }

    // Skip certain task types
    if (SKIP_REVIEW_TYPES.includes(task.taskType || '')) {
      return { shouldReview: false, reviewer: null, reason: `Skipping ${task.taskType} task type` };
    }

    // Skip failed tasks
    if (task.status !== 'completed') {
      return { shouldReview: false, reviewer: null, reason: 'Task not completed' };
    }

    const complexity = task.complexity || 5;
    const isOllamaTask = executedByModel === 'ollama' || !executedByModel;

    // Increment counters
    this.allTaskCounter++;
    if (isOllamaTask) {
      this.ollamaTaskCounter++;
    }

    // Save counters (async, non-blocking)
    this.saveCountersToRedis().catch(() => {});

    // Check Haiku review schedule (every 5th Ollama task)
    if (isOllamaTask && this.ollamaTaskCounter % OLLAMA_REVIEW_INTERVAL === 0) {
      return {
        shouldReview: true,
        reviewer: 'haiku',
        reason: `Haiku review: Ollama task #${this.ollamaTaskCounter} (every ${OLLAMA_REVIEW_INTERVAL}th)`
      };
    }

    // Check Opus review schedule (every 10th task with complexity > 5)
    if (complexity > OPUS_MIN_COMPLEXITY && this.allTaskCounter % OPUS_REVIEW_INTERVAL === 0) {
      return {
        shouldReview: true,
        reviewer: 'opus',
        reason: `Opus review: Task #${this.allTaskCounter} (every ${OPUS_REVIEW_INTERVAL}th, complexity ${complexity.toFixed(1)} > ${OPUS_MIN_COMPLEXITY})`
      };
    }

    return {
      shouldReview: false,
      reviewer: null,
      reason: `No review needed (Ollama: ${this.ollamaTaskCounter}/${OLLAMA_REVIEW_INTERVAL}, All: ${this.allTaskCounter}/${OPUS_REVIEW_INTERVAL})`
    };
  }

  /**
   * Review a completed task.
   *
   * @param failedCheck what the task's own validation command said, when it failed
   * @returns true when the task went back to the queue to be repaired
   */
  async triggerReview(taskId: string, executedByModel?: string | null, failedCheck?: string): Promise<boolean> {
    // Some callers report a finished task twice
    if (this.reviewing.has(taskId)) return false;
    this.reviewing.add(taskId);
    try {
      const task = await this.prisma.task.findUnique({ where: { id: taskId } });
      if (!task) {
        log.error('Task not found', { taskId });
        return false;
      }

      const earlier = await this.prisma.codeReview.count({ where: { taskId, reviewerId: 'auto-review' } });
      if (earlier >= Math.max(1, task.currentIteration)) {
        log.debug('This run was reviewed already', { taskId });
        return false;
      }

      const decision = this.getReviewDecision(task, executedByModel || null);
      if (!decision.shouldReview && earlier > 0 && this.isEnabled() && task.status === 'completed') {
        // A repaired task is always looked at again
        Object.assign(decision, { shouldReview: true, reviewer: 'haiku', reason: 'Second review, after a repair' });
      }
      if (!decision.shouldReview || !decision.reviewer) {
        log.debug('Skipping review', { taskId, reason: decision.reason });
        return false;
      }

      log.info('Starting review', { taskId, reason: decision.reason });
      const result = await this.review(task, CLAUDE_MODELS[decision.reviewer], 'auto-review', failedCheck);
      if (!result) return false;

      const failed = !!failedCheck || this.checkReviewFailed(result);
      const requeued = failed && (await this.handleReviewFailure(task, result, executedByModel || null, earlier, failedCheck));

      this.io.emit('code_review_completed', {
        type: 'code_review_completed',
        payload: {
          taskId,
          reviewer: decision.reviewer,
          qualityScore: result.qualityScore,
          approved: !failed,
          findingsCount: result.findings.length,
          hasSyntaxErrors: result.hasSyntaxErrors,
        },
        timestamp: new Date(),
      });

      log.info('Review completed', { taskId, reviewer: decision.reviewer, score: result.qualityScore, passed: !failed, requeued });
      return requeued;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log.error('Error reviewing task', { taskId, error: message });
      // Otherwise a wrong key looks like a task that needs no review
      this.io.emit('alert', {
        type: 'system',
        severity: 'warning',
        title: 'Task not reviewed',
        message: message.slice(0, 200),
        taskId,
        createdAt: new Date(),
      });
      return false;
    } finally {
      this.reviewing.delete(taskId);
    }
  }

  /**
   * Review of one subtask of a mission. The mission decides what to do with it.
   */
  async triggerSentinelReview(taskId: string): Promise<{
    passed: boolean;
    score: number;
    summary: string;
    findings: CodeReviewFinding[];
  } | null> {
    if (!SENTINEL_REVIEW_ENABLED || !isClaudeEnabled()) return null;

    try {
      const task = await this.prisma.task.findUnique({ where: { id: taskId } });
      if (!task || task.status !== 'completed') return null;

      const result = await this.review(task, SENTINEL_REVIEW_MODEL, 'sentinel-review');
      if (!result) return null;

      const passed = !this.checkReviewFailed(result);
      this.io.emit('sentinel_review_completed', {
        type: 'sentinel_review_completed',
        payload: { taskId, score: result.qualityScore, passed, summary: result.summary, findingsCount: result.findings.length },
        timestamp: new Date(),
      });
      log.info('Sentinel review completed', { taskId, score: result.qualityScore, passed });
      return { passed, score: result.qualityScore, summary: result.summary, findings: result.findings };
    } catch (error) {
      log.error('Sentinel review error', { taskId, error: error instanceof Error ? error.message : String(error) });
      return null;
    }
  }

  /**
   * Ask Claude about the files of a task and store the answer
   */
  private async review(task: Task, model: string, reviewerId: string, failedCheck?: string): Promise<CodeReviewResult | null> {
    const code = await readTaskCode(this.prisma, task.id);
    if (!code) {
      log.info('No code found for task', { taskId: task.id });
      return null;
    }

    const check = failedCheck
      ? `\n\nThe task's own check failed. Find out why:\n<check>\n${failedCheck}\n</check>`
      : task.validationCommand ? "\n\nThe task's own check passed." : '';
    const { answer, ...usage } = await askClaude({
      model,
      system: REVIEW_SYSTEM,
      prompt: `<task>\n${task.title}\n\n${task.description ?? ''}\n</task>\n\n${code}${check}`,
      format: Review,
      effort: 'high',
    });
    const result: CodeReviewResult = { ...answer, qualityScore: Math.min(10, Math.max(0, answer.qualityScore)), ...usage };

    await this.prisma.codeReview.create({
      data: {
        taskId: task.id,
        reviewerId,
        reviewerModel: model,
        initialComplexity: task.complexity || 5,
        findings: result.findings,
        summary: result.summary,
        codeQualityScore: result.qualityScore,
        status: failedCheck || this.checkReviewFailed(result) ? 'needs_fixes' : 'approved',
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        totalCost: result.costUSD,
      },
    });
    return result;
  }

  /**
   * Check if review failed based on criteria
   */
  private checkReviewFailed(result: CodeReviewResult): boolean {
    // Quality score below threshold
    if (result.qualityScore < REVIEW_QUALITY_THRESHOLD) {
      return true;
    }

    // Any critical severity finding
    const hasCritical = result.findings.some(f => f.severity === 'critical');
    if (hasCritical) {
      return true;
    }

    // Syntax errors detected
    if (result.hasSyntaxErrors) {
      return true;
    }

    return false;
  }

  /**
   * Send a task back with the findings, or hand it to a person.
   * @returns true when it is in the queue again
   */
  private async handleReviewFailure(
    task: Task,
    review: CodeReviewResult,
    executedByModel: string | null,
    earlierReviews: number,
    failedCheck?: string,
  ): Promise<boolean> {
    const nextTier = this.getEscalationTier(executedByModel, earlierReviews);
    log.info('Review failed, escalating', { taskId: task.id, from: executedByModel || 'unknown', to: nextTier });

    const critical = review.findings.filter((f) => f.severity === 'critical');
    const reviewContext: ReviewContext = {
      qualityScore: review.qualityScore,
      summary: review.summary,
      findings: review.findings,
      failedCheck,
    };
    const result = {
      ...((task.result as object) || {}),
      reviewFailed: true,
      reviewScore: review.qualityScore,
      reviewContext: reviewContext as unknown as Prisma.InputJsonObject,
    };

    const updated = await this.prisma.task.update({
      where: { id: task.id },
      data: nextTier === 'human'
        ? { status: 'failed', error: `Review: ${review.summary}`, result: { ...result, needsHumanReview: true } }
        : {
            status: 'pending',
            assignedAgentId: null,
            assignedAt: null,
            completedAt: null,
            // A task that was reported without being started is at 0; the repair is a second run
            currentIteration: Math.max(1, task.currentIteration),
            result: { ...result, previousModel: executedByModel, preferredModel: nextTier },
          },
    });
    this.io.emit('task_updated', { type: 'task_updated', payload: updated, timestamp: new Date() });

    if (nextTier === 'human') {
      this.io.emit('task_needs_human_review', {
        type: 'task_needs_human_review',
        payload: {
          taskId: task.id,
          reason: 'Review failed after escalation',
          reviewScore: review.qualityScore,
          criticalFindings: critical.length,
        },
        timestamp: new Date(),
      });
      return false;
    }

    // Publish to MCP for context sharing
    await mcpBridge.publishTaskUpdated(task.id, {
      status: 'pending',
      reviewFailed: true,
      preferredModel: nextTier,
      reviewContext: {
        qualityScore: review.qualityScore,
        criticalFindings: critical,
        suggestions: review.findings.map((f) => f.suggestion).filter(Boolean),
      },
    });
    return true;
  }

  /**
   * Get escalation tier based on current model
   */
  private getEscalationTier(currentModel: string | null, earlierReviews: number): 'ollama' | 'haiku' | 'human' {
    if (currentModel !== 'ollama' || earlierReviews >= MAX_FIXES) return 'human';
    return claudeOnlyReviews() ? 'ollama' : 'haiku';
  }

  /**
   * Enable/disable auto-review
   */
  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    log.info(`Auto-review ${enabled ? 'enabled' : 'disabled'}`);
  }

  /**
   * Check if service is enabled
   */
  isEnabled(): boolean {
    return this.enabled && isClaudeEnabled();
  }

  /**
   * Get review schedule status
   */
  getScheduleStatus(): {
    ollamaCounter: number;
    allTaskCounter: number;
    nextOllamaReview: number;
    nextOpusReview: number;
  } {
    return {
      ollamaCounter: this.ollamaTaskCounter,
      allTaskCounter: this.allTaskCounter,
      nextOllamaReview: OLLAMA_REVIEW_INTERVAL - (this.ollamaTaskCounter % OLLAMA_REVIEW_INTERVAL),
      nextOpusReview: OPUS_REVIEW_INTERVAL - (this.allTaskCounter % OPUS_REVIEW_INTERVAL),
    };
  }

  /**
   * Reset review counters (for testing)
   */
  resetCounters(): void {
    this.ollamaTaskCounter = 0;
    this.allTaskCounter = 0;
    this.saveCountersToRedis().catch(() => {});
  }
}
