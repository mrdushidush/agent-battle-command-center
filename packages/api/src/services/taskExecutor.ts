/**
 * Task Executor Service
 *
 * Handles task execution lifecycle:
 * - Starting task execution
 * - Handling task completion
 * - Handling task failure
 * - Aborting tasks
 *
 * Extracted from taskQueue.ts for better separation of concerns.
 */

import type { PrismaClient, Prisma } from '@prisma/client';
import type { Server as SocketIOServer } from 'socket.io';
import type { Task, Agent, AgentType } from '../types/index.js';
import { promises as fs } from 'fs';
import path from 'path';
import { TrainingDataService } from './trainingDataService.js';
import { calculateActualComplexity, categorizeError } from './complexityCalculator.js';
import { ResourcePoolService, getRemoteModelForComplexity } from './resourcePool.js';
import type { CodeReviewService } from './codeReviewService.js';
import { mcpBridge } from './mcpBridge.js';
import { OllamaOptimizer, getOllamaOptimizer } from './ollamaOptimizer.js';
import { TaskAssigner } from './taskAssigner.js';
import { TaskRouter } from './taskRouter.js';
import { ExecutorService } from './executor.js';
import { AutoRetryService } from './autoRetryService.js';
import { localModelFor } from './localModel.js';
import type { AsyncValidationService } from './asyncValidationService.js';
import { resolveModelOverride } from './modelResolver.js';
import { createLogger } from '../logger.js';

const log = createLogger('TaskExecutor');

export class TaskExecutor {
  private trainingDataService: TrainingDataService;
  private codeReviewService: CodeReviewService | null = null;
  private ollamaOptimizer: OllamaOptimizer;
  private taskAssigner: TaskAssigner;
  private autoRetryService: AutoRetryService | null = null;
  private asyncValidationService: AsyncValidationService | null = null;

  constructor(
    private prisma: PrismaClient,
    private io: SocketIOServer,
    codeReviewService?: CodeReviewService,
    asyncValidationService?: AsyncValidationService
  ) {
    this.trainingDataService = new TrainingDataService(prisma);
    this.codeReviewService = codeReviewService || null;
    this.ollamaOptimizer = getOllamaOptimizer(io);
    this.taskAssigner = new TaskAssigner(prisma, io);
    this.asyncValidationService = asyncValidationService || null;

    // Only enable sync auto-retry if async validation is NOT active
    if (process.env.AUTO_RETRY_ENABLED !== 'false' && !asyncValidationService) {
      this.autoRetryService = new AutoRetryService(prisma, io);
    }
  }

  /**
   * Handle task start - update status and create execution record
   */
  async handleTaskStart(taskId: string): Promise<void> {
    const task = await this.prisma.task.update({
      where: { id: taskId },
      data: {
        status: 'in_progress',
        currentIteration: { increment: 1 },
      },
    });

    // Create execution record
    await this.prisma.taskExecution.create({
      data: {
        taskId,
        agentId: task.assignedAgentId!,
        iteration: task.currentIteration,
        status: 'started',
      },
    });

    this.emitTaskUpdate(task as unknown as Task);

    // Publish to MCP Gateway
    await mcpBridge.publishTaskUpdated(taskId, { status: 'in_progress', iteration: task.currentIteration });
  }

