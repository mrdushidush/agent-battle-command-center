/**
 * What the crew says over the radio, and when. Everything that is said happened:
 * it comes from an event of the log, never from a timer.
 */
import type { Event, Logged } from '../log/events';
import type { SquadKind } from './board';

/** The occasions there are lines for */
export type Cue = 'orders' | 'work' | 'progress' | 'won' | 'lost' | 'stuck' | 'loop' | 'check' | 'plan';
type Pack = 'tactical' | 'mission-control' | 'field-command';

/** Everybody has a voice of their own. Scout and Coder are out in the field together and share one. */
const VOICE: Record<SquadKind, Pack> = { scout: 'tactical', coder: 'tactical', qa: 'mission-control', cto: 'field-command' };

/** The file of each line, and its words. The voices were made for ABCC with a speech model. */
const LINES: Record<Pack, Record<Cue, readonly (readonly [file: string, words: string])[]>> = {
  tactical: {
    orders: [['acknowledged', 'Acknowledged'], ['standing-by', 'Standing by for orders'], ['ready-to-deploy', 'Ready to deploy'], ['orders-received', 'Orders received'], ['on-it', 'On it, commander'], ['locked-in', 'Locked in']],
    work: [['moving-out', 'Moving out'], ['operation-underway', 'Operation underway'], ['executing-now', 'Executing now'], ['engaging-target', 'Engaging target'], ['in-position', 'In position'], ['proceeding', 'Proceeding to objective']],
    progress: [['making-progress', 'Making progress'], ['halfway-there', 'Halfway there'], ['on-track', 'On track, commander']],
    won: [['mission-complete', 'Mission complete'], ['objective-secured', 'Objective secured'], ['target-neutralized', 'Target neutralized']],
    lost: [['mission-failed', 'Mission failed'], ['pulling-back', 'Pulling back']],
    stuck: [['requesting-backup', 'Requesting backup'], ['need-assistance', 'Need assistance'], ['pinned-down', 'Pinned down']],
    loop: [['going-in-circles', 'Going in circles'], ['something-wrong', "Something's not right"], ['abort-abort', 'Abort. Abort.'], ['recalibrating', 'Recalibrating']],
    check: [['analyzing', 'Analyzing'], ['running-diagnostics', 'Running diagnostics'], ['checking-intel', 'Checking intel']],
    plan: [['breaking-it-down', 'Breaking it down'], ['planning-approach', 'Planning approach']],
  },
  'mission-control': {
    orders: [['assignment-confirmed', 'Assignment confirmed'], ['task-accepted', 'Task accepted'], ['ready-for-tasking', 'Ready for tasking'], ['copy-that', 'Copy that'], ['roger-that', 'Roger that'], ['affirmative', 'Affirmative']],
    work: [['commencing-operations', 'Commencing operations'], ['systems-nominal', 'Systems nominal'], ['on-approach', 'On approach'], ['telemetry-is-good', 'Telemetry is good'], ['all-systems-go', 'All systems go'], ['in-the-pipeline', 'In the pipeline']],
    progress: [['checkpoint-reached', 'Checkpoint reached'], ['looking-good', 'Looking good'], ['steady-progress', 'Steady progress']],
    won: [['task-complete', 'Task complete'], ['well-done', 'Well done'], ['success-confirmed', 'Success confirmed']],
    lost: [['task-unsuccessful', 'Task unsuccessful'], ['negative-result', 'Negative result']],
    stuck: [['anomaly-detected', 'Anomaly detected'], ['system-unresponsive', 'System unresponsive'], ['intervention-required', 'Intervention required']],
    loop: [['pattern-detected', 'Repeating pattern detected'], ['loop-identified', 'Loop identified'], ['cycle-detected', 'Cycle detected'], ['breaking-loop', 'Breaking the loop']],
    check: [['initiating-review', 'Initiating review'], ['quality-check', 'Quality check in progress'], ['scanning-output', 'Scanning output']],
    plan: [['decomposing-task', 'Decomposing task'], ['analyzing-structure', 'Analyzing structure']],
  },
  'field-command': {
    orders: [['understood', 'Understood'], ['right-away', 'Right away'], ['consider-it-done', 'Consider it done'], ['at-once', 'At once'], ['straight-away', 'Straight away, sir'], ['on-the-case', 'On the case']],
    work: [['pressing-forward', 'Pressing forward'], ['boots-on-ground', 'Boots on the ground'], ['operational', 'Operational'], ['en-route', 'En route'], ['making-headway', 'Making headway'], ['underway', 'Underway']],
    progress: [['solid-progress', 'Solid progress'], ['getting-there', 'Getting there'], ['phase-complete', 'Phase complete']],
    won: [['job-done', 'Job done'], ['mission-accomplished', 'Mission accomplished'], ['all-clear', 'All clear']],
    lost: [['no-joy', 'No joy'], ['falling-back', 'Falling back']],
    stuck: [['bogged-down', 'Bogged down'], ['need-reinforcements', 'Need reinforcements'], ['taking-fire', 'Taking fire']],
    loop: [['deja-vu', 'Bit of deja vu here'], ['stuck-in-a-rut', 'Stuck in a rut'], ['not-again', 'Not again'], ['change-of-plan', 'Change of plan']],
    check: [['under-review', 'Under review'], ['inspecting', 'Inspecting'], ['double-checking', 'Double checking']],
    plan: [['splitting-up', 'Splitting it up'], ['dividing-forces', 'Dividing forces']],
  },
};

