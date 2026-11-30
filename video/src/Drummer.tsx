import type React from "react";
import { AbsoluteFill, Audio, staticFile, useCurrentFrame } from "remotion";
import events from "../public/events.json";
import { ARM_HITS, Arm, Hit, KICKS, Kit } from "./choreo";
import { around, clamp01, easeInOut, flash, lerp, since, strokeLift } from "./timing";

import { FPS } from "./choreo";
export { FPS };

type Vec = [number, number];
type V3 = [number, number, number];
// Hand position and stick direction on screen (degrees, SVG y-down: 0 = right, 90 = down).
type Pose = { hand: Vec; angle: number };
type HandKit = Exclude<Kit, "kick">;

const STICK = 165;
const UPPER = 145;
const FORE = 140;
const BEND: Record<Arm, 1 | -1> = { L: 1, R: -1 }; // elbows point outward and down
const PITCH = 20; // camera looks down 20 degrees
const GROUND_Y = 1560; // screen y of the floor under the drummer

const OUTLINE = "#2b1d2e";
const SKIN = "#f2a36b";
const SKIN_DARK = "#d9824c";
const SHIRT = "#2f9e8f";
const SHIRT_DARK = "#24786d";
const PANTS = "#3f5a8a";
const SHELL = "#d93b3b";
const SHELL_DARK = "#a82a2a";
const HEAD = "#f3eee4";
const METAL = "#a9b1c2";
const BRASS = "#f4c542";
const BRASS_DARK = "#c99a22";

// World: x toward the drummer's left, y up, z toward the audience. Floor at y = 0, hips at x = z = 0.
// Arm L is the drummer's right hand (world -x), arm R the left hand.
const DRUMS: Record<"tom1" | "tom2" | "snare" | "floor", { c: V3; r: number; shell: number }> = {
  tom1: { c: [85, 470, 230], r: 72, shell: 85 },
  tom2: { c: [-85, 470, 230], r: 72, shell: 85 },
  snare: { c: [190, 400, 130], r: 82, shell: 45 },
  floor: { c: [-250, 380, 150], r: 105, shell: 160 },
};
const CYMBALS: Record<"hat" | "crashL" | "crashR" | "ride", { c: V3; r: number; swing: number }> = {
  hat: { c: [330, 520, 150], r: 95, swing: 3 },
  crashL: { c: [-300, 790, 220], r: 120, swing: 9 },
  crashR: { c: [300, 780, 230], r: 120, swing: 9 },
  ride: { c: [-360, 610, 110], r: 130, swing: 3 },
};
const KICK = { c: [0, 200, 380] as V3, r: 200, length: 280 }; // c is the centre of the front head
const SHOULDER3: Record<Arm, V3> = { L: [-100, 700, 0], R: [100, 700, 0] };
const HOME: Record<Arm, HandKit> = { L: "snare", R: "hat" };