  /**
   * Handle successful task completion
   */
  async handleTaskCompletion(taskId: string, result: Record<string, unknown>): Promise<void> {
    const task = await this.prisma.task.findUnique({
      where: { id: taskId },
    });

    if (!task) {
      throw new Error(`Task ${taskId} not found`);
    }

    // The late answer of an execution that was stopped
    if (task.status === 'aborted') {
      log.info('Ignoring the result of a stopped task', { taskId });
      return;
    }

    // === SAFETY NET: Validate test results from agent output ===
    if (result.output && typeof result.output === 'string') {
      try {
        const agentOutput = JSON.parse(result.output as string);
        if (this.detectTestFailures(agentOutput)) {
          log.warn('Task reported success but has test failures - redirecting to failure handler', { taskId });
          const failureReason = agentOutput.failure_reason
            || agentOutput.test_results
            || 'Tests failed but task was reported as successful';
          await this.handleTaskFailure(taskId, failureReason);
          return;
        }
      } catch {
        // If output isn't valid JSON, skip validation
      }
    }

    // === SYNC AUTO-RETRY (legacy path, only when asyncValidationService is NOT active) ===
    if (this.autoRetryService) {
      const retryResult = await this.autoRetryService.validateAndRetry(taskId, result);
      if (!retryResult.validated) {
        log.warn('Auto-retry exhausted for task', { taskId, finalError: retryResult.finalError });
        await this.handleTaskFailure(taskId, `Auto-retry failed: ${retryResult.finalError}`);
        return;
      }
      if (retryResult.executionResult) {
        result = retryResult.executionResult; // Use retried result
      }
      if (retryResult.phase !== 'skipped') {
        log.info('Task validated', { taskId, phase: retryResult.phase, retries: retryResult.attempts });
      }
    }

    // Release file locks (moved before async validation so agent is freed immediately)
    await this.taskAssigner.releaseFileLocks(taskId);

    // Capture resource type before releasing (for rest delay optimization)
    const resourcePool = ResourcePoolService.getInstance();
    const taskResourceType = resourcePool.getTaskResource(taskId);

    // Release resource pool slot
    resourcePool.release(taskId);

    // Save output to workspace file
    if (result.output) {
      await this.saveTaskOutput(task, taskId, result.output as string);
    }

    // Get execution logs to calculate actual complexity
    const logs = await this.prisma.executionLog.findMany({
      where: { taskId },
      orderBy: { step: 'asc' },
    });

    // Calculate actual complexity based on execution (post-hoc assessment)
    const calculatedComplexity = calculateActualComplexity(task, logs);

    // Update task - update complexity to reflect actual execution difficulty
    const updatedTask = await this.prisma.task.update({
      where: { id: taskId },
      data: {
        status: 'completed',
        result: result as Prisma.InputJsonValue,
        completedAt: new Date(),
        complexity: calculatedComplexity,
        complexitySource: 'actual',
      },
    });

    // Update agent stats and status (only if task was assigned to an agent)
    if (task.assignedAgentId) {
      await this.updateAgentOnCompletion(task.assignedAgentId, task.complexity || 5, taskResourceType || undefined);
    }

    // Update execution record
    await this.prisma.taskExecution.updateMany({
      where: {
        taskId,
        status: 'started',
      },
      data: {
        status: 'completed',
        output: result as Prisma.InputJsonValue,
        completedAt: new Date(),
      },
    });

    // Capture training data (async, non-blocking)
    if (task.assignedAgentId) {
      this.captureTrainingData(taskId, task.assignedAgentId, result, true).catch((error) => {
        log.error('Failed to capture training data', { error: String(error) });
      });
    }

    // Trigger auto code review (async, non-blocking)
    this.triggerCodeReview(taskId, task.complexity || 5);

    this.emitTaskUpdate(updatedTask as unknown as Task);

    // Publish to MCP Gateway (async, non-blocking)
    mcpBridge.publishTaskCompleted(taskId, result).catch((error) => {
      log.error('Failed to publish task completion to MCP', { error: String(error) });
    });

    // === ASYNC VALIDATION (fire-and-forget, non-blocking) ===
    // Runs after agent is fully released; results collected via /api/validation endpoints
    if (this.asyncValidationService) {
      this.asyncValidationService.validateInBackground(taskId);
    }
  }

