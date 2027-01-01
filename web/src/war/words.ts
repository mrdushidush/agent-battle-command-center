/**
 * The words of the battle, and the same in plain words. The switch is for the
 * words only: the land and the voices stay as they are.
 */
const BATTLE = {
  waiting: 'Waiting',
  moving: 'Moving in',
  fighting: 'Under attack',
  testing: 'Being checked',
  paused: 'On hold',
  help: 'Needs you',
  taken: 'Taken',
  lost: 'Lost',
  stopped: 'Stopped',
  won: 'Won',
  base: 'at the base',
  all: 'All targets',
  none: 'No targets yet',
  first: 'Give an order and its bases go up here.',
  plans: 'The CTO makes a plan',
  plan: 'The plan is ready',
  asks: 'The CTO has a question',
  soon: 'The bases go up here when you start it.',
  overview: 'Show the whole land',
  table: 'Back to the table',
};

const PLAIN: typeof BATTLE = {
  ...BATTLE,
  moving: 'Getting ready',
  fighting: 'In work',
  paused: 'Paused',
  taken: 'Done',
  lost: 'Failed',
  won: 'Done',
  base: 'free',
  all: 'All tasks',
  none: 'No tasks yet',
  first: 'Give an order and its tasks show up here.',
  soon: 'The tasks show up here when you start it.',
  overview: 'Show all tasks',
};

let now = BATTLE;

export const speakPlain = (plain: boolean) => void (now = plain ? PLAIN : BATTLE);
/** Says it in the words that are switched on */
export const word = (of: keyof typeof BATTLE) => now[of];
