/**
 * The war room without a server: open the app with ?demo in the address.
 * Tasks, code and results are those of the real benchmark run of 5 February
 * 2026 (qwen2.5-coder:7b). Two coders share the work and the clock runs faster
 * than it did that day.
 */
import type { Agent, Task } from '@abcc/shared';
import { useUIStore } from '../../../store/uiState';
import run from './run-2026-02-05.json';

const MODEL = 'qwen2.5-coder:7b';

const agent = (id: string, type: 'coder' | 'qa', name: string): Agent =>
  ({ id, type, name, agentTypeId: type, status: 'idle', currentTaskId: null, config: {}, stats: { tasksCompleted: 0, tasksFailed: 0, successRate: 0 }, createdAt: new Date(), updatedAt: new Date() }) as unknown as Agent;

const title = (name: string) => name.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

/** Starts the replay; the answer stops it */
export function startDemo(speed = 1): () => void {
  const store = useUIStore.getState();
  const start = Date.now();
  const tasks = run.tasks.map((t, i) => {
    const over = i < 9;
    return {
      id: `demo-${i}`, title: title(t.name), description: t.order, taskType: 'code', requiredAgent: 'coder',
      status: over ? (t.passed ? 'completed' : 'failed') : 'pending', priority: 5, complexity: t.level,
      maxIterations: 5, currentIteration: 0, assignedAgentId: over ? 'coder-01' : null, assignedAt: over ? new Date(start - t.seconds * 1000) : null,
      lockedFiles: [], createdAt: new Date(start - 1e6 + i * 1000), updatedAt: new Date(start), completedAt: over ? new Date(start) : null,
    } as unknown as Task;
  });
  store.setAgents([agent('coder-01', 'coder', 'Coder 1'), agent('coder-02', 'coder', 'Coder 2'), agent('qa-01', 'qa', 'QA'), agent('cto-01', 'qa', 'CTO')]);
  store.setTasks(tasks);
  store.setLoading('tasks', false);
  store.setLoading('agents', false);

  const timers = new Set<ReturnType<typeof setTimeout>>();
  const later = (seconds: number, run: () => void) => {
    const t = setTimeout(() => {
      timers.delete(t);
      run();
    }, (seconds * 1000) / speed);
    timers.add(t);
  };
  const change = (id: string, change: Partial<Task>) => {
    const s = useUIStore.getState();
    const task = s.tasks.find((t) => t.id === id);
    if (task) s.updateTask({ ...task, ...change, updatedAt: new Date() });
  };
  let next = 9;
  const work = (coder: string) => {
    const i = next++;
    const t = run.tasks[i];
    if (!t) return;
    const id = `demo-${i}`;
    const think = 3 + Math.min(6, t.seconds / 12);
    const write = Math.min(14, Math.max(3, t.code.length / 45));
    change(id, { status: 'assigned', assignedAgentId: coder, assignedAt: new Date() });
    later(1.6, () => change(id, { status: 'in_progress' }));
    later(1.6 + think, () =>
      useUIStore.getState().appendExecutionLog({
        id: `demo-log-${i}`, taskId: id, agentId: coder, step: 1, timestamp: new Date().toISOString(), action: 'file_write',
        actionInput: { path: `tasks/c${t.level}_${t.name}.py`, content: t.code }, observation: 'written', isLoop: false, modelUsed: MODEL,
      }),
    );
    later(1.6 + think + write, () => useUIStore.getState().setValidationStatus(id, { status: 'validating' }));
    later(3.4 + think + write, () => {
      useUIStore.getState().setValidationStatus(id, { status: t.passed ? 'passed' : 'failed' });
      change(id, { status: t.passed ? 'completed' : 'failed', completedAt: new Date() });
    });
    later(6.4 + think + write, () => work(coder));
  };
  later(3, () => work('coder-01'));
  later(9, () => work('coder-02'));
  return () => {
    for (const t of timers) clearTimeout(t);
    timers.clear();
  };
}
