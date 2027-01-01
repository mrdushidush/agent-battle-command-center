/** The repositories there are, and how the work in the open one is checked. */

export interface Checks {
  /** What runs after every task. None: nothing can tell whether the work is right. */
  commands: readonly string[];
  /** The line that somebody typed in, or null when the repository says it itself */
  typed: string | null;
}

export interface Projects {
  at: string;
  /** Opened before, the last one first */
  known: readonly string[];
  /** Other repositories in the same folder */
  beside: readonly string[];
  /** Where a new project would go */
  folder: string | null;
}

/** The folders in one folder of this computer. The Rust side is `folders` in `crates/abcc/src/projects.rs`. */
export interface Folders {
  /** Empty at the very top, where the drives are */
  at: string;
  /** The folder it is in, or null when there is nothing above it */
  up: string | null;
  folders: readonly { path: string; /** The crew can work in it */ project: boolean }[];
}

export type Turn = { open: { path: string } } | { new: { folder: string; name: string; kind: string } };

export const KINDS: readonly (readonly [kind: string, label: string])[] = [
  ['page', 'Web page'],
  ['js', 'JavaScript'],
  ['ts', 'TypeScript'],
  ['python', 'Python'],
  ['rust', 'Rust'],
];

/** The last part of a path: what a project is called */
export const nameOf = (path: string) => path.split(/[\\/]/).findLast(Boolean) ?? path;
/** The folder it is in */
export const folderOf = (path: string) => path.slice(0, path.lastIndexOf(nameOf(path))).replace(/(?<=.)[\\/]$/, '');
