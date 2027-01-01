/** What a task's last try changed, as `abcc serve` tells it. The Rust side is `result` in `crates/abcc/src/land.rs`. */
export interface Result {
  task: number;
  attempt: number;
  /** Why not every check passed; null when they all did */
  despite: string | null;
  /** The commit, once it was accepted */
  accepted: string | null;
  /** Where the commit goes; null when the repository is on no branch */
  branch: string | null;
  /** Files that were changed in the same place since the work began, so it does not fit any more */
  in_the_way: readonly string[];
  /** Files the work adds and that are there already, without git knowing them */
  untracked: readonly string[];
  /** The tasks whose work this is, the first one first: this one and those it builds on */
  parts: readonly number[];
  /** A later task started from this work */
  built_on: boolean;
  /** false: there are changes in the repository that nobody committed */
  clean: boolean;
  checks: readonly {
    name: string;
    ok: boolean | null;
    detail: string;
    counts: { run: number; passed: number; failed: number } | null;
    /** It failed without this work, too */
    before: boolean;
  }[];
  patch: string;
  /** The patch goes on after what is here */
  cut: boolean;
}

export interface DiffLine {
  sign: ' ' | '+' | '-' | '@';
  text: string;
  /** Its number in the file before and after; not there for a line that is only in one of them */
  was?: number;
  is?: number;
}

export interface FileDiff {
  path: string;
  kind: 'new' | 'removed' | 'moved' | 'changed';
  /** The name before, when it was moved */
  from?: string;
  added: number;
  removed: number;
  /** A picture or the like: there are no lines to show */
  binary: boolean;
  lines: DiffLine[];
}

/** git puts names with special signs in quotes */
const unquoted = (name: string) => (name.startsWith('"') ? name.slice(1, -1).replace(/\\(["\\])/g, '$1') : name);
const named = (name: string) => unquoted(name.trim()).replace(/^[ab]\//, '');

/** Takes the output of `git diff` apart */
export function readPatch(patch: string): FileDiff[] {
  const files: FileDiff[] = [];
  let file: FileDiff | undefined;
  let was = 0;
  let is = 0;
  // how much of a hunk is still to come: inside it, every line is a line of the file
  let [less, more] = [0, 0];
  for (const line of patch.split('\n')) {
    if (file && (less > 0 || more > 0)) {
      const text = line.slice(1).replace(/\r$/, '');
      if (line.startsWith('+')) {
        file.lines.push({ sign: '+', text, is: is++ });
        file.added++;
        more--;
        continue;
      }
      if (line.startsWith('-')) {
        file.lines.push({ sign: '-', text, was: was++ });
        file.removed++;
        less--;
        continue;
      }
      if (line.startsWith(' ')) {
        file.lines.push({ sign: ' ', text, was: was++, is: is++ });
        less--;
        more--;
        continue;
      }
    }
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)/.exec(line);
    if (line.startsWith('diff --git ')) {
      // both names are the same unless it was moved, and then there are lines for that
      const half = /^diff --git (.+)$/.exec(line)![1];
      const at = half.startsWith('"') ? half.indexOf('" ') + 2 : Math.ceil(half.length / 2);
      file = { path: named(half.slice(at)), kind: 'changed', added: 0, removed: 0, binary: false, lines: [] };
      files.push(file);
      [less, more] = [0, 0];
    } else if (!file) continue;
    else if (hunk) {
      [was, is] = [Number(hunk[1]), Number(hunk[3])];
      [less, more] = [Number(hunk[2] ?? 1), Number(hunk[4] ?? 1)];
      file.lines.push({ sign: '@', text: hunk[5] });
    } else if (line.startsWith('new file')) file.kind = 'new';
    else if (line.startsWith('deleted file')) file.kind = 'removed';
    else if (line.startsWith('rename from ')) Object.assign(file, { kind: 'moved', from: unquoted(line.slice(12)) });
    else if (line.startsWith('rename to ')) file.path = unquoted(line.slice(10));
    else if (line.startsWith('Binary files ')) file.binary = true;
  }
  return files;
}