  /**
   * Handle task failure - retry or abort
   */
  async handleTaskFailure(taskId: string, error: string): Promise<void> {
    const task = await this.prisma.task.findUnique({
      where: { id: taskId },
    });

    if (!task) {
      throw new Error(`Task ${taskId} not found`);
    }

    // The late answer of an execution that was stopped
    if (task.status === 'aborted') {
      log.info('Ignoring the result of a stopped task', { taskId });
      return;
    }

    // Update execution record
    await this.prisma.taskExecution.updateMany({
      where: {
        taskId,
        status: 'started',
      },
      data: {
        status: 'failed',
        error,
        completedAt: new Date(),
      },
    });

    // Capture training data for failed execution (max iterations only)
    if (task.currentIteration >= task.maxIterations && task.assignedAgentId) {
      this.captureTrainingData(taskId, task.assignedAgentId, { error }, false).catch((err) => {
        log.error('Failed to capture training data', { error: String(err) });
      });
    }

    if (task.currentIteration < task.maxIterations) {
      // Retry: release everything this attempt held, then return the task to the
      // pending queue. Nothing polls 'assigned' - autoAssignNextTask selects on
      // status 'pending' - so leaving the task assigned held the agent, the
      // resource-pool slot and the file locks until a human hit reset, and the
      // retry never actually happened. currentIteration is deliberately kept so
      // the next attempt still counts towards maxIterations.
      await this.taskAssigner.releaseFileLocks(taskId);

      const resourcePool = ResourcePoolService.getInstance();
      const retryResourceType = resourcePool.getTaskResource(taskId);
      resourcePool.release(taskId);

      const updatedTask = await this.prisma.task.update({
        where: { id: taskId },
        data: {
          status: 'pending',
          assignedAgentId: null,
          assignedAt: null,
          error,
        },
      });

      this.emitTaskUpdate(updatedTask as unknown as Task);

      // Frees the agent and triggers auto-assign, which picks the task back up.
      // Must run after the task is pending or auto-assign cannot see it.
      if (task.assignedAgentId) {
        await this.updateAgentOnFailure(task.assignedAgentId, task.complexity || 5, retryResourceType || undefined);
      }
    } else {
      // Max iterations reached: mark as failed
      await this.abortTask(taskId, error);
    }
  }

  /**
   * Abort a task - release resources and mark as aborted
   */
  async abortTask(taskId: string, error?: string): Promise<void> {
    const task = await this.prisma.task.findUnique({
      where: { id: taskId },
    });

    if (!task) {
      throw new Error(`Task ${taskId} not found`);
    }

    // The model works on until it is told to stop. Not awaited: it never throws.
    void new ExecutorService().abortExecution(taskId);

    await this.prisma.taskExecution.updateMany({
      where: { taskId, status: 'started' },
      data: { status: 'failed', error, completedAt: new Date() },
    });

    // Release file locks
    await this.taskAssigner.releaseFileLocks(taskId);

    // Capture resource type before releasing (for rest delay optimization)
    const resourcePool = ResourcePoolService.getInstance();
    const abortResourceType = resourcePool.getTaskResource(taskId);

    // Release resource pool slot
    resourcePool.release(taskId);

    // Get execution logs to calculate actual complexity and categorize error
    const logs = await this.prisma.executionLog.findMany({
      where: { taskId },
      orderBy: { step: 'asc' },
    });

    const calculatedComplexity = calculateActualComplexity(task, logs);
    const errorCategory = categorizeError(task, logs);

    // Update task - update complexity to reflect actual execution difficulty
    const updatedTask = await this.prisma.task.update({
      where: { id: taskId },
      data: {
        status: 'aborted',
        error: error || 'Max iterations reached',
        complexity: calculatedComplexity,
        complexitySource: 'actual',
        errorCategory,
      },
    });

    // Update agent on failure
    if (task.assignedAgentId) {
      await this.updateAgentOnFailure(task.assignedAgentId, task.complexity || 5, abortResourceType || undefined);
    }

    this.emitTaskUpdate(updatedTask as unknown as Task);

    // Publish to MCP Gateway (async, non-blocking)
    mcpBridge.publishTaskFailed(taskId, error || 'Max iterations reached').catch((err) => {
      log.error('Failed to publish task failure to MCP', { error: String(err) });
    });

    // Emit alert
    this.io.emit('alert', {
      type: 'task_failed',
      severity: 'error',
      title: 'Task Failed',
      message: `Task "${task.title}" failed after ${task.currentIteration} iterations`,
      taskId,
      createdAt: new Date(),
    });
  }

  // ============================================
  // Private Helper Methods
  // ============================================

  /**
   * Save task output to workspace file
   */
  private async saveTaskOutput(
    task: { title: string },
    taskId: string,
    output: string
  ): Promise<void> {
    try {
      const workspacePath = process.env.WORKSPACE_PATH || '/app/workspace';
      const tasksPath = path.join(workspacePath, 'tasks');

      // Create a safe filename from task title
      const safeTitle = task.title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .substring(0, 50);

      const filename = `task-${taskId.substring(0, 8)}-${safeTitle}.txt`;
      const filepath = path.join(tasksPath, filename);

      // Prepare output content
      const content = [
        `Task: ${task.title}`,
        `ID: ${taskId}`,
        `Completed: ${new Date().toISOString()}`,
        ``,
        `Output:`,
        `--------`,
        output,
      ].join('\n');

      await fs.writeFile(filepath, content, 'utf-8');
      log.info('Saved task output', { filename });
    } catch (error) {
      log.error('Failed to save task output', { error: String(error) });
      // Don't fail the task if file saving fails
    }
  }

