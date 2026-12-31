// The first screen of the web edge: the log as a list, newest on top.
// The war room takes its place; what stays is the way the log is followed.

const SHOWN = 300;
const $ = (id) => document.getElementById(id);

// The key arrives behind the '#' of the link and moves out of the address bar.
const given = new URLSearchParams(location.hash.slice(1)).get('key');
if (given) {
  localStorage.setItem('abcc-key', given);
  history.replaceState(null, '', location.pathname);
}
const headers = { Authorization: `Bearer ${localStorage.getItem('abcc-key') ?? ''}` };

function say(state, text) {
  $('state').dataset.state = state;
  $('state').textContent = text;
}

let seen = 0;
let live = false;

function show({ seq, at_ms, event }) {
  const { kind, ...details } = event;
  const row = document.createElement('tr');
  row.className = live ? 'new' : '';
  const text = JSON.stringify(details);
  for (const cell of [seq, new Date(at_ms).toLocaleTimeString(), kind.replaceAll('_', ' '), text.length > 300 ? `${text.slice(0, 300)}…` : text]) {
    row.insertCell().textContent = cell;
  }
  $('log').prepend(row);
  while ($('log').rows.length > SHOWN) $('log').deleteRow(-1);
}

function take(block) {
  let name = 'message';
  let data = '';
  for (const line of block.split('\n')) {
    if (line.startsWith('event: ')) name = line.slice(7);
    else if (line.startsWith('data: ')) data += line.slice(6);
  }
  if (!data) return;
  const value = JSON.parse(data);
  if (name === 'message') {
    seen = value.seq;
    show(value);
  } else if (name === 'live') {
    live = true;
    say('live', 'live');
  } else if (name === 'trouble') {
    say('lost', value);
  }
}

// EventSource cannot send the key in a header, so the stream is read by hand.
async function follow() {
  const response = await fetch(`/api/events/${seen}`, { headers });
  if (!response.ok) throw Object.assign(new Error(await response.text()), { status: response.status });
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let rest = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    const blocks = (rest + value).split('\n\n');
    rest = blocks.pop();
    blocks.forEach(take);
  }
}

for (;;) {
  try {
    if (!$('repo').textContent) {
      const about = await fetch('/api/about', { headers });
      if (about.ok) $('repo').textContent = (await about.json()).repo;
    }
    await follow();
    say('lost', 'the server ended the connection, trying again');
  } catch (e) {
    say('lost', e.status ? e.message : 'no server, trying again');
    if (e.status === 401) break; // only a new link helps
  }
  await new Promise((next) => setTimeout(next, 1000));
}
