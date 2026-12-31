/**
 * What an agent is told to do. After a failed review that includes what the
 * reviewer found, so the second attempt repairs the first one.
 */

export interface ReviewContext {
  qualityScore: number;
  summary: string;
  findings: Array<{ severity: string; location?: string; description: string; suggestion?: string }>;
  /** Output of the task's own validation command, when it failed */
  failedCheck?: string;
}

export function taskPrompt(task: { title: string; description?: string | null; result?: unknown }): string {
  const work = task.description || task.title;
  const review = (task.result as { reviewContext?: ReviewContext } | null)?.reviewContext;
  if (!review) return work;

  const findings = review.findings
    .filter((f) => f.severity === 'critical' || f.severity === 'high')
    .concat(review.findings.filter((f) => f.severity === 'medium'))
    .map((f) => `- ${f.location ? `${f.location}: ` : ''}${f.description}${f.suggestion ? ` Fix: ${f.suggestion}` : ''}`);
  return [
    `This task was done once and did not pass the review. The files are still there. Read them first, repair what is listed below, and keep the rest. Then test again.`,
    `The task:\n${work}`,
    review.failedCheck && `The check that failed:\n${review.failedCheck}`,
    `The reviewer: ${review.summary}`,
    findings.length > 0 && findings.join('\n'),
  ].filter(Boolean).join('\n\n');
}
