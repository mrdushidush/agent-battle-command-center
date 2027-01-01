/**
 * What a command does, for somebody who can't read one. It only says what can
 * be seen in the command for sure; the command itself always stands beside it.
 */

/** The single commands of a line, each as its words. What stands in quotes stays in one piece. */
function parts(line: string): string[][] {
  // the lines of a file that is written right here are no commands
  const text = line.replace(/(<<-?\s*(['"]?)(\w+)\2[^\n]*)\n[^]*?\n\s*\3(?=\n|$)/g, '$1');
  const all: string[][] = [[]];
  for (const [piece] of text.matchAll(/&&|\|\||[;|\n]|(?:\\.|'[^']*'|"(?:\\.|[^"\\])*"|[^\s;|&]|&(?!&))+/g)) {
    if (/^(&&|\|\||[;|\n])$/.test(piece)) all.push([]);
    else all[all.length - 1].push(piece.replace(/^(['"])([^]*)\1$/, '$2'));
  }
  return all.filter((words) => words.length > 0);
}

const LOOKS = new Set(['cat', 'ls', 'dir', 'head', 'tail', 'wc', 'grep', 'rg', 'find', 'echo', 'printf', 'pwd', 'cd', 'sort', 'uniq', 'cut', 'tr', 'diff', 'stat', 'file', 'which', 'test', 'true', 'false', 'sed', 'awk', 'tree', 'sleep', 'tee', 'xargs']);
const INSTALLS = /^(?:(?:npm|pnpm|yarn|bun) (?:i|install|add|ci|create|dlx|init)|(?:pip3?|uv|poetry|pipx) (?:pip )?(?:install|add|sync)|py(?:thon3?)? -m pip install|cargo (?:add|install)|go (?:get|install)|gem install|(?:apt|apt-get|brew|choco|winget|scoop) install|rustup|npx|bunx)\b/;
const NETWORK = /^(?:curl|wget|ssh|scp|rsync|ftp|nc|ping|git (?:clone|fetch|pull|ls-remote)|gh)\b/;
const INTERPRETER = /^(?:py|python3?|node|deno|ruby|perl|bash|sh|zsh|pwsh|powershell|cmd|cargo|java|php)$/;

const list = (of: readonly string[]) => (of.length > 3 ? `${of.slice(0, 3).join(', ')} and ${of.length - 3} more` : of.join(', '));

function one(words: readonly string[]): string[] {
  const says: string[] = [];
  const rest: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const to = /^(?:\d|&)?>>?(.*)$/.exec(words[i]);
    if (/^<</.test(words[i])) break;
    if (!to) rest.push(words[i]);
    else {
      const file = to[1] || words[++i];
      if (file && !/^&\d|^\/dev\/null$/.test(file)) says.push(`It writes into the file ${file}.`);
    }
  }
  const [program = ''] = rest;
  const line = rest.join(' ');
  const args = rest.slice(1);
  const names = args.filter((a) => !a.startsWith('-'));
  if (/^(?:rm|rmdir|del|rd|unlink|rimraf|shred)$/.test(program)) says.unshift(`It deletes ${list(names) || 'files'}${args.some((a) => /^-\w*[rR]/.test(a)) ? ' and everything in it' : ''}.`);
  else if (program === 'mv') says.unshift(`It moves or renames ${list(names.slice(0, -1)) || 'files'}.`);
  else if (program === 'cp') says.unshift(`It copies ${list(names.slice(0, -1)) || 'files'}.`);
  else if (/^git push\b/.test(line)) says.unshift('It sends work of this project to another computer.');
  else if (INSTALLS.test(line)) says.unshift('It fetches something from the internet and installs it.');
  else if (NETWORK.test(line)) says.unshift('It connects to another computer, most likely on the internet.');
  else if (/^(?:kill|pkill|killall|taskkill)$/.test(program)) says.unshift('It ends programs that are running.');
  else if (/^(?:sudo|doas|runas)$/.test(program)) says.unshift('It runs with the rights of the administrator.');
  else if (INTERPRETER.test(program) && args.some((a) => /^-(?:c|e|Command)$/.test(a))) says.unshift('It runs a small program that stands in the command itself.');
  else if (program === 'git') says.unshift(`It changes something with git: ${line}.`);
  else if (INTERPRETER.test(program)) says.unshift(`It starts a program: ${list([names[0] ?? program])}.`);
  else if (program && !LOOKS.has(program) && !/^\w+=/.test(program)) says.unshift(`It starts the program ${program}.`);
  const far = rest.find((w, i) => (i > 0 || /[\\/]/.test(w)) && /^(?:~|\/(?!dev\/null)[\w.]|[A-Za-z]:[\\/])|(?:^|[\\/])\.\.(?:[\\/]|$)/.test(w));
  if (far) says.push(`It names a place that can be outside of this project: ${far}.`);
  return says;
}

/** Up to four sentences. None: there is nothing to say that is sure. */
export function commandWords(command: string): string[] {
  const says = parts(command).flatMap(one);
  if (/\$\(|`/.test(command.replace(/'[^']*'/g, ''))) says.push('A part of it is only worked out while it runs, so nobody can tell everything it does.');
  return [...new Set(says)].slice(0, 4);
}
