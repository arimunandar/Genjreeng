// Music-video camera: a new shot every 4 beats, each a slow move with a little handheld sway.
import events from "../public/events.json";
import { easeInOut, flash, lerp } from "./timing";

export type V3 = [number, number, number];
type Shot = { from: V3; to: V3; lookFrom: V3; lookTo: V3; fov: number };

const KIT: V3 = [0, 5.2, 1.2];
const orbit = (deg: number, r: number, y: number): V3 => [
  KIT[0] + r * Math.sin((deg * Math.PI) / 180), y, KIT[2] + r * Math.cos((deg * Math.PI) / 180),
];

const SHOTS: Shot[] = [
  { from: [0, 7.5, 25], to: [0, 6.8, 20], lookFrom: KIT, lookTo: KIT, fov: 40 }, // wide, push in
  { from: orbit(30, 19, 8.5), to: orbit(55, 17, 7.5), lookFrom: KIT, lookTo: KIT, fov: 40 }, // 3/4 orbit
  { from: [5.5, 2.8, 15], to: [4, 3.2, 13], lookFrom: [0.3, 5, 1.2], lookTo: [0.3, 5.3, 1.2], fov: 42 }, // low, kick + snare
  { from: [-1.8, 6.9, 9.5], to: [-1.2, 6.8, 8.2], lookFrom: [0.2, 6.4, 1], lookTo: [0.2, 6.6, 1], fov: 40 }, // close, face + hands (between crash and toms)
  { from: [1.5, 20, 6], to: [-1, 19, 4], lookFrom: [0, 4.6, 1.2], lookTo: [0, 4.6, 1.2], fov: 40 }, // overhead
  { from: [-4, 11, -9], to: [3.5, 11, -9], lookFrom: [0, 5.2, 2.5], lookTo: [0, 5.2, 2.5], fov: 42 }, // behind the drummer
];

const BEATS_PER_SHOT = 4;
const CUTS = [0, ...events.beats.filter((_, i) => i > 0 && i % BEATS_PER_SHOT === 0), events.duration];

export const FIRST_CUT = CUTS[1];

const lerp3 = (a: V3, b: V3, k: number): V3 => [lerp(a[0], b[0], k), lerp(a[1], b[1], k), lerp(a[2], b[2], k)];

export const cameraAt = (t: number) => {
  let i = 0;
  while (i + 2 < CUTS.length && CUTS[i + 1] <= t) i++;
  const shot = SHOTS[i % SHOTS.length];
  const k = easeInOut(Math.min(1, Math.max(0, (t - CUTS[i]) / (CUTS[i + 1] - CUTS[i]))));
  const crash = Math.max(flash("crashL", t), flash("crashR", t));
  // Handheld sway plus a short shake on crashes.
  const shake: V3 = [
    0.05 * Math.sin(t * 1.3) + 0.12 * crash * Math.sin(t * 61),
    0.04 * Math.sin(t * 1.7 + 1) + 0.12 * crash * Math.sin(t * 53 + 2),
    0,
  ];
  const p = lerp3(shot.from, shot.to, k);
  return {
    position: [p[0] + shake[0], p[1] + shake[1], p[2]] as V3,
    look: lerp3(shot.lookFrom, shot.lookTo, k),
    fov: shot.fov - 1.5 * flash("kick", t), // small zoom punch on each kick
  };
};