const lerpV = (a: Vec, b: Vec, k: number): Vec => [lerp(a[0], b[0], k), lerp(a[1], b[1], k)];
const wrap = (d: number) => ((((d + 180) % 360) + 360) % 360) - 180;
const lerpAngle = (a: number, b: number, k: number) => a + wrap(b - a) * k;
const rad = (deg: number) => (deg * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;
const dir = (d: number): Vec => [Math.cos(rad(d)), Math.sin(rad(d))];

// Stick pose for hitting `tip` from `shoulder`: the hand sits at a comfortable bent-arm distance,
// STICK away from the tip, on the higher side so the stick comes down onto the drum.
const solveStrike = (s: Vec, tip: Vec): Pose => {
  const reach = UPPER + FORE;
  const D = Math.hypot(tip[0] - s[0], tip[1] - s[1]);
  const d = Math.min(Math.max(0.72 * reach, D - STICK + 1, 60), 0.97 * reach, D + STICK - 1);
  const a = (d * d - STICK * STICK + D * D) / (2 * D);
  const h = Math.sqrt(Math.max(0, d * d - a * a));
  const u: Vec = [(tip[0] - s[0]) / D, (tip[1] - s[1]) / D];
  const base: Vec = [s[0] + a * u[0], s[1] + a * u[1]];
  const c1: Vec = [base[0] - h * u[1], base[1] + h * u[0]];
  const c2: Vec = [base[0] + h * u[1], base[1] - h * u[0]];
  const hand = c1[1] < c2[1] ? c1 : c2;
  return { hand, angle: deg(Math.atan2(tip[1] - hand[1], tip[0] - hand[0])) };
};

// Camera turned `yaw` degrees around the drummer and tilted PITCH degrees down (orthographic).
const makeView = (yaw: number) => {
  const c = Math.cos(rad(yaw));
  const s = Math.sin(rad(yaw));
  const sp = Math.sin(rad(PITCH));
  const cp = Math.cos(rad(PITCH));
  const rot = (p: V3) => ({ x: p[0] * c + p[2] * s, d: -p[0] * s + p[2] * c });
  // Centre the kit horizontally in the frame.
  const xs = [
    ...[...Object.values(DRUMS), ...Object.values(CYMBALS)].flatMap((k) => [rot(k.c).x - k.r, rot(k.c).x + k.r]),
    rot(KICK.c).x - KICK.r, rot(KICK.c).x + KICK.r,
  ];
  const cx = 540 - (Math.min(...xs) + Math.max(...xs)) / 2;
  const P = (p: V3): Vec => {
    const r = rot(p);
    return [cx + r.x, GROUND_Y - p[1] * cp + r.d * sp];
  };
  const depth = (p: V3) => rot(p).d; // larger = nearer the camera

  // Sticks hit the part of each head nearest the drummer.
  const tip3 = (kit: HandKit): V3 => {
    const k = kit in DRUMS ? DRUMS[kit as keyof typeof DRUMS] : CYMBALS[kit as keyof typeof CYMBALS];
    const f = (kit in DRUMS ? 0.45 : 0.7) * k.r;
    const n = Math.hypot(k.c[0], k.c[2]) || 1;
    return [k.c[0] - (f * k.c[0]) / n, k.c[1], k.c[2] - (f * k.c[2]) / n];
  };
  const kits: HandKit[] = ["snare", "hat", "tom1", "tom2", "floor", "ride", "crashL", "crashR"];
  const shoulders = { L: P(SHOULDER3.L), R: P(SHOULDER3.R) };
  const tips = Object.fromEntries(kits.map((k) => [k, P(tip3(k))])) as Record<HandKit, Vec>;
  const strikes = {
    L: Object.fromEntries(kits.map((k) => [k, solveStrike(shoulders.L, tips[k])])),
    R: Object.fromEntries(kits.map((k) => [k, solveStrike(shoulders.R, tips[k])])),
  } as Record<Arm, Record<HandKit, Pose>>;
  return { c, s, sp, cp, P, depth, shoulders, tips, strikes, yaw };
};
type View = ReturnType<typeof makeView>;
const VIEWS = new Map<number, View>();
const viewFor = (yaw: number) => {
  if (!VIEWS.has(yaw)) VIEWS.set(yaw, makeView(yaw));
  return VIEWS.get(yaw)!;
};

// Raised pose: the wrist turns the stick up toward vertical; the hand rises a little.
const raise = (p: Pose, s: Vec): Pose => {
  const toUp = wrap(270 - p.angle);
  const angle = p.angle + Math.sign(toUp) * Math.min(Math.abs(toUp), 70);
  return { hand: [lerp(p.hand[0], s[0], 0.12), p.hand[1] - 40], angle };
};

const blend = (a: Pose, b: Pose, k: number): Pose => ({
  hand: lerpV(a.hand, b.hand, k),
  angle: lerpAngle(a.angle, b.angle, k),
});

const armPose = (v: View, arm: Arm, t: number, bob: number): Pose => {
  const { lift, prev, next, gap, down } = strokeLift(ARM_HITS[arm], t);
  const from = (prev ?? next)?.kit as HandKit | undefined;
  const to = (next ?? prev)?.kit as HandKit | undefined;
  const s = v.shoulders[arm];

  // Travel to the next drum during the gap, arriving just before the downstroke.
  const k = prev && next ? easeInOut(clamp01((t - prev.t) / Math.max(1e-3, gap - down))) : 0;
  const strike = blend(v.strikes[arm][from ?? HOME[arm]], v.strikes[arm][to ?? HOME[arm]], k);
  const active = blend(strike, raise(strike, s), lift);

  // With nothing to play for a while, relax over the home drum and nod with the beat.
  const homeStrike = v.strikes[arm][HOME[arm]];
  const home = blend(homeStrike, raise(homeStrike, s), 0.55);
  home.hand = [home.hand[0], home.hand[1] + bob * 0.5];
  const quiet = Math.min(prev ? t - prev.t : Infinity, next ? next.t - t : Infinity);
  return blend(active, home, clamp01((quiet - 0.5) / 0.4));
};

// Two-bone IK: elbow position for a shoulder and a hand.
const elbow = (s: Vec, h: Vec, bend: 1 | -1): Vec => {
  const dx = h[0] - s[0];
  const dy = h[1] - s[1];
  const d = Math.max(1, Math.min(Math.hypot(dx, dy), (UPPER + FORE) * 0.999));
  const a = Math.acos(clamp01((UPPER * UPPER + d * d - FORE * FORE) / (2 * UPPER * d)));
  const base = Math.atan2(dy, dx) + bend * a;
  return [s[0] + UPPER * Math.cos(base), s[1] + UPPER * Math.sin(base)];
};

// Fist wrapped around the stick: local x runs along the stick, fingers face the camera.
const Fist = ({ pose }: { pose: Pose }) => {
  const flip = Math.cos(rad(pose.angle)) < 0 ? -1 : 1;
  return (
    <g transform={`translate(${pose.hand[0]} ${pose.hand[1]}) rotate(${pose.angle}) scale(1 ${flip})`} stroke={OUTLINE} strokeWidth={4} strokeLinecap="round">
      <rect x={-21} y={-22} width={42} height={46} rx={17} fill={SKIN} />
      <path d="M-10 6 L-10 21 M1 6 L1 22 M12 6 L12 20" strokeWidth={3} fill="none" />
      <ellipse cx={5} cy={-15} rx={14} ry={8} fill={SKIN} />
    </g>
  );
};

const ArmView = ({ arm, pose, shoulder }: { arm: Arm; pose: Pose; shoulder: Vec }) => {
  const e = elbow(shoulder, pose.hand, BEND[arm]);
  const d = dir(pose.angle);
  const n: Vec = [-d[1], d[0]];
  const butt: Vec = [pose.hand[0] - 32 * d[0], pose.hand[1] - 32 * d[1]];
  const tip: Vec = [pose.hand[0] + STICK * d[0], pose.hand[1] + STICK * d[1]];
  const stick = [
    [butt[0] + 7 * n[0], butt[1] + 7 * n[1]],
    [tip[0] + 3.5 * n[0], tip[1] + 3.5 * n[1]],
    [tip[0] - 3.5 * n[0], tip[1] - 3.5 * n[1]],
    [butt[0] - 7 * n[0], butt[1] - 7 * n[1]],
  ].join(" ");
  const sleeve = lerpV(shoulder, e, 0.42);
  return (
    <g strokeLinecap="round" strokeLinejoin="round">
      <polyline points={`${shoulder} ${e} ${pose.hand}`} fill="none" stroke={OUTLINE} strokeWidth={50} />
      <line x1={shoulder[0]} y1={shoulder[1]} x2={e[0]} y2={e[1]} stroke={SKIN} strokeWidth={42} />
      <line x1={e[0]} y1={e[1]} x2={pose.hand[0]} y2={pose.hand[1]} stroke={SKIN} strokeWidth={36} />
      <line x1={shoulder[0]} y1={shoulder[1]} x2={sleeve[0]} y2={sleeve[1]} stroke={OUTLINE} strokeWidth={62} />
      <line x1={shoulder[0]} y1={shoulder[1]} x2={sleeve[0]} y2={sleeve[1]} stroke={SHIRT} strokeWidth={54} />
      <polygon points={stick} fill="#e8c27a" stroke={OUTLINE} strokeWidth={3} />
      <circle cx={tip[0]} cy={tip[1]} r={6} fill="#e8c27a" stroke={OUTLINE} strokeWidth={3} />
      <Fist pose={pose} />
    </g>
  );
};

// Upright drum: head ellipse on top of a shell. Upright circles look the same from any yaw.
const Drum = ({ v, kit, t }: { v: View; kit: keyof typeof DRUMS; t: number }) => {
  const { c: c3, r, shell: h } = DRUMS[kit];
  const [cx, cy] = v.P(c3);
  const rx = r;
  const ry = r * v.sp;
  const shell = h * v.cp;
  const f = flash(kit, t);
  const dip = 4 * f; // the drum sinks a little when hit
  const body = `M${cx - rx} ${cy} L${cx - rx} ${cy + shell} A${rx} ${ry} 0 0 0 ${cx + rx} ${cy + shell} L${cx + rx} ${cy} Z`;
  const lugs = rx > 90 ? 5 : 3;
  return (
    <g transform={`translate(0 ${dip})`} stroke={OUTLINE} strokeWidth={4}>
      <clipPath id={`shell-${kit}`}>
        <path d={body} />
      </clipPath>
      <path d={body} fill={SHELL} />
      <g clipPath={`url(#shell-${kit})`} stroke="none">
        <rect x={cx + rx * 0.45} y={cy} width={rx} height={shell + ry} fill={SHELL_DARK} />
        <rect x={cx - rx * 0.78} y={cy} width={rx * 0.14} height={shell + ry} fill="#ff8a7e" opacity={0.7} />
      </g>
      {Array.from({ length: lugs }, (_, i) => {
        const x = cx - rx + ((i + 1) * 2 * rx) / (lugs + 1);
        return <rect key={i} x={x - 5} y={cy + shell * 0.3} width={10} height={shell * 0.4} rx={4} fill={METAL} strokeWidth={3} />;
      })}
      <path d={`M${cx - rx} ${cy + shell} A${rx} ${ry} 0 0 0 ${cx + rx} ${cy + shell}`} fill="none" stroke={METAL} strokeWidth={8} />
      <ellipse cx={cx} cy={cy} rx={rx} ry={ry} fill={HEAD} />
      <ellipse cx={cx} cy={cy + 3} rx={rx * 0.8} ry={ry * 0.62} fill="#e4dccd" stroke="none" />
      <ellipse cx={cx} cy={cy} rx={rx} ry={ry} fill="#fff" opacity={f} stroke="none" />
      <ellipse cx={cx} cy={cy} rx={rx} ry={ry} fill="none" stroke={METAL} strokeWidth={7} />
    </g>
  );
};

// Stands: a pole from a point straight down to the floor, with a tripod.
const Stand = ({ v, top, bottom }: { v: View; top: V3; bottom?: V3 }) => {
  const a = v.P(top);
  const b = v.P(bottom ?? [top[0], 0, top[2]]);
  return (
    <g fill="none" stroke={METAL} strokeLinecap="round">
      <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} strokeWidth={8} />
      <path d={`M${b[0] - 45} ${b[1] + 10} L${b[0]} ${b[1] - 90} L${b[0] + 45} ${b[1] + 10}`} strokeWidth={7} />
    </g>
  );
};

