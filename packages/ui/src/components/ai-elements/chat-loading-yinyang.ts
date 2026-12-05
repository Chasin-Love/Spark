import { SPARK_LOGO_DOTS } from "./spark-logo-dots.js";
// Spark yin-yang as dots. The loader morphs a rotating sphere of dots into this shape.
// Pure and deterministic so a test can check the shape without a browser.
export type YinYangDot = readonly [x: number, y: number, tone: number];

const CENTER = 10;
const RADIUS = 8.8;
const SPACING = 1.02;
const INNER_RADIUS = 7.9;
const RING_DOTS = 44;
export const YIN_TONE = 0.3;
/** Half-width of the shading range added on top of the two base tones. */
const SHADE = 0.14;
export const YANG_TONE = 1;

function tone(dx: number, dy: number): number {
  const half = RADIUS / 2;
  const inTop = Math.hypot(dx, dy + half) <= half;
  const inBottom = Math.hypot(dx, dy - half) <= half;
  // Eyes: a light dot in the dark bulb (top), a dark dot in the light bulb (bottom).
  if (Math.hypot(dx, dy + half) <= 1) return YANG_TONE;
  if (Math.hypot(dx, dy - half) <= 1) return YIN_TONE;
  const light = (dx > 0 && !inTop) || inBottom;
  // Shading: lit from the upper left. Light half stays bright (0.86-1), dark half 0.2-0.44,
  // plus a rim lift on the outer ring so the circle edge catches light.
  const lit = (-dx - dy) / (RADIUS * 2); // -0.5 .. 0.5
  const rim = Math.hypot(dx, dy) > RADIUS - 0.4 ? 0.08 : 0;
  return light
    ? Math.min(1, YANG_TONE - SHADE + 0.14 + lit * 0.28 + rim * 0.5)
    : Math.max(0.12, YIN_TONE + lit * 0.3 * 1 + rim);
}

export function buildYinYangDots(): YinYangDot[] {
  const dots: YinYangDot[] = [];
  // Outer ring so the circle reads clearly.
  for (let i = 0; i < RING_DOTS; i += 1) {
    const angle = (i / RING_DOTS) * Math.PI * 2;
    const dx = Math.cos(angle) * RADIUS;
    const dy = Math.sin(angle) * RADIUS;
    dots.push([CENTER + dx, CENTER + dy, tone(dx, dy)]);
  }
  const rows = Math.floor((INNER_RADIUS * 2) / SPACING);
  for (let row = 0; row <= rows; row += 1) {
    const dy = -INNER_RADIUS + row * SPACING;
    const offset = row % 2 ? SPACING / 2 : 0;
    for (let dx = -INNER_RADIUS + offset; dx <= INNER_RADIUS; dx += SPACING) {
      if (Math.hypot(dx, dy) > INNER_RADIUS) continue;
      dots.push([CENTER + dx, CENTER + dy, tone(dx, dy)]);
    }
  }
  return dots;
}

export const YIN_YANG_DOTS: readonly YinYangDot[] = buildYinYangDots();

// ---- Frame maths (pure; the component only applies the result) ----
export const ORB_POINT_COUNT = 240;
export type LoaderDot = readonly [x: number, y: number, r: number, opacity: number];

/**
 * Finished shape. The clean shaded yin-yang reads best at 20px. The real logo sampled into dots
 * (spark-logo-dots.ts) is kept ready: set this to true to use it (it builds as one group).
 */
const USE_REAL_LOGO_DOTS = false;
const FINAL_SHAPE: readonly YinYangDot[] = USE_REAL_LOGO_DOTS ? SPARK_LOGO_DOTS : YIN_YANG_DOTS;
const RING_COUNT = USE_REAL_LOGO_DOTS ? 0 : RING_DOTS;

type Group = "ring" | "light" | "dark";
interface TargetInfo {
  point: YinYangDot;
  group: Group;
  /** Eye dot: first part of its half, then lights up as the small dot. */
  eye: boolean;
  /** Pre-eye tone (the colour of the half the eye sits in). */
  halfTone: number;
  /** 0..1 order inside its stage: clockwise from the top, so the shape grows around itself. */
  order: number;
}