  /**
   * Update agent stats and status on task completion
   */
  private async updateAgentOnCompletion(agentId: string, complexity: number, modelTier?: string): Promise<void> {
    const agent = await this.prisma.agent.findUnique({
      where: { id: agentId },
      include: { agentType: true },
    });

    if (!agent) return;

    const stats = agent.stats as Record<string, number>;

    // Ollama optimization: Add rest delay to prevent context pollution
    // Skip rest for remote Ollama tasks (powerful remote server doesn't need it)
    const isOllamaTask = this.ollamaOptimizer.isOllamaTask(complexity, agent.agentType.name, modelTier);

    if (isOllamaTask) {
      await this.ollamaOptimizer.applyRestDelay(agent.id, agent.name);
    }

    await this.prisma.agent.update({
      where: { id: agent.id },
      data: {
        status: 'idle',
        currentTaskId: null,
        stats: {
          ...stats,
          tasksCompleted: (stats.tasksCompleted || 0) + 1,
          successRate: this.calculateSuccessRate(stats.tasksCompleted + 1, stats.tasksFailed || 0),
        },
      },
    });

    const updatedAgent = await this.prisma.agent.findUnique({
      where: { id: agent.id },
      include: { agentType: true },
    });

    if (updatedAgent) {
      this.emitAgentUpdate(this.formatAgent(updatedAgent));
    }

    // Auto-assign next pending task (async, non-blocking)
    this.autoAssignNextTask(agentId).catch((error) => {
      log.error('Auto-assign after completion failed', { error: String(error) });
    });
  }

  /**
   * Update agent stats and status on task failure
   */
  private async updateAgentOnFailure(agentId: string, complexity: number, modelTier?: string): Promise<void> {
    const agent = await this.prisma.agent.findUnique({
      where: { id: agentId },
      include: { agentType: true },
    });

    if (!agent) return;

    const stats = agent.stats as Record<string, number>;

    // Ollama optimization: Add rest delay for failed Ollama tasks too
    // Skip rest for remote Ollama tasks
    const isOllamaTask = this.ollamaOptimizer.isOllamaTask(complexity, agent.agentType.name, modelTier);

    if (isOllamaTask) {
      await this.ollamaOptimizer.applyFailureRestDelay(agent.id, agent.name);
    }

    await this.prisma.agent.update({
      where: { id: agent.id },
      data: {
        status: 'idle',
        currentTaskId: null,
        stats: {
          ...stats,
          tasksFailed: (stats.tasksFailed || 0) + 1,
          successRate: this.calculateSuccessRate(stats.tasksCompleted || 0, stats.tasksFailed + 1),
        },
      },
    });

    const updatedAgent = await this.prisma.agent.findUnique({
      where: { id: agent.id },
      include: { agentType: true },
    });

    if (updatedAgent) {
      this.emitAgentUpdate(this.formatAgent(updatedAgent));
    }

    // Auto-assign next pending task (async, non-blocking)
    this.autoAssignNextTask(agentId).catch((error) => {
      log.error('Auto-assign after failure failed', { error: String(error) });
    });
  }

  /**
   * Trigger auto code review based on complexity
   */
  private triggerCodeReview(taskId: string, complexity: number): void {
    if (!this.codeReviewService) return;

    let executedByModel: string;
    if (complexity < 5) {
      executedByModel = 'ollama';
    } else if (complexity < 9) {
      executedByModel = 'haiku';
    } else {
      executedByModel = 'sonnet';
    }

    this.codeReviewService.triggerReview(taskId, executedByModel).catch((error) => {
      log.error('Failed to trigger code review', { error: String(error) });
    });
  }

  /**
   * Detect test failures in agent output JSON.
   * Returns true if tests were run and failed.
   * Returns false if no tests ran or all tests passed.
   */
  private detectTestFailures(agentOutput: Record<string, unknown>): boolean {
    // Check 1: success field is explicitly false
    if (agentOutput.success === false) {
      return true;
    }

    // Check 2: test_results string contains FAILURE indicator
    if (typeof agentOutput.test_results === 'string') {
      const tr = agentOutput.test_results.toUpperCase();
      if (tr.includes('FAILURE -') && (tr.includes('FAILED') || tr.includes('ERRORS'))) {
        return true;
      }
    }

    return false;
  }