const Cymbal = ({ v, kit, t }: { v: View; kit: keyof typeof CYMBALS; t: number }) => {
  const { c: c3, r, swing } = CYMBALS[kit];
  const [x, y] = v.P(c3);
  const ry = r * v.sp * 0.6; // cymbals are thin and slightly tilted toward the drummer
  const { dt, v: vel } = since(kit, t);
  const wobble = Number.isFinite(dt) ? swing * (0.5 + 0.5 * vel) * Math.exp(-dt * 5) * Math.sin(dt * 30) : 0;
  const hat = kit === "hat";
  return (
    <g stroke={OUTLINE} strokeWidth={4} strokeLinecap="round">
      <Stand v={v} top={c3} />
      {hat && <ellipse cx={x} cy={y + 14} rx={r} ry={ry} fill={BRASS_DARK} />}
      <g transform={`translate(0 ${hat ? 3 * flash("hat", t) : 0}) rotate(${wobble} ${x} ${y})`}>
        {hat && <line x1={x} y1={y} x2={x} y2={y - 45} stroke={METAL} strokeWidth={5} />}
        <ellipse cx={x} cy={y} rx={r} ry={ry} fill={BRASS} />
        <ellipse cx={x} cy={y} rx={r * 0.72} ry={ry * 0.7} fill="none" stroke={BRASS_DARK} strokeWidth={2} />
        <ellipse cx={x} cy={y} rx={r * 0.46} ry={ry * 0.45} fill="none" stroke={BRASS_DARK} strokeWidth={2} />
        <path d={`M${x - r * 0.8} ${y - ry * 0.3} Q${x - r * 0.4} ${y - ry * 0.85} ${x - r * 0.1} ${y - ry * 0.8}`} fill="none" stroke="#fff6c8" strokeWidth={4} opacity={0.8} />
        <ellipse cx={x} cy={y - 5} rx={r / 7} ry={7} fill="#ffe08a" strokeWidth={3} />
      </g>
    </g>
  );
};