function describeTarget(point: YinYangDot, shapeIndex: number): TargetInfo {
  const dx = point[0] - CENTER;
  const dy = point[1] - CENTER;
  // Clockwise angle from 12 o'clock, 0..1.
  const clock = (((Math.atan2(dx, -dy) / (Math.PI * 2)) % 1) + 1) % 1;
  if (shapeIndex < RING_COUNT) {
    return { point, group: "ring", eye: false, halfTone: point[2], order: clock };
  }
  const half = RADIUS / 2;
  const topEye = Math.hypot(dx, dy + half) <= 1;
  const bottomEye = Math.hypot(dx, dy - half) <= 1;
  const eye = topEye || bottomEye;
  // The top eye is light inside the dark bulb; the bottom eye is dark inside the light bulb.
  const group: Group = eye ? (topEye ? "dark" : "light") : point[2] > 0.55 ? "light" : "dark";
  const halfTone = eye ? (topEye ? YIN_TONE : YANG_TONE) : point[2];
  return { point, group, eye, halfTone, order: clock };
}

const ORB_TARGETS = new Map<number, TargetInfo>(
  FINAL_SHAPE.map((point, index) => [
    Math.floor((index * ORB_POINT_COUNT) / FINAL_SHAPE.length),
    describeTarget(point, index),
  ]),
);
const ORB_DOT_COUNT = ORB_POINT_COUNT;

const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const easeOrbMorph = (t: number) =>
  t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
const easeInOut = (t: number) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3);
const easeOutBack = (t: number) => {
  const c1 = 1.9;
  return 1 + (c1 + 1) * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
};
/** Deterministic pseudo-random 0..1 per dot and purpose, so every frame is reproducible. */
const rnd = (index: number, salt: number) => {
  const x = Math.sin(index * 12.9898 + salt * 78.233) * 43758.5453;
  return x - Math.floor(x);
};

// ---- Five acts (ms) ----
// 1 void: almost nothing, a few faint dots.
// 2 storm: dots burst out and whirl, light dots one way, dark dots the other.
// 3 conflict: two camps, light and dark, surge together, clash, recoil and swap sides.
// 4 turning point: the chaos is drawn into a spiral and falls into the yin-yang.
// 5 balance: small dots, the outline closes, a calm, then everything scatters back to the void.
const STORM_START = 900;
const CONFLICT_START = 3700;
const VORTEX_START = 6800;
const BALANCE_START = 8500;
const EYES_START = 8700;
const EYES_END = 9350;
const OUTLINE_START = 8800;
const OUTLINE_END = 9900;
const COLLAPSE_START = 10900;
const COLLAPSE_END = 11900;
export const LOADER_CYCLE_MS = 12600;

/** 0 = void/storm/conflict, 1 = the finished yin-yang (used for the glow). */
export function loaderMorph(elapsed: number): number {
  if (elapsed < VORTEX_START) return 0;
  if (elapsed < BALANCE_START) return easeOrbMorph(clamp01((elapsed - VORTEX_START) / (BALANCE_START - VORTEX_START)));
  if (elapsed < COLLAPSE_START) return 1;
  if (elapsed < COLLAPSE_END) return 1 - easeOrbMorph((elapsed - COLLAPSE_START) / (COLLAPSE_END - COLLAPSE_START));
  return 0;
}

/** Static final shape, used for reduced motion. */
export function staticLoaderDots(): LoaderDot[] {
  return Array.from({ length: ORB_DOT_COUNT }, (_, index) => {
    const target = ORB_TARGETS.get(index);
    return target
      ? ([target.point[0], target.point[1], 0.5 + target.point[2] * 0.1, softTone(target.point[2])] as const)
      : ([10, 10, 0.5, 0] as const);
  });
}

/** Local 0..1 progress of one dot inside a stage window, staggered by its order. */
function staged(elapsed: number, start: number, end: number, order: number, durMs: number): number {
  const dotStart = start + Math.max(0, end - start - durMs) * order;
  return clamp01((elapsed - dotStart) / durMs);
}

type State = [x: number, y: number, r: number, o: number];

/** Softer whites and deeper darks: one gentle curve for every opacity the loader draws. */
const softTone = (o: number) => 0.84 * Math.pow(clamp01(o), 1.2);

/** How lively the dots are over the story: wild in the storm, calm but never still in balance. */
function livelyAmount(t: number): number {
  if (t < STORM_START) return 0.5;
  if (t < VORTEX_START) return 1;
  if (t < BALANCE_START) return lerp(1, 0.18, easeInOut((t - VORTEX_START) / (BALANCE_START - VORTEX_START)));
  // Balance: the shape stays crisp, so the random wobble is small; the life comes from coherent motion.
  if (t < OUTLINE_END) return 0.18;
  if (t < COLLAPSE_START) return lerp(0.18, 0.1, clamp01((t - OUTLINE_END) / 500));
  return lerp(0.1, 0.9, clamp01((t - COLLAPSE_START) / 400));
}

