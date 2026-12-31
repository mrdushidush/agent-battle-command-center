import { describe, expect, it, jest } from '@jest/globals';
import { ExecutionLogService } from '../executionLogService';

describe('ExecutionLogService.createLog', () => {
  it('stores the tokens and the model, which costs and budget are read from', async () => {
    const create = jest.fn(async (args: unknown) => args);
    const service = new ExecutionLogService({ executionLog: { create } } as never);
    await service.createLog({
      taskId: 't', agentId: 'coder-01', step: 1, action: 'file_write', actionInput: {}, observation: 'ok',
      inputTokens: 1200, outputTokens: 80, modelUsed: `lm_studio/${'x'.repeat(80)}`,
    });
    const { data } = create.mock.calls[0][0] as { data: Record<string, unknown> };
    expect(data).toMatchObject({ inputTokens: 1200, outputTokens: 80 });
    expect(data.modelUsed).toHaveLength(50);
  });
});