// Kick drum: a cylinder lying along z. Its round heads are drawn by mapping a unit circle
// through the camera, so they foreshorten when the camera turns.
const KickDrum = ({ v, t }: { v: View; t: number }) => {
  const f = flash("kick", t);
  const { r, length } = KICK;
  const ex: Vec = [v.c, -v.s * v.sp]; // screen direction of world x
  const ey: Vec = [0, -v.cp]; // world y
  const ez: Vec = [v.s, v.c * v.sp]; // world z
  const front = v.P(KICK.c);
  const back: Vec = [front[0] - length * ez[0], front[1] - length * ez[1]];
  const sc = 1 + 0.03 * f;
  const m = (c: Vec, k: number) => `matrix(${ex[0] * k * sc} ${ex[1] * k * sc} ${ey[0] * k * sc} ${ey[1] * k * sc} ${c[0]} ${c[1]})`;
  // Side outline of the shell: the two points of the head ellipse furthest across the drum's length.
  const nrm: Vec = [-ez[1], ez[0]];
  const side = (sign: number): Vec => {
    const ux = ex[0] * nrm[0] + ex[1] * nrm[1];
    const uy = ey[0] * nrm[0] + ey[1] * nrm[1];
    const l = Math.hypot(ux, uy) || 1;
    return [(sign * r * (ex[0] * ux + ey[0] * uy)) / l, (sign * r * (ex[1] * ux + ey[1] * uy)) / l];
  };
  const [a, b] = [side(1), side(-1)];
  const hull = [
    [front[0] + a[0], front[1] + a[1]], [back[0] + a[0], back[1] + a[1]],
    [back[0] + b[0], back[1] + b[1]], [front[0] + b[0], front[1] + b[1]],
  ].join(" ");
  const ns = { vectorEffect: "non-scaling-stroke" as const };
  return (
    <g stroke={OUTLINE} strokeWidth={5}>
      <circle r={1} transform={m(back, r)} fill={SHELL_DARK} {...ns} />
      <polygon points={hull} fill={SHELL} />
      <circle r={1} transform={m(front, r)} fill={SHELL} {...ns} />
      <circle r={1} transform={m(front, r - 12)} fill="none" stroke={METAL} strokeWidth={12} {...ns} />
      {Array.from({ length: 10 }, (_, i) => {
        const ang = rad(i * 36 + 18);
        const p: Vec = [front[0] + (r - 4) * (ex[0] * Math.cos(ang) + ey[0] * Math.sin(ang)), front[1] + (r - 4) * (ex[1] * Math.cos(ang) + ey[1] * Math.sin(ang))];
        return <circle key={i} cx={p[0]} cy={p[1]} r={5} fill={METAL} strokeWidth={2} />;
      })}
      <circle r={1} transform={m(front, r - 28)} fill={HEAD} {...ns} />
      <circle r={1} transform={m(front, 80)} fill="#1d2b53" {...ns} />
      <circle r={1} transform={m(front, 66)} fill="none" stroke={BRASS} strokeWidth={5} {...ns} />
      <g transform={m(front, 1)}>
        <path d="M0 52 L15 15 L55 13 L24 -11 L35 -50 L0 -28 L-35 -50 L-24 -11 L-55 13 L-15 15 Z" fill={BRASS} strokeWidth={3} {...ns} />
      </g>
    </g>
  );
};

