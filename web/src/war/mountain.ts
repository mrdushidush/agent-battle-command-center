/**
 * The mountain on the war room's table: land with a road that winds to the top,
 * slots for fortresses beside the road, and the squads' tank. Geometry only, no
 * WebGL, so it can run in a worker and be tested without a graphics card.
 *
 * Land coordinates: the table's rim is at radius 1, z is height.
 */

export type Vec3 = [number, number, number];

/** Slots along the road. The peak is one more, at index SLOT_COUNT. */
export const SLOT_COUNT = 40;
export const PEAK = SLOT_COUNT;
export const PLACE_COUNT = SLOT_COUNT + 1;
export const MAX_LEVEL = 10;

export interface Spot {
  x: number;
  y: number;
  z: number;
  /** Where the slot is along the road */
  s: number;
  /** The difficulty that belongs here: 1 at the foot, 10 on the peak */
  level: number;
  /** Direction from the middle of the mountain */
  angle: number;
}

const TAU = Math.PI * 2;
const mix = (a: number, b: number, k: number) => a + (b - a) * k;
export const clamp = (x: number, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const smooth = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

// ---------- the road: a spiral, measured by its length
const TURNS = 3.12;
const START_ANGLE = -2.2;
const OUTER = 0.865;
const INNER = 0.215;
const ROAD_STEPS = 2400;

const roadRadius = (t: number) => mix(OUTER, INNER, t);
const roadAngle = (t: number) => START_ANGLE + TAU * TURNS * t;
/** Height of the mountain's cone at a distance from the middle */
const cone = (r: number) => 0.8 * Math.max(0, 1 - r) ** 1.3 + 0.018;

const lengths = new Float32Array(ROAD_STEPS + 1);
for (let i = 1; i <= ROAD_STEPS; i++) {
  const a = (i - 1) / ROAD_STEPS;
  const b = i / ROAD_STEPS;
  lengths[i] =
    lengths[i - 1] +
    Math.hypot(
      roadRadius(a) * Math.cos(roadAngle(a)) - roadRadius(b) * Math.cos(roadAngle(b)),
      roadRadius(a) * Math.sin(roadAngle(a)) - roadRadius(b) * Math.sin(roadAngle(b)),
    );
}
export const ROAD_LENGTH = lengths[ROAD_STEPS];

const roadTime = (distance: number) => {
  const s = clamp(distance, 0, ROAD_LENGTH);
  let a = 0;
  let b = ROAD_STEPS;
  while (b - a > 1) {
    const m = (a + b) >> 1;
    if (lengths[m] <= s) a = m;
    else b = m;
  }
  return (a + (s - lengths[a]) / (lengths[b] - lengths[a] || 1)) / ROAD_STEPS;
};

/** The point of the road at a distance from its start */
export const road = (distance: number): Vec3 => {
  const t = roadTime(distance);
  const r = roadRadius(t);
  const a = roadAngle(t);
  return [r * Math.cos(a), r * Math.sin(a), cone(r)];
};

// ---------- the slots
export const slotLevel = (slot: number) =>
  slot >= PEAK ? MAX_LEVEL : 1 + Math.min(8, Math.floor((slot * 9) / SLOT_COUNT));

/** Size of a fortress of this level */
/** How far past the middle of the table the fortress stands that the camera is on */
export const FRONT = 0.34;

export const fortSize = (level: number, slot: number) =>
  slot >= PEAK ? 0.046 : 0.037 + 0.0021 * clamp(level, 1, MAX_LEVEL);

const SLOT_GAP = (ROAD_LENGTH - 0.34) / (SLOT_COUNT - 1);
export const spots: Spot[] = Array.from({ length: SLOT_COUNT }, (_, i) => {
  const s = 0.24 + i * SLOT_GAP;
  const level = slotLevel(i);
  const p = road(s);
  const r = Math.hypot(p[0], p[1]);
  const k = (r - 0.064 - 0.0016 * level) / r;
  return { x: p[0] * k, y: p[1] * k, z: p[2] + 0.004, s, level, angle: Math.atan2(p[1], p[0]) };
});
spots.push({ x: 0, y: 0, z: cone(0.075), s: ROAD_LENGTH, level: MAX_LEVEL, angle: 0 });

// ---------- the land
/** 12 numbers per corner: place, normal, [to the road, along the road, nearest slot, how far], [occlusion, sun] */
export const LAND_STRIDE = 12;

export interface LandMesh {
  /** `LAND_STRIDE` numbers per corner */
  vertices: Float32Array;
  indices: Uint32Array;
}

const RINGS = 256;
const SECTORS = 960;
const LAND_RADIUS = 1.16;

export function buildLand(): LandMesh {
  let seed = 7;
  const random = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  const lattice = Float32Array.from({ length: 4096 }, random);
  const noise = (x: number, y: number) => {
    const i = Math.floor(x);
    const j = Math.floor(y);
    let f = x - i;
    let g = y - j;
    f = f * f * (3 - 2 * f);
    g = g * g * (3 - 2 * g);
    const q = (a: number, b: number) => lattice[((i + a) & 63) + ((j + b) & 63) * 64];
    return mix(mix(q(0, 0), q(1, 0), f), mix(q(0, 1), q(1, 1), f), g);
  };
  const crest = (x: number, y: number, octaves: number) => {
    let sum = 0;
    let a = 0.55;
    let n = 0;
    for (let k = 0; k < octaves; k++) {
      const ridge = 1 - Math.abs(2 * noise(x + 5.3 * k, y + 1.7 * k) - 1);
      sum += a * ridge * ridge * ridge;
      n += a;
      x *= 2.07;
      y *= 2.07;
      a *= 0.5;
    }
    return sum / n;
  };
  /** Compares squares, and all of them: the road is a spiral, so how far along it a place is does not say which slot is near */
  const nearest = (x: number, y: number): [number, number] => {
    let best = PEAK;
    let d = (x * x + y * y) * 0.72 ** 2;
    for (let i = 0; i < PEAK; i++) {
      const q = (x - spots[i].x) ** 2 + (y - spots[i].y) ** 2;
      if (q < d) {
        d = q;
        best = i;
      }
    }
    return [best, Math.sqrt(d)];
  };
  const nearestRoad = (a: number, r: number): [number, number] => {
    let best = 9;
    let at = 0;
    for (let k = -1; k <= TURNS + 1; k++) {
      const t = (((((a - START_ANGLE) % TAU) + TAU) % TAU) + TAU * k) / (TAU * TURNS);
      if (t < -0.004 || t > 1.004) continue;
      const d = r - roadRadius(t);
      if (Math.abs(d) < Math.abs(best)) {
        best = d;
        at = t;
      }
    }
    return [best, at];
  };
  /**
   * Cuts off what stands between a fortress and the camera. `lookAt` turns the
   * fortress `FRONT` past the middle, so the camera is not straight outside of
   * it, and it looks down: rock may rise behind the line of sight, not into it.
   */
  const sights = spots.slice(0, PEAK).map((spot, i) => {
    const angle = Math.atan2(spot.y, spot.x) - FRONT;
    return { x: spot.x, y: spot.y, z: spot.z, c: Math.cos(angle), s: Math.sin(angle), wide: fortSize(spot.level, i) * 2 };
  });
  const clearFront = (x: number, y: number, h: number) => {
    for (const sight of sights) {
      const dx = x - sight.x;
      const dy = y - sight.y;
      const ahead = dx * sight.c + dy * sight.s;
      if (ahead < 0) continue;
      const side = Math.abs(dx * sight.s - dy * sight.c);
      if (side > sight.wide * 1.6) continue;
      const top = sight.z + ahead * 0.3;
      if (h > top) h = mix(h, top, smooth(sight.wide * 1.6, sight.wide, side) * smooth(0, 0.03, ahead));
    }
    return h;
  };
  const rocks: [number, number][] = [
    [1.015, 0.35],
    [1.03, 1.15],
    [1.01, 2.05],
    [1.025, 2.85],
    [1.02, 3.7],
    [1.035, 4.55],
    [1.012, 5.4],
  ];
  const height = (x: number, y: number, r: number, a: number) => {
    const coast =
      r +
      0.09 * (noise(3.1 * Math.cos(a) + 9, 3.1 * Math.sin(a) + 9) - 0.5) +
      0.04 * (noise(x * 16 + 3, y * 16 + 8) - 0.5);
    const g = crest(x * 2.35 + 11, y * 2.35 + 7, 5);
    const fine = crest(x * 8.5 + 2, y * 8.5 + 5, 3);
    const wall = smooth(0.22, 0.40, r) * smooth(1.0, 0.78, r);
    const gully =
      smooth(0.30, 0.03, Math.abs(Math.sin(a * 15 + noise(r * 5.0, a * 2.2) * 2.4))) * 0.046 * wall +
      smooth(0.22, 0.02, Math.abs(Math.sin(a * 7.0 - r * 18.0 + noise(x * 3, y * 3) * 1.6))) * 0.028 * wall;
    const shelf = noise(x * 7.5 + 2, y * 7.5 + 6);
    const ledge = (smooth(0.58, 0.64, shelf) - smooth(0.74, 0.82, shelf)) * 0.016 * wall;
    const tower = crest(x * 6.2 + 4, y * 6.2 + 1, 3) ** 4 * 0.11 * wall;
    const scree = 0.010 * (noise(x * 28 + 1, y * 28 + 4) - 0.5) * smooth(0.48, 0.96, r);
    const shore = 0.012 * (noise(x * 11 + 8, y * 11 + 2) - 0.45) * smooth(0.78, 0.92, r) * smooth(1.04, 0.96, r);
    let rock =
      cone(r) * (0.40 + 1.32 * g) +
      0.17 * (g - 0.36) * smooth(1, 0.40, r) +
      0.05 * (fine - 0.35) * smooth(1.02, 0.72, r) +
      ledge +
      tower +
      scree +
      shore -
      gully;
    rock = Math.min(rock, cone(r) * 1.62 + 0.08);
    let h = mix(-0.03, rock, smooth(1.018, 0.925, coast));
    for (const [rr, aa] of rocks) {
      const q = Math.hypot(x - rr * Math.cos(aa), y - rr * Math.sin(aa));
      h = Math.max(h, mix(-0.03, 0.026, smooth(0.03, 0.006, q)));
    }
    return h;
  };

  const grid = new Float32Array((RINGS + 1) * SECTORS);
  const roadAt = new Float32Array((RINGS + 1) * SECTORS * 2);
  const slotAt = new Float32Array((RINGS + 1) * SECTORS * 2);
  for (let i = 0; i <= RINGS; i++) {
    for (let j = 0; j < SECTORS; j++) {
      const r = LAND_RADIUS * (i / RINGS) ** 0.86;
      const a = (j / SECTORS) * TAU;
      const x = r * Math.cos(a);
      const y = r * Math.sin(a);
      const [toRoad, t] = nearestRoad(a, r);
      const [id, d] = nearest(x, y);
      let h = clearFront(x, y, height(x, y, r, a));
      h = mix(h, cone(roadRadius(clamp(t))), smooth(0.052, 0.022, Math.abs(toRoad)));
      const pad = fortSize(spots[id].level, id) * (id === PEAK ? 1.55 : 1.18);
      h = mix(h, spots[id].z - 0.003, smooth(pad * 1.55, pad, d * (id === PEAK ? 1 / 0.72 : 1)));
      const at = i * SECTORS + j;
      grid[at] = h;
      roadAt[at * 2] = toRoad;
      roadAt[at * 2 + 1] = t;
      slotAt[at * 2] = id;
      slotAt[at * 2 + 1] = d;
    }
  }

  const gridAt = (i: number, j: number) => grid[clamp(i, 0, RINGS) * SECTORS + ((j % SECTORS) + SECTORS) % SECTORS];
  const sun = (() => {
    const l = Math.hypot(-0.78, -0.52, 0.26);
    return [-0.78 / l, -0.52 / l, 0.26 / l] as const;
  })();

  const vertices = new Float32Array((RINGS + 1) * SECTORS * LAND_STRIDE);
  const indices = new Uint32Array(RINGS * SECTORS * 6);
  for (let i = 0; i <= RINGS; i++) {
    for (let j = 0; j < SECTORS; j++) {
      const r = LAND_RADIUS * (i / RINGS) ** 0.86;
      const a = (j / SECTORS) * TAU;
      const x = r * Math.cos(a);
      const y = r * Math.sin(a);
      const at = i * SECTORS + j;
      const h = grid[at];
      let rise = 0;
      for (const [di, dj] of [[2, 0], [-2, 0], [0, 4], [0, -4], [3, 5], [3, -5], [-3, 5], [-3, -5]] as const) {
        rise += Math.max(0, gridAt(i + di, j + dj) - h);
      }
      const id = slotAt[at * 2];
      const d = slotAt[at * 2 + 1];
      const pad = fortSize(spots[id].level, id) * (id === PEAK ? 1.55 : 1.18);
      const occ = clamp(1 - rise / 0.22) * mix(0.42, 1, smooth(pad * 1.05, pad * 2.3, d));
      let lit = 1;
      if (h > 0) {
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        const radial = sun[0] * ca + sun[1] * sa;
        const spin = (-sun[0] * sa + sun[1] * ca) / Math.max(r, 0.08);
        for (let s = 1; s <= 8; s++) {
          const dist = s * 0.024;
          const rr = r + radial * dist;
          const aa = a + spin * dist;
          const fi = clamp(RINGS * (Math.max(rr, 0) / LAND_RADIUS) ** (1 / 0.86), 0, RINGS);
          const fj = (((aa / TAU) * SECTORS) % SECTORS + SECTORS) % SECTORS;
          const hz = h + (sun[2] / Math.hypot(sun[0], sun[1])) * dist;
          if (gridAt(Math.round(fi), Math.round(fj)) > hz + 0.006) {
            lit = 0.08;
            break;
          }
        }
      }
      vertices.set(
        [x, y, h, 0, 0, 1, roadAt[at * 2], roadAt[at * 2 + 1] * ROAD_LENGTH, id, d, occ, lit],
        at * LAND_STRIDE,
      );
    }
  }

  const at = (i: number, j: number) => (i * SECTORS + ((j + SECTORS) % SECTORS)) * LAND_STRIDE;
  for (let i = 0; i <= RINGS; i++) {
    for (let j = 0; j < SECTORS; j++) {
      const out = at(Math.min(RINGS, i + 1), j);
      const back = at(Math.max(0, i - 1), j);
      const left = at(i, j + 1);
      const right = at(i, j - 1);
      const d = (p: number, q: number, k: number) => vertices[p + k] - vertices[q + k];
      const n = [
        d(out, back, 1) * d(left, right, 2) - d(out, back, 2) * d(left, right, 1),
        d(out, back, 2) * d(left, right, 0) - d(out, back, 0) * d(left, right, 2),
        d(out, back, 0) * d(left, right, 1) - d(out, back, 1) * d(left, right, 0),
      ];
      const length = Math.hypot(n[0], n[1], n[2]) || 1;
      const sign = n[2] < 0 ? -1 : 1;
      vertices.set(
        [(sign * n[0]) / length, (sign * n[1]) / length, i ? (sign * n[2]) / length : 1],
        at(i, j) + 3,
      );
      if (i < RINGS) {
        const a = i * SECTORS + j;
        const b = i * SECTORS + ((j + 1) % SECTORS);
        indices.set([a, a + SECTORS, b, b, a + SECTORS, b + SECTORS], a * 6);
      }
    }
  }
  return { vertices, indices };
}

// ---------- building with quads
/** 12 numbers per corner: place, normal, [place on its face, size of the face], [slot, material] */
export const FORT_STRIDE = 12;
/** Materials: 0 wall with windows, 1 plain, 2 glowing trim, 3 roof without edge lines */
interface PartOptions {
  turn?: number;
  top?: number;
  topY?: number;
  kind?: number;
  cap?: number | boolean;
  rot?: number;
}

function createKit() {
  const out: number[] = [];
  const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const len = (v: Vec3) => Math.hypot(v[0], v[1], v[2]);
  // every corner knows where it is on its face, so that edges stay sharp at any size
  const quad = (a: Vec3, b: Vec3, c: Vec3, d: Vec3, kind = 0) => {
    const w = (len(sub(b, a)) + len(sub(c, d))) / 2;
    const h = (len(sub(d, a)) + len(sub(c, b))) / 2;
    const p = sub(c, a);
    const q = sub(d, b);
    const n: Vec3 = [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
    const l = len(n) || 1;
    const put = (v: Vec3, s: number, t: number) =>
      out.push(v[0], v[1], v[2], n[0] / l, n[1] / l, n[2] / l, s, t, w, h, 0, kind);
    put(a, 0, 0);
    put(b, 1, 0);
    put(c, 1, 1);
    put(a, 0, 0);
    put(c, 1, 1);
    put(d, 0, 1);
  };
  const box = (x: number, y: number, z: number, w: number, d: number, h: number, o: PartOptions = {}) => {
    const { turn = 0, top = 1, topY = top, kind = 0, cap = 1 } = o;
    const c = Math.cos(turn);
    const s = Math.sin(turn);
    const corner = (a: number, b: number, up: number): Vec3 => {
      const u = ((a * w) / 2) * (up ? top : 1);
      const v = ((b * d) / 2) * (up ? topY : 1);
      return [x + u * c - v * s, y + u * s + v * c, z + (up ? h : 0)];
    };
    const round: [number, number][] = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
    round.forEach((a, i) => {
      const b = round[(i + 1) % 4];
      quad(corner(...a, 0), corner(...b, 0), corner(...b, 1), corner(...a, 1), kind);
    });
    quad(corner(-1, -1, 1), corner(1, -1, 1), corner(1, 1, 1), corner(-1, 1, 1), Number(cap));
  };
  const tube = (x: number, y: number, z0: number, z1: number, r0: number, r1: number, sides: number, o: PartOptions = {}) => {
    const { rot = 0.5, kind = 0, cap = true } = o;
    const p = (i: number, r: number, z: number): Vec3 => [
      x + r * Math.cos(((i + rot) / sides) * TAU),
      y + r * Math.sin(((i + rot) / sides) * TAU),
      z,
    ];
    for (let i = 0; i < sides; i++) {
      quad(p(i, r0, z0), p(i + 1, r0, z0), p(i + 1, r1, z1), p(i, r1, z1), kind);
      if (cap && r1 > 0.02) quad(p(i, r1, z1), p(i + 1, r1, z1), [x, y, z1], [x, y, z1], 3);
    }
  };
  const dome = (x: number, y: number, z: number, r: number) => {
    for (let i = 0; i < 4; i++) {
      const a = ((i / 4) * Math.PI) / 2;
      const b = (((i + 1) / 4) * Math.PI) / 2;
      tube(x, y, z + r * Math.sin(a), z + r * Math.sin(b), r * Math.cos(a), r * Math.cos(b), 12, { kind: 1, cap: false });
    }
  };
  const mast = (x: number, y: number, z: number, h: number, w = 0.035) => box(x, y, z, w, w, h, { kind: 2, top: 0.3 });
  /** A wall with corners; the gate is the side that is left out */
  const wall = (sides: number, r: number, h: number, thick: number, rot = 0.5, gate = -1) => {
    for (let i = 0; i < sides; i++) {
      if (i === gate) continue;
      const m = ((i + rot + 0.5) / sides) * TAU;
      const q = r * Math.cos(Math.PI / sides);
      box(q * Math.cos(m), q * Math.sin(m), 0, thick, 2 * r * Math.sin(Math.PI / sides), h, { turn: m, kind: 1, top: 0.8 });
    }
  };
  /** Round towers on the corners of a wall */
  const towers = (sides: number, r: number, thick: number, h: number, rot = 0.5, roof = 0.35) => {
    for (let i = 0; i < sides; i++) {
      const a = ((i + rot) / sides) * TAU;
      const x = r * Math.cos(a);
      const y = r * Math.sin(a);
      tube(x, y, 0, h, thick, thick * 0.86, 8);
      tube(x, y, h, h + roof, thick * 1.12, 0.01, 8, { kind: 1, cap: false });
    }
  };
  return { out, box, tube, dome, mast, wall, towers };
}
type Kit = ReturnType<typeof createKit>;

/** One building per level of difficulty, from a watchtower (1) to the citadel on the peak (10) */
const FORTS: ((k: Kit) => void)[] = [
  // 1: watchtower
  (k) => {
    k.box(0, 0, 0, 1.3, 1.3, 0.16, { kind: 1, top: 0.92 });
    k.box(0, 0, 0.16, 0.62, 0.62, 1.05, { top: 0.74 });
    k.tube(0, 0, 1.21, 1.27, 0.56, 0.6, 8, { kind: 1 });
    k.tube(0, 0, 1.27, 1.55, 0.42, 0.4, 8);
    k.tube(0, 0, 1.55, 1.75, 0.52, 0.04, 8, { kind: 1, cap: false });
    k.mast(0, 0, 1.75, 0.6);
  },
  // 2: gun bunker
  (k) => {
    k.tube(0, 0, 0, 0.42, 1.12, 0.84, 8, { kind: 1 });
    k.tube(0, 0, 0.42, 0.78, 0.52, 0.44, 8);
    for (const a of [-0.35, 0.35]) k.box(0.62, a * 0.5, 0.56, 0.95, 0.07, 0.07, { kind: 2 });
    k.box(-0.72, 0, 0.2, 0.5, 0.7, 0.55, { top: 0.8 });
    k.mast(-0.72, 0, 0.75, 0.7);
  },
  // 3: radar station
  (k) => {
    k.box(-0.42, 0, 0, 0.8, 1.5, 0.55, { top: 0.94 });
    k.box(-0.42, -0.42, 0.55, 0.5, 0.36, 0.22);
    k.tube(0.52, 0.1, 0, 1.25, 0.26, 0.17, 6);
    k.tube(0.52, 0.1, 1.25, 1.36, 0.1, 0.16, 12, { kind: 1 });
    k.tube(0.52, 0.1, 1.36, 1.66, 0.16, 0.62, 14, { kind: 1, cap: false });
    k.mast(0.52, 0.1, 1.4, 0.55);
    k.box(0.5, -0.72, 0, 0.7, 0.4, 0.32);
  },
  // 4: barracks
  (k) => {
    for (const y of [-0.72, 0, 0.72]) {
      k.box(-0.12, y, 0, 1.35, 0.44, 0.42);
      k.box(-0.12, y, 0.42, 1.35, 0.44, 0.22, { topY: 0.08, top: 1, kind: 1 });
    }
    k.tube(0.92, -0.55, 0, 1.2, 0.22, 0.18, 6);
    k.tube(0.92, -0.55, 1.2, 1.42, 0.3, 0.26, 6);
    k.mast(0.92, -0.55, 1.42, 0.45);
    k.box(0.92, 0.5, 0, 0.36, 0.9, 0.5);
    k.wall(4, 1.62, 0.2, 0.07, 0.5, 0);
  },
  // 5: keep with four towers
  (k) => {
    k.wall(4, 1.52, 0.55, 0.16, 0.5);
    k.towers(4, 1.52, 0.26, 0.92, 0.5, 0.36);
    k.box(0, 0, 0, 1.0, 1.0, 0.95, { top: 0.88 });
    k.box(0, 0, 0.95, 0.66, 0.66, 0.55, { top: 0.9 });
    k.tube(0, 0, 1.5, 1.86, 0.46, 0.03, 4, { kind: 1, cap: false });
    k.mast(0, 0, 1.8, 0.5);
    k.box(0, -1.06, 0, 0.44, 0.28, 0.72);
  },
  // 6: power plant
  (k) => {
    const z = [0, 0.35, 0.72, 1.05, 1.25];
    const r = [0.48, 0.37, 0.3, 0.3, 0.335];
    for (const [x, y] of [[-0.62, 0.52], [-0.62, -0.52], [0.28, 0.74]]) {
      for (let i = 0; i < 4; i++) k.tube(x, y, z[i], z[i + 1], r[i], r[i + 1], 14, { kind: 1, cap: false });
    }
    k.box(0.55, -0.42, 0, 1.1, 0.85, 0.62);
    k.box(0.42, -0.42, 0.62, 0.6, 0.5, 0.34);
    k.tube(1.02, 0.42, 0, 1.75, 0.11, 0.075, 8, { kind: 1 });
    k.tube(1.02, 0.42, 1.5, 1.56, 0.13, 0.13, 8, { kind: 2 });
    k.box(0.1, 0.1, 0.28, 1.5, 0.08, 0.08, { kind: 2 });
    k.wall(6, 1.62, 0.16, 0.06, 0);
  },
  // 7: six-sided fortress
  (k) => {
    k.wall(6, 1.58, 0.62, 0.18, 0, 3);
    k.towers(6, 1.58, 0.25, 1.05, 0, 0.4);
    k.tube(0, 0, 0, 0.95, 0.92, 0.8, 6, { rot: 0 });
    k.tube(0, 0, 0.95, 1.55, 0.6, 0.5, 6, { rot: 0 });
    k.tube(0, 0, 1.55, 2.0, 0.34, 0.28, 6, { rot: 0 });
    k.tube(0, 0, 2.0, 2.4, 0.36, 0.02, 6, { rot: 0, kind: 1, cap: false });
    k.mast(0, 0, 2.3, 0.5);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * TAU;
      k.box(1.18 * Math.cos(a), 1.18 * Math.sin(a), 0.3, 0.75, 0.09, 0.1, { turn: a, kind: 1 });
    }
  },
  // 8: rocket base
  (k) => {
    k.wall(8, 1.66, 0.42, 0.12, 0.5, 6);
    for (const [x, y] of [[-0.72, 0.44], [-0.72, -0.5]]) {
      k.tube(x, y, 0, 0.3, 0.52, 0.5, 12);
      k.dome(x, y, 0.3, 0.5);
    }
    for (const [x, y] of [[0.34, 0.5], [0.34, -0.44], [1.02, 0.04]]) {
      k.tube(x, y, 0, 0.14, 0.36, 0.32, 8, { kind: 1 });
      k.tube(x, y, 0.14, 1.42, 0.145, 0.145, 10, { kind: 1 });
      k.tube(x, y, 1.42, 1.86, 0.145, 0.01, 10, { kind: 1, cap: false });
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * TAU;
        k.box(x + 0.21 * Math.cos(a), y + 0.21 * Math.sin(a), 0.14, 0.18, 0.02, 0.34, { turn: a, kind: 1, top: 0.4 });
      }
    }
    k.box(0.66, 0.04, 0, 0.22, 0.22, 2.25, { top: 0.7 });
    k.box(0.5, 0.28, 1.05, 0.42, 0.06, 0.06, { turn: 1.9, kind: 2 });
    k.mast(0.66, 0.04, 2.25, 0.5);
    k.towers(4, 1.66, 0.16, 0.75, 0.5, 0.2);
  },
  // 9: castle in four steps
  (k) => {
    k.wall(8, 1.72, 0.52, 0.16, 0.5, 6);
    k.towers(8, 1.72, 0.22, 0.95, 0.5, 0.42);
    const z = [0, 0.62, 1.16, 1.72, 2.3];
    const r = [1.18, 0.92, 0.68, 0.46];
    for (let i = 0; i < 4; i++) {
      k.tube(0, 0, z[i], z[i + 1], r[i], r[i] * 0.9, 8);
      if (i === 3) continue;
      for (let j = 0; j < 8; j += 1 + (i % 2)) {
        const a = ((j + 0.5) / 8) * TAU;
        const q = r[i] * 0.86;
        k.tube(q * Math.cos(a), q * Math.sin(a), z[i + 1] - 0.05, z[i + 1] + 0.3, 0.075, 0.06, 6, { kind: 1 });
        k.tube(q * Math.cos(a), q * Math.sin(a), z[i + 1] + 0.3, z[i + 1] + 0.52, 0.085, 0.005, 6, { kind: 1, cap: false });
      }
    }
    k.tube(0, 0, 2.3, 3.35, 0.3, 0.02, 8, { kind: 1, cap: false });
    k.mast(0, 0, 3.2, 0.5);
  },
  // 10: the citadel
  (k) => {
    k.wall(12, 1.62, 0.42, 0.14, 0.5, 9);
    k.towers(6, 1.62, 0.2, 1.0, 0.5, 0.5);
    const z = [0, 0.7, 1.35, 2.0, 2.7, 3.4];
    const r = [1.12, 0.92, 0.74, 0.56, 0.4];
    for (let i = 0; i < 5; i++) {
      k.tube(0, 0, z[i], z[i + 1], r[i], r[i] * 0.88, 12);
      k.tube(0, 0, z[i + 1] - 0.05, z[i + 1] + 0.02, r[i] * 0.98, r[i] * 0.98, 12, { kind: 2 });
    }
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * TAU;
      k.box(1.05 * Math.cos(a), 1.05 * Math.sin(a), 0, 0.3, 0.16, 2.6, { turn: a, top: 0.35, kind: 1 });
    }
    k.tube(0, 0, 3.4, 5.3, 0.26, 0.01, 8, { kind: 1, cap: false });
    k.mast(0, 0, 5.1, 0.7);
  },
];

