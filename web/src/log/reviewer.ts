import type { Who } from './events';

export interface Claude {
  id: string;
  name: string;
  /** Dollars for a million tokens that it reads, and that it writes */
  input: number;
  output: number;
}

/** Who reads finished work, and who could. The Rust side is `overview` in `crates/abcc/src/reviewer.rs`. */
export interface Reviewers {
  who: Who;
  /** Which Claude, if it is Claude */
  model: string;
  grok: { installed: boolean; signed_in: boolean };
  claude: { signed_in: boolean; models: readonly Claude[] };
}

/** The name for the page, or null when nobody reads */
export function reviewerName(reviewers: Reviewers): string | null {
  if (reviewers.who === 'nobody') return null;
  return reviewers.who === 'grok' ? 'Grok' : (reviewers.claude.models.find((m) => m.id === reviewers.model)?.name ?? 'Claude');
}

/** What is missing before this one can read anything, or nothing */
export function missing({ grok, claude }: Reviewers, who: Who): string {
  if (who === 'grok') return !grok.installed ? 'The grok program is not on this computer.' : grok.signed_in ? '' : 'Nobody is signed in. In a terminal: grok login';
  if (who === 'claude' && !claude.signed_in) return 'Nobody is signed in to the API. In a terminal: ant auth login. Or set ANTHROPIC_API_KEY before you start ABCC.';
  return '';
}