// Face on a turning head: a feature at longitude `lon` (degrees, + toward the drummer's left)
// sits at sin(lon + yaw) across the head and is hidden when it turns to the back.
const Face = ({ v, t, crash, look }: { v: View; t: number; crash: number; look: Vec }) => {
  const R = 88;
  const at = (lon: number) => 540 + R * Math.sin(rad(lon + v.yaw));
  const facing = (lon: number) => Math.cos(rad(lon + v.yaw));
  const blink = t % 3.7 < 0.12;
  const toms = Math.min(since("tom1", t).dt, since("tom2", t).dt, since("floor", t).dt);
  const shout = crash > 0.25;
  const tongue = !shout && toms < 0.6; // concentration face during fills
  const up = Math.min(1, crash * 1.4); // eyebrows lift on crashes
  const mx = at(0);
  const mw = Math.max(0.4, facing(0)); // mouth and moustache narrow as the head turns
  const eye = (lon: number) => {
    const x = at(lon);
    const w = Math.max(0.3, facing(lon));
    if (facing(lon) < 0.05) return null;
    return blink ? (
      <path d={`M${x - 13 * w} 744 Q${x} 752 ${x + 13 * w} 744`} fill="none" strokeWidth={5} />
    ) : (
      <g>
        <ellipse cx={x} cy={742} rx={14 * w} ry={16} fill="#fff" strokeWidth={3} />
        <circle cx={x + look[0] * w} cy={744 + look[1]} r={7} fill="#222" stroke="none" />
      </g>
    );
  };
  const brow = (lon: number, inner: number) => {
    const x = at(lon);
    const w = Math.max(0.3, facing(lon));
    return <path d={`M${x - 17 * w} ${714 - 10 * up + (inner < 0 ? 0 : 8 - 7 * up)} L${x + 17 * w} ${714 - 10 * up + (inner < 0 ? 8 - 7 * up : 0)}`} strokeWidth={9} fill="none" />;
  };
  return (
    <g stroke={OUTLINE} strokeWidth={5} strokeLinecap="round" strokeLinejoin="round">
      {[-90, 90].map((lon) => facing(lon) > -0.2 && <circle key={lon} cx={at(lon) + 6 * Math.sign(lon) * Math.max(0, facing(lon))} cy={762} r={20} fill={SKIN} />)}
      <ellipse cx={540} cy={748} rx={90} ry={100} fill={SKIN} />
      <path d="M450 742 Q438 652 520 640 Q560 625 602 645 Q646 668 630 742 Q622 702 602 692 L590 714 L570 690 L548 712 L530 688 L510 710 L492 690 Q462 702 450 742 Z" fill="#2a2a2a" />
      {brow(-25, 1)}
      {brow(25, -1)}
      {eye(-25)}
      {eye(25)}
      {[-50, 50].map((lon) => facing(lon) > 0.1 && <circle key={lon} cx={at(lon)} cy={786} r={12 * facing(lon)} fill="#f08a7a" opacity={0.5} stroke="none" />)}
      <ellipse cx={mx + 4 * Math.sin(rad(v.yaw))} cy={770} rx={13} ry={10} fill={SKIN_DARK} strokeWidth={3} />
      {shout ? (
        <g>
          <ellipse cx={mx} cy={812} rx={26 * mw} ry={8 + 20 * crash} fill="#7a2230" strokeWidth={4} />
          <rect x={mx - 16 * mw} y={812 - (8 + 20 * crash) + 3} width={32 * mw} height={7} rx={3} fill="#fff" stroke="none" />
        </g>
      ) : (
        <path d={`M${mx - 18 * mw} 810 Q${mx} 818 ${mx + 18 * mw} 810`} fill="none" strokeWidth={4} />
      )}
      {tongue && <ellipse cx={mx + 16 * mw} cy={819} rx={8} ry={10} fill="#e86a7a" strokeWidth={3} />}
      <path d={`M${mx - 44 * mw} 794 Q${mx} 776 ${mx + 44 * mw} 794 Q${mx + 22 * mw} 806 ${mx} 799 Q${mx - 22 * mw} 806 ${mx - 44 * mw} 794 Z`} fill="#2a2a2a" strokeWidth={3} />
    </g>
  );
};