/** Height of each level's building, in units of its size */
const FORT_HEIGHTS = [2.35, 1.45, 1.95, 1.87, 2.3, 1.75, 2.8, 2.75, 3.7, 5.8];
const levelIndex = (level: number) => clamp(Math.round(level), 1, MAX_LEVEL) - 1;
export const fortHeight = (level: number) => FORT_HEIGHTS[levelIndex(level)];

const shapes: (Float32Array | undefined)[] = [];
const fortShape = (level: number) => {
  const i = levelIndex(level);
  return (shapes[i] ??= (() => {
    const kit = createKit();
    FORTS[i](kit);
    return new Float32Array(kit.out);
  })());
};

/** The fortresses that stand on the mountain right now, as one list of triangles */
export function buildForts(levels: ReadonlyMap<number, number>): Float32Array {
  let size = 0;
  for (const level of levels.values()) size += fortShape(level).length;
  const out = new Float32Array(size);
  let o = 0;
  for (const [slot, level] of levels) {
    const shape = fortShape(level);
    const spot = spots[slot];
    const u = fortSize(level, slot);
    const turn = spot.angle + (((slot * 2.4) % 0.5) - 0.25);
    const c = Math.cos(turn);
    const s = Math.sin(turn);
    for (let i = 0; i < shape.length; i += FORT_STRIDE, o += FORT_STRIDE) {
      out[o] = spot.x + (shape[i] * c - shape[i + 1] * s) * u;
      out[o + 1] = spot.y + (shape[i] * s + shape[i + 1] * c) * u;
      out[o + 2] = spot.z - 0.002 + shape[i + 2] * u;
      out[o + 3] = shape[i + 3] * c - shape[i + 4] * s;
      out[o + 4] = shape[i + 3] * s + shape[i + 4] * c;
      for (let k = 5; k < 10; k++) out[o + k] = shape[i + k];
      out[o + 10] = slot;
      out[o + 11] = shape[i + 11];
    }
  }
  return out;
}

export function buildTank(): Float32Array {
  const k = createKit();
  k.box(0, 0, 0.14, 1.5, 0.66, 0.2, { top: 0.86, kind: 1 });
  k.box(0, 0.42, 0.04, 1.62, 0.22, 0.24, { kind: 1, top: 0.9 });
  k.box(0, -0.42, 0.04, 1.62, 0.22, 0.24, { kind: 1, top: 0.9 });
  k.tube(-0.08, 0, 0.34, 0.58, 0.36, 0.26, 8, { kind: 1 });
  k.box(0.7, 0, 0.42, 1.15, 0.075, 0.075, { kind: 2 });
  k.box(1.3, 0, 0.405, 0.16, 0.11, 0.11, { kind: 2 });
  k.box(-0.72, 0, 0.28, 0.1, 0.5, 0.12, { kind: 2 });
  k.mast(-0.3, 0.16, 0.58, 0.45, 0.03);
  return new Float32Array(k.out);
}
