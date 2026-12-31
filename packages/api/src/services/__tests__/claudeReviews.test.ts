import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';

// With LM Studio the local model does the work and Claude only checks it.
// Both servers are a fake fetch, so the tests see the requests as they are sent.

const before = { ...process.env };
const realFetch = globalThis.fetch;
process.env.LMSTUDIO_URL = 'http://lmstudio.test/v1';
process.env.ANTHROPIC_API_KEY = 'test-key';
delete process.env.OLLAMA_REVIEW_INTERVAL;
delete process.env.REVIEW_QUALITY_THRESHOLD;
delete process.env.REMOTE_OLLAMA_URL;

const { CodeReviewService, readTaskCode } = await import('../codeReviewService.js');
const { taskPrompt } = await import('../taskPrompt.js');
const { TaskRouter } = await import('../taskRouter.js');
const { modelForTier } = await import('../modelResolver.js');
const { budgetService } = await import('../budgetService.js');

const GOOD = { qualityScore: 9, hasSyntaxErrors: false, summary: 'Correct.', findings: [] };
const BAD = {
  qualityScore: 3,
  hasSyntaxErrors: false,
  summary: 'An empty list crashes it.',
  findings: [
    { severity: 'critical', category: 'bug', location: 'mean()', description: 'mean([]) divides by zero', suggestion: 'Return 0' },
    { severity: 'low', category: 'style', location: 'mean()', description: 'a name is short', suggestion: '' },
  ],
};

let workspace: string;
let requests: Array<{ url: string; body: any }>;
let answers: unknown[];
let stopReason: string;

beforeAll(async () => {
  workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'abcc-review-'));
  process.env.WORKSPACE_PATH = workspace;
  await fs.mkdir(path.join(workspace, 'tasks'));
});

afterAll(async () => {
  globalThis.fetch = realFetch;
  process.env = { ...before };
  await fs.rm(workspace, { recursive: true, force: true });
});