  private calculateSuccessRate(completed: number, failed: number): number {
    const total = completed + failed;
    if (total === 0) return 0;
    return Math.round((completed / total) * 100) / 100;
  }

  private formatAgent(agent: {
    id: string;
    agentTypeId: string;
    name: string;
    status: string;
    currentTaskId: string | null;
    config: unknown;
    stats: unknown;
    createdAt: Date;
    updatedAt: Date;
    agentType: { name: string };
  }): Agent {
    return {
      id: agent.id,
      agentTypeId: agent.agentTypeId,
      type: agent.agentType.name as AgentType,
      name: agent.name,
      status: agent.status as Agent['status'],
      currentTaskId: agent.currentTaskId,
      config: agent.config as Agent['config'],
      stats: agent.stats as Agent['stats'],
      createdAt: agent.createdAt,
      updatedAt: agent.updatedAt,
    };
  }

  private emitTaskUpdate(task: Task): void {
    log.debug('Emitting task_updated', { taskId: task.id, status: task.status });
    this.io.emit('task_updated', { type: 'task_updated', payload: task, timestamp: new Date() });
  }

  private emitAgentUpdate(agent: Agent): void {
    this.io.emit('agent_status_changed', { type: 'agent_status_changed', payload: agent, timestamp: new Date() });
  }

  /**
   * Capture training data for completed task execution
   * Non-blocking - errors are logged but don't affect task completion
   */
  private async captureTrainingData(
    taskId: string,
    agentId: string,
    result: Record<string, unknown>,
    success: boolean
  ): Promise<void> {
    try {
      // Get task details
      const task = await this.prisma.task.findUnique({
        where: { id: taskId },
      });

      if (!task) {
        log.warn('Task not found - cannot capture training data', { taskId });
        return;
      }

      // Get agent details
      const agent = await this.prisma.agent.findUnique({
        where: { id: agentId },
        include: { agentType: true },
      });

      if (!agent) {
        log.warn('Agent not found - cannot capture training data', { agentId });
        return;
      }

      // Get execution logs
      const logs = await this.prisma.executionLog.findMany({
        where: { taskId },
        orderBy: { step: 'asc' },
      });

      // Get execution record for timing data
      const execution = await this.prisma.taskExecution.findFirst({
        where: {
          taskId,
          agentId,
          iteration: task.currentIteration,
        },
      });

      // Determine if Claude was used
      const usedClaude =
        agent.agentType.name === 'cto' ||
        (agent.config as Record<string, unknown>)?.alwaysUseClaude === true ||
        (agent.config as Record<string, unknown>)?.useClaude === true;

      // Calculate duration
      const durationMs = execution?.startedAt && execution?.completedAt
        ? execution.completedAt.getTime() - execution.startedAt.getTime()
        : undefined;

      // Capture to training dataset
      await this.trainingDataService.captureExecution({
        taskId,
        taskDescription: task.description || task.title,
        taskType: task.taskType,
        expectedOutput: undefined, // Could be added to task schema in future
        agentId,
        output: result,
        logs: logs.map((log) => ({
          step: log.step,
          thought: log.thought,
          action: log.action,
          actionInput: log.actionInput,
          observation: log.observation,
          durationMs: log.durationMs,
          isLoop: log.isLoop,
        })),
        success,
        tokens: undefined, // Could be tracked in future
        durationMs,
        usedClaude,
      });

      log.info('✅ Captured training data', { taskId: taskId.substring(0, 8), model: usedClaude ? 'Claude' : 'local' });
    } catch (error) {
      log.error('Failed to capture training data', { error: String(error) });
      // Don't throw - we don't want to break task completion
    }
  }

