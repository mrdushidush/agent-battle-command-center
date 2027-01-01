import { buildContours } from './contours';
import { buildLand, buildTrees } from './land';
import { buildScatter } from './scatter';

// The land is about 240,000 corners. Working it out here keeps the page smooth.
const land = buildLand();
const contours = buildContours(land);
const trees = buildTrees();
const things = buildScatter(land, trees);
(self as unknown as Worker).postMessage({ land, contours, trees, things }, [
  land.vertices.buffer,
  land.indices.buffer,
  contours.minor.buffer,
  contours.major.buffer,
  trees.buffer,
  ...Object.values(things).map((t) => t.buffer),
]);