// Torso seen from the camera: its width at a height depends on the chest's width and depth.
const Torso = ({ v }: { v: View }) => {
  const [cx] = v.P([0, 700, 0]);
  const top = v.P([0, 700, 0])[1] - 33;
  const hipY = v.P([0, 420, 0])[1];
  const half = (w: number, d: number) => Math.hypot(w * v.c, d * v.s);
  const ws = half(115, 60);
  const wh = half(95, 55);
  const front = cx + 60 * v.s; // the chest's front faces the turned direction
  const cw = 37 * Math.max(0.5, v.c);
  return (
    <g stroke={OUTLINE} strokeWidth={5} strokeLinejoin="round">
      <rect x={cx - 22} y={top - 45} width={44} height={60} fill={SKIN} />
      <path d={`M${cx - ws} ${top + 63} Q${cx - ws} ${top + 8} ${cx - ws + 52} ${top} L${cx + ws - 52} ${top} Q${cx + ws} ${top + 8} ${cx + ws} ${top + 63} L${cx + wh} ${hipY} Q${cx} ${hipY + 17} ${cx - wh} ${hipY} Z`} fill={SHIRT} />
      <path d={`M${cx + ws - 50} ${top + 2} Q${cx + ws - 2} ${top + 10} ${cx + ws - 2} ${top + 63} L${cx + wh - 1} ${hipY - 2} Q${cx + wh - 30} ${hipY + 6} ${cx + wh - 50} ${hipY + 7} Q${cx + ws - 20} ${top + 160} ${cx + ws - 50} ${top + 2} Z`} fill={SHIRT_DARK} stroke="none" />
      <path d={`M${front - cw} ${top + 1} Q${front} ${top + 42} ${front + cw} ${top + 1} Z`} fill={SKIN} />
    </g>
  );
};