  /**
   * Auto-assign next pending task to an idle agent
   * Called after task completion/failure when agent becomes idle
   */
  async autoAssignNextTask(agentId: string): Promise<void> {
    try {
      // Get the agent that just became idle
      const agent = await this.prisma.agent.findUnique({
        where: { id: agentId },
        include: { agentType: true },
      });

      if (!agent || agent.status !== 'idle') {
        return; // Agent not found or not idle (might still be in rest)
      }

      // Get next pending task for this agent type
      const pendingTask = await this.prisma.task.findFirst({
        where: {
          status: 'pending',
          OR: [
            { requiredAgent: null },
            { requiredAgent: agent.agentType.name },
          ],
        },
        orderBy: [
          { priority: 'desc' },
          { createdAt: 'asc' },
        ],
      });

      if (!pendingTask) {
        log.info('📭 No pending tasks - staying idle', { agent: agent.name });
        return;
      }

      // Use TaskRouter to properly route and assign the task
      const taskRouter = new TaskRouter(this.prisma);
      const decision = await taskRouter.routeTask(pendingTask.id);

      // Check if agent has a model override
      const agentConfig = agent.config as Record<string, unknown>;
      const preferredModel = agentConfig?.preferredModel as string | undefined;
      const modelOverride = resolveModelOverride(preferredModel, decision.complexity || 0);

      // When agent has a model override, it accepts any task (bypass tier matching)
      // Otherwise, only auto-assign if the decision matches this agent type
      if (!modelOverride) {
        const agentMatchesDecision =
          (decision.modelTier === 'ollama' && agent.agentType.name === 'coder') ||
          (decision.modelTier === 'remote_ollama' && agent.agentType.name === 'coder') ||
          (decision.modelTier === 'haiku' && agent.agentType.name === 'qa') ||
          (decision.modelTier === 'sonnet' && agent.agentType.name === 'qa');

        if (!agentMatchesDecision) {
          log.info('⏭️ Task requires different tier - skipping', { taskId: pendingTask.id.substring(0, 8), requiredTier: decision.modelTier, agent: agent.name, agentType: agent.agentType.name });
          return;
        }
      }

      // Assign the task
      await this.taskAssigner.assignTask(pendingTask.id, agentId);

      log.info('🔄 Auto-assigned task', { taskTitle: pendingTask.title, agent: agent.name });

      // Emit notification for UI
      this.io.emit('alert', {
        type: 'info',
        title: 'Task Auto-Assigned',
        message: `${agent.name} picked up: ${pendingTask.title}`,
        timestamp: new Date(),
      });

      // Mark task as in progress and trigger execution
      await this.handleTaskStart(pendingTask.id);

      // Execute the task asynchronously
      const executor = new ExecutorService();
      const executeAsync = async () => {
        try {
          let useClaude: boolean;
          let execModel: string | undefined;
          let execEnv: Record<string, string> | undefined;

          if (modelOverride) {
            // Per-agent model override takes priority
            useClaude = modelOverride.useClaude;
            execModel = modelOverride.model;
            execEnv = modelOverride.env;
            log.info('🎯 Using model override', { agent: agent.name, preferredModel, resolvedModel: modelOverride.model });
          } else if (decision.modelTier === 'remote_ollama') {
            // Remote Ollama: use model map (complexity-based) and URL override
            useClaude = false;
            execModel = getRemoteModelForComplexity(decision.complexity || 7);
            execEnv = { OLLAMA_API_BASE: process.env.REMOTE_OLLAMA_URL || '' };
          } else if (decision.modelTier === 'ollama') {
            useClaude = false;
            execModel = localModelFor(decision.complexity || 0);
          } else {
            useClaude = true;
            execModel = undefined;
          }

          const result = await executor.executeTask({
            taskId: pendingTask.id,
            agentId: agentId,
            taskDescription: pendingTask.description || pendingTask.title,
            expectedOutput: `Successfully completed: ${pendingTask.title}`,
            useClaude,
            model: execModel,
            env: execEnv,
          });

          if (result.success) {
            await this.handleTaskCompletion(pendingTask.id, {
              output: result.output ?? '',
              metrics: result.metrics ?? {},
            });
          } else {
            await this.handleTaskFailure(pendingTask.id, result.error || 'Unknown error');
          }
        } catch (error) {
          log.error('Auto-execution error', { error: String(error) });
          await this.handleTaskFailure(
            pendingTask.id,
            error instanceof Error ? error.message : 'Unknown error'
          );
        }
      };

      // Fire and forget - execution happens in background
      executeAsync();

    } catch (error) {
      log.error('Auto-assign failed', { error: String(error) });
      // Don't throw - auto-assign is a nice-to-have, not critical
    }
  }
}