/** Organic life per dot: two slow wobbles, a private breathing rhythm and a shimmer. */
function alive(index: number, t: number, amount: number, state: State): State {
  const sec = t / 1000;
  const f1 = 0.8 + 1.6 * rnd(index, 20);
  const f2 = 1.7 + 2.6 * rnd(index, 21);
  const p1 = rnd(index, 22) * 6.283;
  const p2 = rnd(index, 23) * 6.283;
  const reach = 0.5 * amount;
  const dx = reach * (Math.sin(sec * f1 + p1) + 0.6 * Math.sin(sec * f2 + p2));
  const dy = reach * (Math.cos(sec * f1 * 0.9 + p2) + 0.6 * Math.sin(sec * f2 * 1.1 + p1));
  const breath = 1 + (0.1 + 0.16 * amount) * Math.sin(sec * (1.3 + 1.7 * rnd(index, 24)) + p1);
  const shimmer = 1 + (0.03 + 0.04 * clamp01((amount - 0.07) / 0.11)) * Math.sin(sec * (3 + 4 * rnd(index, 25)) + p2);
  return [state[0] + dx, state[1] + dy, state[2] * breath, state[3] * shimmer];
}

/** Light dots (true) are bright, dark dots are faint. Mapped dots follow their target's tone. */
function isLight(index: number): boolean {
  const info = ORB_TARGETS.get(index);
  return info ? info.point[2] > 0.55 : index % 2 === 0;
}

function baseOpacity(index: number, light: boolean): number {
  return light ? 0.8 + 0.2 * rnd(index, 1) : 0.1 + 0.2 * rnd(index, 1);
}

function voidState(index: number, t: number): State {
  const isVoid = rnd(index, 9) < 0.055;
  const radius = 1.5 + 4.5 * rnd(index, 10);
  const angle = rnd(index, 11) * Math.PI * 2 + (t / 1000) * (rnd(index, 12) - 0.5) * 0.5;
  const twinkle = 0.5 + 0.5 * Math.sin(t / 700 + rnd(index, 13) * 6.28);
  return [
    10 + radius * Math.cos(angle),
    10 + radius * Math.sin(angle),
    0.3 + 0.15 * rnd(index, 14),
    isVoid ? 0.12 + 0.16 * twinkle : 0,
  ];
}

/** Act 2: a burst from the centre, then wild whirling. Light turns one way, dark the other. */
function stormState(index: number, t: number): State {
  const light = isLight(index);
  const burst = easeOutCubic(clamp01((t - STORM_START) / 900));
  const reach = 0.6 + 8.8 * Math.pow(rnd(index, 2), 0.85);
  const speed = (3 + 5 * rnd(index, 3)) * (light ? 1 : -1);
  const phi = rnd(index, 4) * Math.PI * 2 + speed * (t / 1000);
  const wobble = 1 + 0.22 * Math.sin((t / 1000) * (2 + 4 * rnd(index, 5)) + rnd(index, 6) * 6.28);
  const radius = Math.min(9.4, reach * burst * wobble);
  const flicker = 0.72 + 0.28 * Math.sin((t / 1000) * (9 + 6 * rnd(index, 7)) + rnd(index, 8) * 6.28);
  return [
    10 + radius * Math.cos(phi),
    10 + radius * Math.sin(phi) + 0.6 * Math.sin((t / 1000) * 7 + rnd(index, 15) * 6.28),
    (light ? 0.3 : 0.28) + 0.3 * rnd(index, 16),
    baseOpacity(index, light) * flicker,
  ];
}

/** Act 3: light and dark camps surge at each other, clash, recoil and swap sides. */
function conflictState(index: number, t: number): State {
  const light = isLight(index);
  const v = clamp01((t - CONFLICT_START) / (VORTEX_START - CONFLICT_START));
  const distance = 1 + 4.2 * (0.5 + 0.5 * Math.sin(Math.PI * 3 * v - Math.PI / 2));
  const theta = -Math.PI / 2 + Math.PI * easeInOut(clamp01((v - 0.4) / 0.35)) + 0.25 * Math.sin(v * 9);
  const side = light ? 1 : -1;
  const cx = 10 + Math.cos(theta) * distance * side;
  const cy = 10 + Math.sin(theta) * distance * side;
  const cloud = (2.2 + 2.6 * rnd(index, 3)) * (0.8 + 0.2 * Math.sin(v * 11 + rnd(index, 4) * 6.28));
  const psi = rnd(index, 4) * Math.PI * 2 + side * (1.6 + 2 * rnd(index, 3)) * (t / 1000);
  const storm = stormState(index, t);
  // In the clash (camps overlapping) the dots flicker hard.
  const clash = distance < 2.2 ? 0.55 + 0.45 * Math.abs(Math.sin((t / 1000) * 14 + rnd(index, 8) * 6.28)) : 1;
  return [cx + cloud * Math.cos(psi), cy + cloud * Math.sin(psi), storm[2], baseOpacity(index, light) * clash];
}