const Legs = ({ v, kneeLift, bob }: { v: View; kneeLift: number; bob: number }) => {
  // L is the drummer's right leg (kick pedal), R the left leg (hi-hat pedal).
  const legs = [
    { hip: [-60, 430, 0], knee: [-150, 440 + kneeLift, 170], foot: [-60, 25, 90] },
    { hip: [60, 430, 0], knee: [150, 440 + bob * 0.6, 170], foot: [290, 25, 120] },
  ] as { hip: V3; knee: V3; foot: V3 }[];
  return (
    <g strokeLinecap="round" strokeLinejoin="round">
      {legs
        .sort((a, b) => v.depth(a.knee) - v.depth(b.knee))
        .map(({ hip, knee, foot }, i) => {
          const pts = [hip, knee, foot].map((p) => v.P(p).join(",")).join(" ");
          const [fx, fy] = v.P(foot);
          return (
            <g key={i}>
              <polyline points={pts} fill="none" stroke={OUTLINE} strokeWidth={66} />
              <polyline points={pts} fill="none" stroke={PANTS} strokeWidth={56} />
              <path d={`M${fx - 50} ${fy + 22} L${fx + 42} ${fy + 22} L${fx + 34} ${fy + 6} L${fx - 44} ${fy + 2} Z`} fill={METAL} stroke={OUTLINE} strokeWidth={4} />
              <path d={`M${fx - 42} ${fy + 12} Q${fx - 44} ${fy - 18} ${fx - 6} ${fy - 18} L${fx + 26} ${fy - 14} Q${fx + 50} ${fy - 6} ${fx + 46} ${fy + 12} Z`} fill="#1f1a24" stroke={OUTLINE} strokeWidth={4} />
              <line x1={fx - 38} y1={fy + 12} x2={fx + 44} y2={fy + 12} stroke="#eee" strokeWidth={5} />
            </g>
          );
        })}
    </g>
  );
};

