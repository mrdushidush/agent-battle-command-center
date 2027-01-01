import { type Contours, buildContours } from './contours';
import { type LandMesh, type Wear, buildLand, buildWear } from './land';
import { type Scatter, buildScatter } from './scatter';
import type { Theatre } from './theatre';

/** Everything of a mission that takes a moment to work out */
export interface Terrain {
  seed: number;
  land: LandMesh;
  wear: Wear;
  contours: Contours;
  things: Scatter;
}

export function buildTerrain(theatre: Theatre): Terrain {
  const wear = buildWear(theatre);
  const land = buildLand(theatre, wear);
  return { seed: theatre.seed, land, wear, contours: buildContours(land), things: buildScatter(theatre) };
}