/** Everything the dot does before the vortex: void, then storm, then conflict. */
function chaosState(index: number, t: number): State {
  const calm = voidState(index, t);
  const storm = stormState(index, t);
  const conflict = conflictState(index, t);
  const toConflict = easeInOut(clamp01((t - CONFLICT_START) / 500));
  const wild: State = [
    lerp(storm[0], conflict[0], toConflict),
    lerp(storm[1], conflict[1], toConflict),
    lerp(storm[2], conflict[2], toConflict),
    lerp(storm[3], conflict[3], toConflict),
  ];
  const burst = easeOutCubic(clamp01((t - STORM_START) / 900));
  return [
    lerp(calm[0], wild[0], burst),
    lerp(calm[1], wild[1], burst),
    lerp(calm[2], wild[2], burst),
    lerp(calm[3], wild[3], burst),
  ];
}

export function loaderFrame(_now: number, elapsed: number): LoaderDot[] {
  const t = elapsed;
  const breathe = t >= BALANCE_START && t < COLLAPSE_START ? 1 + Math.sin(t / 700) * 0.012 : 1;
  return Array.from({ length: ORB_DOT_COUNT }, (_, index) => {
    const info = ORB_TARGETS.get(index);
    if (t < VORTEX_START || (!info && t >= VORTEX_START)) {
      const chaos = chaosState(index, t);
      if (!info && t >= VORTEX_START) {
        // Spare dots are drawn toward the centre and vanish in the vortex.
        const w = easeInOut(clamp01((t - VORTEX_START) / (BALANCE_START - VORTEX_START)));
        return [lerp(chaos[0], 10, w), lerp(chaos[1], 10, w), chaos[2], chaos[3] * (1 - w)] as const;
      }
      if (t >= COLLAPSE_START) return collapse(index, t, voidState(index, t), chaos);
      return chaos;
    }
    const target = info!;
    const [tx0, ty0, finalTone] = target.point;
    const ring = target.group === "ring";
    const vortex = easeInOut(clamp01((t - VORTEX_START - 450 * rnd(index, 26)) / (BALANCE_START - VORTEX_START - 450)));
    // Vortex: the chaos is drawn along a spiral into the final place.
    const closeT = ring ? staged(t, OUTLINE_START, OUTLINE_END, target.order, 620) : 0;
    const outward = ring ? lerp(1.2, 1, easeOutBack(closeT)) : 1;
    // Each outline bead swings in from behind along the circle and settles with a small spring.
    const swing = -0.9 * Math.sin(Math.PI * closeT) * (1 - closeT);
    const sc = Math.cos(swing);
    const ss = Math.sin(swing);
    const bx = (tx0 - 10) * outward;
    const by = (ty0 - 10) * outward;
    const rx = bx * sc - by * ss;
    const ry = bx * ss + by * sc;
    const tx = 10 + rx * breathe;
    const ty = 10 + ry * breathe;
    const src = chaosState(index, Math.min(t, VORTEX_START + 400));
    let tone = finalTone;
    let pop = 0;
    let radiusScale = 1;
    if (ring) {
      const close = closeT;
      tone = finalTone * (0.45 + 0.55 * clamp01(close * 2));
      radiusScale = 0.9 + 0.1 * clamp01(close * 2);
    } else if (target.eye) {
      const te = staged(t, EYES_START, EYES_END, 0, 650);
      tone = target.halfTone + (finalTone - target.halfTone) * easeOrbMorph(te);
      pop = Math.sin(Math.PI * te) * 0.55;
    }
    const arrive = vortex;
    // Spiral in: radius and angle both travel, with one extra turn (light one way, dark the other).
    const r0 = Math.hypot(src[0] - 10, src[1] - 10);
    const a0 = Math.atan2(src[1] - 10, src[0] - 10);
    const r1 = Math.hypot(tx - 10, ty - 10);
    let a1 = Math.atan2(ty - 10, tx - 10);
    while (a1 - a0 > Math.PI) a1 -= Math.PI * 2;
    while (a1 - a0 < -Math.PI) a1 += Math.PI * 2;
    a1 += (isLight(index) ? 1 : -1) * Math.PI * 2;
    const swirlR = lerp(r0, r1, arrive);
    const swirlA = lerp(a0, a1, arrive);
    const x = 10 + swirlR * Math.cos(swirlA);
    const y = 10 + swirlR * Math.sin(swirlA);
    const radius = lerp(src[2], (0.5 + tone * 0.1) * (1 + pop) * radiusScale, arrive);
    const opacity = lerp(src[3], tone, arrive);
    let state: State = [x, y, radius, opacity];
    if (t >= OUTLINE_START) state = balanceLife(index, t, target, state);
    if (t >= COLLAPSE_START) return collapse(index, t, voidState(index, t), state);
    return state;
  }).map((state, index) => {
    const living = alive(index, t, livelyAmount(t), [state[0], state[1], state[2], state[3]]);
    return [living[0], living[1], Math.max(0, living[2]), softTone(clamp01(living[3]))] as const;
  });
}

