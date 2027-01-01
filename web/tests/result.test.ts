import { expect, it } from 'vitest';
import { readPatch } from '../src/log/result';

const PATCH = `diff --git a/src/lib.rs b/src/lib.rs
index 1..2 100644
--- a/src/lib.rs
+++ b/src/lib.rs
@@ -1,3 +1,4 @@ pub fn one() {
 first
--- a comment in SQL
+++ twice
+new
 last
@@ -10 +11 @@
-old
+older
\\ No newline at end of file
diff --git a/a picture.png b/a picture.png
new file mode 100644
index 0000000..3
Binary files /dev/null and b/a picture.png differ
diff --git a/old name.txt b/new name.txt
similarity index 100%
rename from old name.txt
rename to new name.txt
diff --git a/gone.txt b/gone.txt
deleted file mode 100644
--- a/gone.txt
+++ /dev/null
@@ -1 +0,0 @@
-all of it
diff --git "a/with \\"signs\\".txt" "b/with \\"signs\\".txt"
index 1..2 100644
`;

it('takes a patch apart, file by file', () => {
  const files = readPatch(PATCH);
  expect(files.map(({ path, kind, added, removed, binary }) => [path, kind, added, removed, binary])).toEqual([
    ['src/lib.rs', 'changed', 3, 2, false],
    ['a picture.png', 'new', 0, 0, true],
    ['new name.txt', 'moved', 0, 0, false],
    ['gone.txt', 'removed', 0, 1, false],
    ['with "signs".txt', 'changed', 0, 0, false],
  ]);
  expect(files[2].from).toBe('old name.txt');
});

it('numbers the lines, and is not taken in by lines that look like a head', () => {
  expect(readPatch(PATCH)[0].lines).toEqual([
    { sign: '@', text: 'pub fn one() {' },
    { sign: ' ', text: 'first', was: 1, is: 1 },
    { sign: '-', text: '-- a comment in SQL', was: 2 },
    { sign: '+', text: '++ twice', is: 2 },
    { sign: '+', text: 'new', is: 3 },
    { sign: ' ', text: 'last', was: 3, is: 4 },
    { sign: '@', text: '' },
    { sign: '-', text: 'old', was: 10 },
    { sign: '+', text: 'older', is: 11 },
  ]);
  expect(readPatch('')).toEqual([]);
});