beforeEach(() => {
  requests = [];
  answers = [];
  stopReason = 'end_turn';
  budgetService.resetDaily();
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    requests.push({ url: String(url), body });
    const text = JSON.stringify(answers.shift());
    const reply = String(url).startsWith('http://lmstudio.test')
      ? { choices: [{ message: { content: text } }] }
      : {
          id: 'm', type: 'message', role: 'assistant', model: body.model, stop_reason: stopReason, stop_sequence: null,
          content: [{ type: 'thinking', thinking: '', signature: 'x' }, { type: 'text', text }],
          usage: { input_tokens: 1_000, output_tokens: 100 },
        };
    return new Response(JSON.stringify(reply), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
});

afterEach(() => {
  jest.restoreAllMocks();
});

/** One task in a database that is not there */
function setUp(task: Record<string, unknown> = {}, logs: unknown[] = [{ actionInput: { path: 'tasks/mean.py', content: 'old' } }]) {
  const row: Record<string, any> = {
    id: 't1', title: 'Mean', description: 'Write mean(numbers)', taskType: 'code', status: 'completed',
    complexity: 3, currentIteration: 1, result: { output: 'done' }, validationCommand: 'python -c "1"', ...task,
  };
  const reviews: any[] = [];
  const events: string[] = [];
  const prisma = {
    task: {
      findUnique: async () => ({ ...row }),
      update: async ({ data }: any) => Object.assign(row, data),
    },
    codeReview: {
      count: async () => reviews.length,
      create: async ({ data }: any) => reviews.push(data),
    },
    executionLog: { findMany: async () => logs },
  };
  const service = new CodeReviewService(prisma as never, { emit: (name: string) => events.push(name) } as never);
  return { row, reviews, events, prisma, service };
}

describe('the review of a finished task', () => {
  beforeEach(() => fs.writeFile(path.join(workspace, 'tasks/mean.py'), 'the corrected file'));

  it('asks Haiku about the files as they are now, for every task', async () => {
    const { service, reviews, row } = setUp();
    answers = [GOOD];
    expect(await service.triggerReview('t1', 'ollama')).toBe(false);

    const { url, body } = requests[0];
    expect(url).toContain('api.anthropic.com');
    expect(body.model).toBe('claude-haiku-5-5');
    expect(body.output_config.effort).toBe('high');
    expect(body.output_config.format.type).toBe('json_schema');
    expect(body.messages[0].content).toContain('the corrected file');
    expect(body.messages[0].content).not.toContain('old');
    // The API refuses these
    for (const field of ['temperature', 'top_p', 'top_k', 'tool_choice']) expect(body).not.toHaveProperty(field);

    expect(reviews[0]).toMatchObject({ status: 'approved', codeQualityScore: 9, reviewerModel: 'claude-haiku-5-5' });
    expect(reviews[0].totalCost).toBeCloseTo(0.00015, 6); // 1,000 in, 100 out
    expect(budgetService.getStatus().dailySpentCents).toBeCloseTo(0.015, 4);
    expect(row.status).toBe('completed');
  });

  it('sends a bad result back once, then to a person', async () => {
    const { service, row, reviews, events } = setUp();
    answers = [BAD, BAD];
    expect(await service.triggerReview('t1', 'ollama')).toBe(true);
    expect(row).toMatchObject({ status: 'pending', assignedAgentId: null });

    const prompt = taskPrompt(row as never);
    expect(prompt).toContain('Write mean(numbers)');
    expect(prompt).toContain('mean([]) divides by zero Fix: Return 0');
    expect(prompt).not.toContain('a name is short');

    // The local model had its second try
    Object.assign(row, { status: 'completed', currentIteration: 2, result: { output: 'done again' } });
    expect(await service.triggerReview('t1', 'ollama')).toBe(false);
    expect(row).toMatchObject({ status: 'failed', error: 'Review: An empty list crashes it.' });
    expect(row.result.needsHumanReview).toBe(true);
    expect(events).toContain('task_needs_human_review');
    expect(reviews).toHaveLength(2);
  });

  it('reviews the repair of a task that was never started', async () => {
    const { service, row, reviews } = setUp({ currentIteration: 0 });
    answers = [BAD, GOOD];
    expect(await service.triggerReview('t1', 'ollama')).toBe(true);
    Object.assign(row, { status: 'completed', currentIteration: row.currentIteration + 1 });
    await service.triggerReview('t1', 'ollama');
    expect(reviews.map((r) => r.status)).toEqual(['needs_fixes', 'approved']);
  });

  it('sends a task back when its own check failed, with what the check said', async () => {
    const { service, row, reviews } = setUp();
    answers = [GOOD];
    expect(await service.triggerReview('t1', 'ollama', 'AssertionError: 2 != 3')).toBe(true);
    expect(requests[0].body.messages[0].content).toContain('AssertionError: 2 != 3');
    expect(taskPrompt(row as never)).toContain('AssertionError: 2 != 3');
    expect(reviews[0].status).toBe('needs_fixes');
  });

  it('looks once at a run that is reported twice', async () => {
    const { service, reviews } = setUp();
    answers = [GOOD, GOOD, GOOD];
    await Promise.all([service.triggerReview('t1', 'ollama'), service.triggerReview('t1', 'ollama')]);
    await service.triggerReview('t1', 'ollama');
    expect(reviews).toHaveLength(1);
    expect(requests).toHaveLength(1);
  });

  it('leaves the task alone when Claude gives no usable answer', async () => {
    const { service, reviews, row, events } = setUp();
    answers = [GOOD];
    stopReason = 'refusal';
    expect(await service.triggerReview('t1', 'ollama')).toBe(false);
    expect(reviews).toHaveLength(0);
    expect(row.status).toBe('completed');
    expect(events).toEqual(['alert']);
    expect(budgetService.getStatus().dailySpentCents).toBeGreaterThan(0); // paid for anyway
  });

  it('stays quiet without a key, also after it was switched on', async () => {
    const { service, events } = setUp();
    delete process.env.ANTHROPIC_API_KEY;
    service.setEnabled(true); // the app does this at startup
    expect(await service.triggerReview('t1', 'ollama')).toBe(false);
    process.env.ANTHROPIC_API_KEY = 'test-key';
    expect(requests).toHaveLength(0);
    expect(events).toEqual([]);
  });

  it('asks nothing when the budget is used up', async () => {
    const { service, reviews } = setUp();
    jest.spyOn(budgetService, 'isClaudeBlocked').mockReturnValue(true);
    await service.triggerReview('t1', 'ollama');
    expect(requests).toHaveLength(0);
    expect(reviews).toHaveLength(0);
  });

  it('reads files in the workspace only', async () => {
    const outside = path.join(workspace, '..', `${path.basename(workspace)}-secret.txt`);
    await fs.writeFile(outside, 'a secret');
    const logs = [
      { actionInput: { path: `../${path.basename(outside)}`, content: 'from the log' } },
      { actionInput: { path: 'tasks/mean.py' } }, // only edited
    ];
    const code = await readTaskCode(setUp({}, logs).prisma as never, 't1');
    await fs.rm(outside);
    expect(code).toContain('from the log');
    expect(code).toContain('the corrected file');
    expect(code).not.toContain('a secret');
  });
});

describe('routing when Claude only reviews', () => {
  const agent = (name: string) => ({ id: `${name}-01`, name, status: 'idle', agentType: { name } });
  const route = (task: Record<string, unknown>, idle: string[]) => {
    const { prisma } = setUp({ status: 'pending', ...task });
    const db = { ...prisma, agent: { findMany: async () => idle.map(agent), findFirst: async () => agent('coder') } };
    return new TaskRouter(db as never).routeTask('t1');
  };

  it('asks the local model how hard a task is', async () => {
    answers = [{ complexity: 9, reasoning: 'Needs a linked list.' }];
    const decision = await route({}, ['coder', 'qa', 'cto']);
    expect(requests).toHaveLength(1);
    expect(requests[0].url).toBe('http://lmstudio.test/v1/chat/completions');
    expect(requests[0].body).toMatchObject({ reasoning_effort: 'none', response_format: { type: 'json_schema' } });
    expect(decision).toMatchObject({ agentId: 'coder-01', modelTier: 'ollama', complexity: 9, estimatedCost: 0 });
  });

  it('keeps every kind of task on the local model', async () => {
    const hardest = { complexity: 10, reasoning: 'A whole system.' };
    const cases: Array<[Record<string, unknown>, string[], string]> = [
      [{}, ['coder', 'qa', 'cto'], 'coder-01'],
      [{}, ['qa', 'cto'], 'qa-01'], // the coder is busy
      [{ requiredAgent: 'cto' }, ['coder', 'qa', 'cto'], 'cto-01'],
      [{ requiredAgent: 'qa' }, ['coder', 'qa', 'cto'], 'qa-01'],
      [{}, [], 'coder-01'], // everyone is busy
    ];
    for (const [task, idle, agentId] of cases) {
      answers = [hardest];
      const decision = await route(task, idle);
      expect(decision).toMatchObject({ agentId, modelTier: 'ollama', estimatedCost: 0 });
      expect(modelForTier(decision.modelTier, decision.complexity).model).toBe('lm_studio/qwen3.6-35b-a3b-mtp@iq3_s');
    }
    expect(requests.every((r) => r.url.startsWith('http://lmstudio.test'))).toBe(true);
  });

  it('uses its own estimate when the local model does not answer', async () => {
    globalThis.fetch = (async () => { throw new Error('connection refused'); }) as typeof fetch;
    expect(await route({}, ['coder'])).toMatchObject({ agentId: 'coder-01', complexitySource: 'router' });
  });
});
