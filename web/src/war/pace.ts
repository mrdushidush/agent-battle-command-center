/** A card that can't keep up gets a smaller picture, in steps, and keeps it: a picture that changes its size all the time is worse. */
const SLOW = 0.055;
const SMALLEST = 1.1e6;

export class Pace {
  /** The largest number of pixels this card may draw */
  pixels = Infinity;
  private late = 0;

  /** One more picture: the time since the last one, and how many pixels it had */
  step(dt: number, drawn: number) {
    // about three seconds of slow pictures, so that one hiccup or a page that wakes up changes nothing
    this.late += ((dt > SLOW ? 1 : 0) - this.late) * 0.02;
    if (this.late < 0.6) return;
    this.late = 0;
    if (drawn > SMALLEST) this.pixels = Math.max(SMALLEST, drawn * 0.6);
  }
}
