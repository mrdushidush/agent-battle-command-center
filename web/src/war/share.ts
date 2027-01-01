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

export class Sharing {
  private rested = Infinity;
  private free = Infinity;

  /** `dt`: seconds since the last look. `loaded` null: nobody knows, so only a model that writes is surely there. */
  step(dt: number, { loaded, loading, writing }: { loaded: boolean | null; loading: boolean; writing: boolean }): Share {
    this.rested = writing ? 0 : this.rested + dt;
    this.free = writing || loading || loaded ? 0 : this.free + dt;
    return { tight: this.free < FREE, spare: this.rested < REST };
  }
}
