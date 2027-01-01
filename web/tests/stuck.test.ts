import { describe, expect, it } from 'vitest';
import { commandWords } from '../src/log/command';
import type { AttemptOutcome } from '../src/log/events';
import { endedWords, stuckWords } from '../src/log/stuck';

const uncertain = (why: string): AttemptOutcome => ({ outcome: 'uncertain', why: { why } });
const stuck = (ended: AttemptOutcome | null, more: object = {}) => stuckWords({ ended, tests: null, tries: 1, question: 'The structural rung refused this. Say which.', ...more });

describe('why a task is stuck', () => {
  it('says it in a sentence without a word of a programmer', () => {
    expect(stuck({ outcome: 'refused', rung: 'structural', detail: 'the attempt changed no file' })).toBe('The crew says it is done, but it has changed nothing.');
    expect(stuck({ outcome: 'refused', rung: 'acceptance', detail: 'x' }, { tests: { run: 32, failed: 6 } })).toBe('6 of 32 tests fail.');
    expect(stuck({ outcome: 'refused', rung: 'acceptance', detail: 'x' })).toBe('The tests fail.');
    expect(stuck({ outcome: 'refused', rung: 'veto', detail: 'the tree does not build: E0277' })).toBe('The code does not build.');
    expect(stuck({ outcome: 'refused', rung: 'veto', detail: 'a test was removed' })).toContain('trick');
    expect(stuck(uncertain('truncated_at_cap'), { tries: 2 })).toBe('The model thought for so long that no answer came. That was try 2.');
  });

  it('falls back on the first sentence of the question, and on a plain one', () => {
    expect(stuck(null)).toBe('The structural rung refused this.');
    expect(stuck(uncertain('something_new'))).toBe('The structural rung refused this.');
    expect(stuck(null, { question: '' })).toBe('It needs your answer.');
  });

  it('has nothing to say about a success or a pause', () => {
    expect(endedWords({ outcome: 'success' })).toBe('');
    expect(endedWords({ outcome: 'uncertain', why: { why: 'cancelled' } })).toBe('');
    expect(endedWords({ outcome: 'hard_failure', why: { why: 'engine_error', detail: 'orphaned by restart' } })).toBe('ABCC was closed in the middle of it.');
  });
});

describe('what a command does', () => {
  it.each([
    ['date +%Y > year.txt && cat year.txt', ['It starts the program date.', 'It writes into the file year.txt.']],
    ['rm -rf build dist', ['It deletes build, dist and everything in it.']],
    ['npm install zod', ['It fetches something from the internet and installs it.']],
    ['cargo add serde 2>&1 | tail -3', ['It fetches something from the internet and installs it.']],
    ['curl -s https://example.com/a.json -o a.json', ['It connects to another computer, most likely on the internet.']],
    ['git push origin main', ['It sends work of this project to another computer.']],
    ['git reset --hard', ['It changes something with git: git reset --hard.']],
    ['python tools/make.py --all', ['It starts a program: tools/make.py.']],
    ['python -c "print(1); import os"', ['It runs a small program that stands in the command itself.']],
    ['mv a.txt b.txt; cp b.txt c.txt', ['It moves or renames a.txt.', 'It copies b.txt.']],
    ['cat ../other/secret.txt', ['It names a place that can be outside of this project: ../other/secret.txt.']],
    ['echo done >/dev/null', []],
    ['ls && cat README.md', []],
    ['', []],
  ])('%s', (command, says) => expect(commandWords(command)).toEqual(says));

  it('does not take the text of a file for commands', () => {
    expect(commandWords("cat > a.sh << 'EOF'\nrm -rf /\ncurl x\nEOF\nls")).toEqual(['It writes into the file a.sh.']);
    expect(commandWords('echo "rm -rf x; curl y"')).toEqual([]);
  });

  it('says so when a part of it is only known later', () => {
    expect(commandWords('rm $(cat list.txt)').at(-1)).toContain('only worked out while it runs');
    expect(commandWords("echo '$(x)'")).toEqual([]);
  });
});
