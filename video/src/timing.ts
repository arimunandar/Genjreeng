// Timing helpers shared by the SVG and the three.js drummer.
import { HITS, Hit, Kit } from "./choreo";

export const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
export const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
export const easeOut = (x: number) => 1 - (1 - x) ** 2; // fastest at x = 0, i.e. at the moment of contact
export const easeInOut = (x: number) => x * x * (3 - 2 * x);

// Last item with item.t <= t, and the one after it.
export const around = <T extends { t: number }>(list: T[], t: number) => {
  let i = -1;
  while (i + 1 < list.length && list[i + 1].t <= t) i++;
  return { prev: list[i] as T | undefined, next: list[i + 1] as T | undefined };
};

// Stroke height 0..1: 0 exactly on each hit, a sharp rebound after it, a sharp drop into the next.
// Fast notes get small strokes, loud notes get big ones.
export const strokeLift = (hits: Hit[], t: number) => {
  const { prev, next } = around(hits, t);
  const gap = prev && next ? next.t - prev.t : Infinity;
  const size = (h: Hit) => Math.min(1, 0.3 + gap * 2.5) * (0.6 + 0.4 * h.v);
  const up = Math.min(0.11, gap * 0.4);
  const down = Math.min(0.09, gap * 0.45);
  const rise = prev ? size(next ?? prev) * easeOut(clamp01((t - prev.t) / up)) : 1;
  const fall = next ? size(next) * easeOut(clamp01((next.t - t) / down)) : 1;
  return { lift: Math.min(rise, fall), prev, next, gap, down };
};

// Time since the last hit on a kit piece, and how loud it was.
const BY_KIT = Object.fromEntries(
  ["kick", "snare", "hat", "tom1", "tom2", "floor", "ride", "crashL", "crashR"].map((k) => [k, HITS.filter((h) => h.kit === k)]),
) as Record<Kit, Hit[]>;
export const since = (kit: Kit, t: number) => {
  const { prev } = around(BY_KIT[kit], t);
  return prev ? { dt: t - prev.t, v: prev.v } : { dt: Infinity, v: 0 };
};
// Decaying response to the last hit on a piece: about 0.4..0.8 on the hit, fading over ~0.15 s.
export const flash = (kit: Kit, t: number) => {
  const { dt, v } = since(kit, t);
  return Number.isFinite(dt) ? (0.4 + 0.4 * v) * Math.exp(-dt * 18) : 0;
};
