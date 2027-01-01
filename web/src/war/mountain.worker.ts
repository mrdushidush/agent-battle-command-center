import { buildContours } from './contours';
import { buildLand, buildTrees } from './mountain';

// The land is about 240,000 corners. Working it out here keeps the page smooth.
const land = buildLand();
const contours = buildContours(land);
const trees = buildTrees();
(self as unknown as Worker).postMessage({ land, contours, trees }, [
  land.vertices.buffer,
  land.indices.buffer,
  contours.minor.buffer,
  contours.major.buffer,
  trees.buffer,
]);
