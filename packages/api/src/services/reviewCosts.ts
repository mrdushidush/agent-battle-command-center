/**
 * What the reviews used. They are not steps of an agent, so the execution log
 * does not have them: task reviews are in code_reviews, the review of a whole
 * mission is in its reviewResult.
 */

import type { PrismaClient } from '@prisma/client';

export interface ReviewCall {
  modelUsed: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  at: Date;
}

export async function findReviewCalls(prisma: PrismaClient): Promise<ReviewCall[]> {
  const [reviews, missions] = await Promise.all([
    prisma.codeReview.findMany({ select: { reviewerModel: true, inputTokens: true, outputTokens: true, createdAt: true } }),
    prisma.mission.findMany({ select: { reviewResult: true, updatedAt: true } }),
  ]);
  const calls: ReviewCall[] = reviews.map((r) => ({
    modelUsed: r.reviewerModel, inputTokens: r.inputTokens, outputTokens: r.outputTokens, at: r.createdAt,
  }));
  for (const { reviewResult, updatedAt } of missions) {
    const usage = (reviewResult as { usage?: { model: string; input_tokens: number; output_tokens: number } } | null)?.usage;
    if (usage) calls.push({ modelUsed: usage.model, inputTokens: usage.input_tokens, outputTokens: usage.output_tokens, at: updatedAt });
  }
  return calls;
}
