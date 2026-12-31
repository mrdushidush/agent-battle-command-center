/**
 * Dual Complexity Assessment Service
 *
 * The router counts keywords and misses what a task means ("LRU cache" gets
 * 1.5). A model reads it too: the local one with LM Studio, otherwise Haiku.
 */

import { z } from 'zod';
import { CLAUDE_MODELS, askClaude, claudeOnlyReviews, isClaudeEnabled } from './claude.js';
import { askLocal } from './localModel.js';
import { createLogger } from '../logger.js';

const log = createLogger('ComplexityAssessor');

const Assessment = z.object({
  complexity: z.number().describe('1 to 10'),
  reasoning: z.string().describe('One or two sentences'),
});

interface DualAssessment {
  complexity: number;          // The final score used for routing
  complexitySource: 'router' | 'dual';  // How the score was determined
  complexityReasoning: string; // Explanation of the score
}

async function askModel(title: string, description: string): Promise<z.infer<typeof Assessment> | null> {
  const local = claudeOnlyReviews();
  if (!local && !isClaudeEnabled()) return null;

  const prompt = `You are a task complexity assessor for a coding agent system.

Assess the complexity of this programming task on a scale of 1-10:
- 1-3: Simple (single function, basic logic, no dependencies)
- 4-5: Medium (multiple functions, some validation, basic tests)
- 6-7: Moderate (multiple files, external APIs, error handling)
- 8-9: Complex (architecture design, multiple systems, advanced patterns)
- 10: Very Complex (distributed systems, complex algorithms, extensive testing)

Task Title: ${title}

Task Description:
${description}`;

  try {
    const answer = local
      ? await askLocal(prompt, Assessment)
      : (await askClaude({ model: CLAUDE_MODELS.haiku, prompt, format: Assessment, effort: 'low' })).answer;
    return { ...answer, complexity: Math.max(1, Math.min(10, answer.complexity)) };
  } catch (error) {
    log.error('Assessment by a model failed', { local, error: error instanceof Error ? error.message : String(error) });
    return null;
  }
}

/**
 * Combine the router's score with the model's
 */
export async function getDualComplexityAssessment(
  title: string,
  description: string,
  routerComplexity: number
): Promise<DualAssessment> {
  const model = await askModel(title, description);
  if (!model) {
    return {
      complexity: routerComplexity,
      complexitySource: 'router',
      complexityReasoning: 'No assessment by a model, using the router complexity',
    };
  }

  // Much higher: the model sees something the keywords miss, so it wins.
  // Much lower: lean towards the router. Close: the average.
  const diff = model.complexity - routerComplexity;
  const weight = diff >= 2 ? 1 : diff <= -2 ? 0.4 : 0.5;
  const complexity = routerComplexity * (1 - weight) + model.complexity * weight;
  return {
    complexity: Math.round(complexity * 10) / 10, // Round to 1 decimal
    complexitySource: 'dual',
    complexityReasoning: `Router: ${routerComplexity}, ${claudeOnlyReviews() ? 'local model' : 'Haiku'}: ${model.complexity}. ${model.reasoning}`,
  };
}
