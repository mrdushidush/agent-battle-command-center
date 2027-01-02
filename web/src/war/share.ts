/**
 * A local model and the war room share one graphics card, and the model comes
 * first. Memory and time are two different things: a model takes its memory when
 * it is loaded and keeps it, and it only needs the time while it writes.
 */
export interface Share {
  /** A model has its place on the card, or is about to take it: the pictures make room */
  tight: boolean;
  /** The model writes: fewer and simpler pictures */
  spare: boolean;
}

/** Between two calls the model often rests for a few thousandths of a second. That is no time to change the picture. */
const REST = 0.6;
/** From "loading" to "loaded" there is a moment in which neither is true, and large pictures take a while to fetch */
const FREE = 5;

/**
 * The shortest time between two pictures, in milliseconds. Drawn as often as the
 * screen shows them, the land keeps a whole graphics card busy, and nobody sees
 * the difference while nothing moves. A screen with 144 pictures a second shows
 * 72, 48 and 29 of them like this.
 */
const GAP = { hand: 12, fight: 19, rest: 31 };
/** The land still glides for a moment after the hand has let go, in seconds */
const GLIDES = 1.5;

/** `hand`: seconds since somebody moved the land, `fights`: a squad is at a base */
export const gap = ({ spare }: Share, hand: number, fights: boolean) => (spare ? GAP.rest : hand < GLIDES ? GAP.hand : fights ? GAP.fight : GAP.rest);

/** Pictures further apart than this, in seconds, for so long: the card has too much to do */
const LATE = 0.14;
const TOO_LONG = 3;

/**
 * Two war rooms and a model do not fit on one card, and then all three of them
 * crawl. The one that nobody uses stops drawing until somebody does.
 */
export class Retreat {
  private late = 0;
  back = false;

  /** `dt`: seconds since the last picture, `used`: the keyboard and the mouse are here */
  step(dt: number, used: boolean): boolean {
    // one very long picture is a computer that slept. Many of them are a card that is much too full
    if (used) Object.assign(this, { late: 0, back: false });
    else this.late = Math.max(0, this.late + (dt > LATE ? Math.min(dt, 1) : -2 * dt));
    if (this.late > TOO_LONG) this.back = true;
    return this.back;
  }
}

export class Sharing {
  private rested = Infinity;
  private free = 0;
  /** What was known last */
  private there: boolean | undefined;

  /**
   * `dt`: seconds since the last look. `loaded` undefined: no answer yet. Until then the page stays
   * small, because large pictures beside a model that is there already push each other out of the
   * card. `loaded` null: nobody can tell, so what was known last still counts.
   */
  step(dt: number, { loaded, loading, writing }: { loaded: boolean | null | undefined; loading: boolean; writing: boolean }): Share {
    this.rested = writing ? 0 : this.rested + dt;
    const first = this.there === undefined;
    if (writing || loading) this.there ??= true;
    this.there = loaded ?? this.there;
    if (writing || loading || this.there || loaded === undefined) this.free = 0;
    else this.free = first && loaded === false ? Infinity : this.free + dt;
    return { tight: this.free < FREE, spare: this.rested < REST };
  }
}