/**
 * Tension: the two halves are two forces. While the outline closes they wind up against each
 * other (light one way, dark the other); at rest the wind-up builds, snaps back with an overshoot
 * and starts again, so the balance is held in tension, never a dead stop. 0.28 rad at most.
 */
const TENSION_MAX = 0.28;
const TENSION_PERIOD = 1500;
function tension(t: number): number {
  if (t < OUTLINE_START) return 0;
  if (t < OUTLINE_END) return TENSION_MAX * Math.pow((t - OUTLINE_START) / (OUTLINE_END - OUTLINE_START), 2);
  const s = ((t - OUTLINE_END) / TENSION_PERIOD + 0.7) % 1;
  if (s < 0.7) return TENSION_MAX * Math.pow(s / 0.7, 2.2);
  const u = (s - 0.7) / 0.3;
  return TENSION_MAX * (1 - u) * (1 - u) * Math.cos(u * 9);
}

function balanceLife(index: number, t: number, target: TargetInfo, from: State): State {
  const tw = tension(t);
  const load = tw / TENSION_MAX;
  const ring = target.group === "ring";
  const rn = Math.min(1, Math.hypot(from[0] - 10, from[1] - 10) / RADIUS);
  const dir = target.group === "light" ? 1 : -1;
  const rot = ring ? -0.4 * tw : dir * tw * (1 - 0.5 * rn);
  const squeeze = ring ? 1 : 1 - 0.05 * load;
  const cosR = Math.cos(rot);
  const sinR = Math.sin(rot);
  const rx = (from[0] - 10) * squeeze;
  const ry = (from[1] - 10) * squeeze;
  let radiusScale = 1;
  let toneScale = 1;
  if (target.group === "light") {
    radiusScale = 1 + 0.08 * load;
    toneScale = 1 + 0.03 * load;
  } else if (target.group === "dark") {
    radiusScale = 1 - 0.08 * load;
    toneScale = 1 - 0.1 * load;
  } else {
    // A fast ripple runs around the outline, so the ring looks charged.
    const ang = Math.atan2(from[1] - 10, from[0] - 10);
    radiusScale = 1 + 0.2 * Math.sin(ang * 3 - t / 240);
  }
  if (target.eye) radiusScale *= 1 + 0.12 * load * (target.group === "light" ? 1 : -1);
  return [10 + rx * cosR - ry * sinR, 10 + rx * sinR + ry * cosR, from[2] * radiusScale, from[3] * toneScale];
}

/** Act 5 end: every dot scatters outward and fades; the void dots settle where the void starts. */
function collapse(index: number, t: number, calm: State, from: State): State {
  if (t >= COLLAPSE_END) return calm;
  const span = COLLAPSE_END - COLLAPSE_START;
  const c = clamp01((t - COLLAPSE_START - 0.4 * span * rnd(index, 5)) / (0.6 * span));
  const e = c * c * (3 - 2 * c);
  const angle = Math.atan2(from[1] - 10, from[0] - 10) + (rnd(index, 6) - 0.5) * 1.6 * e;
  const reach = 9.5 + 3 * rnd(index, 7);
  const isVoid = calm[3] > 0;
  const toX = isVoid ? calm[0] : 10 + reach * Math.cos(angle);
  const toY = isVoid ? calm[1] : 10 + reach * Math.sin(angle);
  const toR = isVoid ? calm[2] : 0.3;
  const toO = isVoid ? calm[3] : 0;
  const k = isVoid ? e : Math.pow(e, 1.2);
  return [lerp(from[0], toX, k), lerp(from[1], toY, k), lerp(from[2], toR, k), lerp(from[3], toO, k)];
}