export interface Call {
  who: SquadKind;
  cue: Cue;
}

/** Who has something to say about this event, if anybody has */
export function callFor(event: Event): Call | null {
  switch (event.kind) {
    case 'mission_phase_entered':
      return event.phase === 'plan' ? { who: 'cto', cue: 'plan' } : null;
    case 'plan_made':
      return { who: 'cto', cue: 'progress' };
    case 'plan_asked':
      return { who: 'cto', cue: 'stuck' };
    case 'plan_failed':
      return { who: 'cto', cue: 'lost' };
    case 'order_closed':
      return event.begun ? { who: 'cto', cue: 'orders' } : null;
    case 'attempt_started':
      return { who: 'scout', cue: 'orders' };
    case 'attempt_phase_entered':
      if (event.phase === 'change') return { who: 'coder', cue: 'work' };
      return event.phase === 'measure' || event.phase === 'judge' ? { who: 'qa', cue: 'check' } : null;
    case 'tool_call_ended':
      if (event.output?.startsWith('abcc: duplicate tool result')) return { who: 'coder', cue: 'loop' };
      return event.tool === 'run_tests' && event.exit === 0 ? { who: 'coder', cue: 'progress' } : null;
    case 'talk_said':
      return { who: 'cto', cue: 'check' };
    case 'talk_answered':
      return { who: 'cto', cue: 'progress' };
    case 'talk_failed':
      return { who: 'cto', cue: 'lost' };
    case 'permission_asked':
      return { who: 'coder', cue: 'stuck' };
    case 'operator_prompted':
      return { who: 'qa', cue: 'stuck' };
    case 'control_requested':
      return event.control.control === 'kill' ? { who: 'coder', cue: 'lost' } : { who: 'coder', cue: 'orders' };
    case 'task_transitioned':
      if (event.to.state === 'accomplished') return { who: 'coder', cue: 'won' };
      return event.to.state === 'failed' ? { who: 'coder', cue: 'lost' } : null;
    case 'review_asked':
      return { who: 'cto', cue: 'check' };
    case 'whole_asked':
      return { who: 'qa', cue: 'check' };
    case 'whole_read':
      if (event.why) return null;
      return { who: 'qa', cue: event.findings.some((f) => f.serious) ? 'stuck' : 'progress' };
    case 'sent_back':
      return { who: 'cto', cue: 'loop' };
    case 'change_landed':
      return { who: 'cto', cue: 'won' };
    default:
      return null;
  }
}

/** What the operator should not miss, also when somebody else is talking */
const MATTERS: readonly Cue[] = ['won', 'lost', 'stuck'];
/** The same thing is not said again for so many seconds */
const AGAIN = 25;
/** Whoever did not get a word in for so many seconds lets it be: it is old news. A win can wait for longer. */
const STALE = 5;
const STALE_BUT_MATTERS = 20;

export interface Spoken {
  who: SquadKind;
  file: string;
  words: string;
}

/**
 * The radio: one voice at a time. What comes meanwhile waits, but only the last
 * of it, and not for long. `say` plays a line and is done when it is over.
 */
export class Radio {
  private speaking = false;
  private waiting: (Call & { at: number }) | null = null;
  private readonly last = new Map<string, { at: number; line: number }>();

  constructor(
    private readonly say: (line: Spoken) => Promise<void>,
    private readonly now = () => performance.now() / 1000,
    private readonly random = Math.random,
  ) {}

  hear(events: readonly Logged[]) {
    for (const { event } of events) {
      const call = callFor(event);
      if (!call) continue;
      if (this.waiting && MATTERS.includes(this.waiting.cue) && !MATTERS.includes(call.cue)) continue;
      this.waiting = { ...call, at: this.now() };
    }
    void this.next();
  }

  /** The page jumps to another moment: what was to be said belongs to the one before */
  forget() {
    this.waiting = null;
    this.last.clear();
  }

  private async next() {
    if (this.speaking || !this.waiting) return;
    const { who, cue, at } = this.waiting;
    this.waiting = null;
    const key = `${VOICE[who]} ${cue}`;
    const before = this.last.get(key);
    const now = this.now();
    if (now - at > (MATTERS.includes(cue) ? STALE_BUT_MATTERS : STALE) || (before && now - before.at < AGAIN && !MATTERS.includes(cue))) return;
    const lines = LINES[VOICE[who]][cue];
    // any of them but the one from last time
    let line = Math.floor(this.random() * (before ? lines.length - 1 : lines.length));
    if (before && line >= before.line) line++;
    this.last.set(key, { at: now, line });
    const [file, words] = lines[line];
    this.speaking = true;
    try {
      await this.say({ who, file: `/voices/${VOICE[who]}/${file}.mp3`, words });
    } finally {
      this.speaking = false;
    }
    void this.next();
  }
}

/** Every line there is, for the test that looks for its file */
export const everyLine = () => Object.entries(LINES).flatMap(([pack, cues]) => Object.values(cues).flatMap((lines) => lines.map(([file]) => `/voices/${pack}/${file}.mp3`)));
