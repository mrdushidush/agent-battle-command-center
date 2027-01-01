import { buildTerrain } from './terrain';
import { makeTheatre } from './theatre';

// The land is about 200,000 corners. Working it out here keeps the page smooth.
self.onmessage = ({ data: seed }: MessageEvent<number>) => {
  const terrain = buildTerrain(makeTheatre(seed));
  const { land, wear, contours, things } = terrain;
  const parts = [land.vertices, land.indices, wear.pixels, contours.minor, contours.major, ...Object.values(things)];
  (self as unknown as Worker).postMessage(terrain, parts.map((t) => t.buffer as ArrayBuffer));
};
