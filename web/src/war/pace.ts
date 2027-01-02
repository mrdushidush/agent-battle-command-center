/** A card that can't keep up gets a smaller picture, in steps, and keeps it: a picture that changes its size all the time is worse. */
const SLOW = 0.055;
const SMALLEST = 1.1e6;
/** So many seconds of slow pictures are too many. Counted in seconds, because the slower they are, the fewer there are */
const TOO_LONG = 1.5;
/** After a change everything has to find its place on the card first */
const SETTLES = 2;

export class Pace {
  /** The largest number of pixels this card may draw */
  pixels = Infinity;
  private late = -SETTLES;

  /** Nothing smaller is left to try */
  get spent() {
    return this.pixels <= SMALLEST;
  }

  /** There is another amount of room on the card: what was learned before says nothing any more */
  reset() {
    this.pixels = Infinity;
    this.late = -SETTLES;
  }

  /** One more picture: the time since the last one, and how many pixels it had */
  step(dt: number, drawn: number) {
    // one very long picture is a computer that slept. Many of them are a card that is much too full
    this.late = dt > SLOW ? this.late + Math.min(dt, 1) : Math.max(Math.min(this.late, 0), this.late - 2 * dt);
    if (this.late < TOO_LONG) return;
    this.late = 0;
    this.pixels = Math.max(SMALLEST, Math.min(this.pixels, drawn) * 0.6);
  }
}