export const Drummer = ({ yaw }: { yaw: number }) => {
  const t = useCurrentFrame() / FPS;
  const v = viewFor(yaw);

  const beatIdx = events.beats.findIndex((b) => b > t) - 1;
  const { prev: beat, next: nextBeat } = around(events.beats.map((b) => ({ t: b })), t);
  const phase = beat && nextBeat ? (t - beat.t) / (nextBeat.t - beat.t) : 0;
  const bob = 12 * (1 + Math.cos(2 * Math.PI * phase)) / 2; // lowest on the beat
  const tilt = (beatIdx % 2 === 0 ? 1 : -1) * 3 * Math.sin(Math.PI * phase); // sway side to side
  const kickFlash = flash("kick", t);
  const body = bob * 0.4 + 4 * kickFlash;
  const shoulder = (a: Arm): Vec => [v.shoulders[a][0], v.shoulders[a][1] + body];
  const kneeLift = 22 * strokeLift(KICKS, t).lift; // kick foot lifts before each kick
  const crash = Math.max(flash("crashL", t), flash("crashR", t));

  // Eyes follow the nearest hand hit, before or after now.
  const near = (["L", "R"] as Arm[])
    .flatMap((a) => {
      const { prev, next } = around(ARM_HITS[a], t);
      return [prev, next].filter((h): h is Hit => !!h);
    })
    .sort((x, y) => Math.abs(x.t - t) - Math.abs(y.t - t))[0];
  const target = near ? v.tips[near.kit as HandKit] : ([540, 1200] as Vec);
  const lx = target[0] - 540;
  const ly = target[1] - 742;
  const ll = Math.hypot(lx, ly) || 1;
  const look: Vec = [(5 * lx) / ll, (5 * ly) / ll];

  // Paint far things first. The drummer stands at depth 0.
  const rug = v.P([0, 0, 180]);
  const pieces: { d: number; node: React.ReactNode }[] = [
    ...(Object.keys(CYMBALS) as (keyof typeof CYMBALS)[]).map((k) => ({ d: v.depth(CYMBALS[k].c), node: <Cymbal key={k} v={v} kit={k} t={t} /> })),
    ...(Object.keys(DRUMS) as (keyof typeof DRUMS)[]).map((k) => {
      const dr = DRUMS[k];
      const support =
        k === "floor" ? (
          <g key={`${k}-legs`}>
            <Stand v={v} top={[dr.c[0] - dr.r * 0.85, dr.c[1] - dr.shell, dr.c[2]]} />
            <Stand v={v} top={[dr.c[0] + dr.r * 0.85, dr.c[1] - dr.shell, dr.c[2]]} />
          </g>
        ) : k === "snare" ? (
          <Stand key={`${k}-stand`} v={v} top={[dr.c[0], dr.c[1] - dr.shell, dr.c[2]]} />
        ) : (
          <Stand key={`${k}-mount`} v={v} top={[dr.c[0] * 0.6, dr.c[1] - dr.shell, dr.c[2]]} bottom={[0, 390, 240]} />
        );
      return { d: v.depth(dr.c), node: <g key={k}>{support}<Drum v={v} kit={k} t={t} /></g> };
    }),
    { d: v.depth([0, 200, KICK.c[2] - KICK.length / 2]), node: <KickDrum key="kick" v={v} t={t} /> },
    {
      d: 0,
      node: (
        <g key="drummer">
          <g transform={`translate(0 ${body})`}>
            <Torso v={v} />
          </g>
          <g transform={`translate(0 ${bob}) rotate(${tilt} 540 860)`}>
            <Face v={v} t={t} crash={crash} look={look} />
          </g>
          <Legs v={v} kneeLift={kneeLift} bob={bob} />
        </g>
      ),
    },
  ];
  pieces.sort((a, b) => a.d - b.d);
  const arms = (["L", "R"] as Arm[]).sort((a, b) => v.depth(SHOULDER3[a]) - v.depth(SHOULDER3[b]));

  return (
    <AbsoluteFill style={{ backgroundColor: "#1d2b53" }}>
      <Audio src={staticFile("audio.wav")} />
      <svg viewBox="0 0 1080 1920" width={1080} height={1920}>
        <defs>
          <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#1d2b53" />
            <stop offset="1" stopColor="#c8506e" />
          </linearGradient>
        </defs>
        <rect width={1080} height={1420} fill="url(#sky)" />
        {[[30, 760, 200], [250, 620, 170], [450, 840, 150], [630, 680, 210], [860, 560, 190]].map(([x, y, w]) => (
          <g key={x}>
            <rect x={x} y={y} width={w} height={1420 - y} fill="#2c2350" />
            {Array.from({ length: 15 }, (_, i) => (
              <rect key={i} x={x + 20 + (i % 3) * (w / 3.4)} y={y + 30 + Math.floor(i / 3) * 70} width={28} height={36} fill={(i * 7 + x) % 5 === 0 ? "#ffd27a" : "#3d3470"} />
            ))}
          </g>
        ))}
        <rect y={1420} width={1080} height={500} fill="#24193a" />
        <ellipse cx={rug[0]} cy={rug[1]} rx={500} ry={500 * v.sp} fill="#7a2f3f" stroke={OUTLINE} strokeWidth={5} />
        <ellipse cx={rug[0]} cy={rug[1]} rx={460} ry={460 * v.sp} fill="none" stroke="#c4566a" strokeWidth={4} strokeDasharray="14 10" />
        <text x={70} y={230} fill="#fff" fontFamily="Helvetica, Arial" fontWeight={700} fontSize={64}>Sound check</text>
        <text x={72} y={290} fill="#ffd27a" fontFamily="Helvetica, Arial" fontSize={34}>music-sync POC · {events.tempo} bpm</text>

        {pieces.map((p) => p.node)}
        {arms.map((a) => (
          <ArmView key={a} arm={a} pose={armPose(v, a, t, bob)} shoulder={shoulder(a)} />
        ))}
      </svg>
    </AbsoluteFill>
  );
};
