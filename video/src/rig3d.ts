// Pose math for the three.js drummer, kept free of React so a script can check every frame.
import * as THREE from "three";
import events from "../public/events.json";
import { ARM_HITS, Arm, HITS, KICKS, Kit } from "./choreo";
import SKEL from "./skeleton.json";
import { around, clamp01, easeInOut, flash, strokeLift } from "./timing";

export type HandKit = Exclude<Kit, "kick">;
export type V = THREE.Vector3;
export type V3t = [number, number, number];
export type Pose = { hand: V; dir: V }; // hand position and stick direction (unit)
export const v3 = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
export const UP = v3(0, 1, 0);

// The Meshy character is measured in metres (src/skeleton.json); the scene uses SCALE units per metre.
// 6.8 puts its shoulders where the kit was designed for (2.55 above the hips).
export const SCALE = 6.8;
export const HIP_Y = 4.0; // hips joint height above the floor when seated
export const STICK = 1.8;
export const PALM = 0.07 * SCALE; // wrist joint to the stick (the middle of the fist)
// Arm L is the drummer's right hand, so it uses the model's Right* bones.
const MODEL_SIDE = { L: "Right", R: "Left" } as const;
type Rest = keyof typeof SKEL.rest;
const rest = (name: Rest) => v3(...(SKEL.rest[name] as V3t));
export const ARM_LEN: Record<Arm, { upper: number; fore: number }> = {
  L: { upper: SKEL.lengths.RightUpper * SCALE, fore: SKEL.lengths.RightFore * SCALE },
  R: { upper: SKEL.lengths.LeftUpper * SCALE, fore: SKEL.lengths.LeftFore * SCALE },
};
// Shoulder (arm) joints relative to the hips joint, in scene units.
const SHOULDER_LOCAL: Record<Arm, V> = {
  L: rest(`${MODEL_SIDE.L}Arm`).sub(rest("Hips")).multiplyScalar(SCALE),
  R: rest(`${MODEL_SIDE.R}Arm`).sub(rest("Hips")).multiplyScalar(SCALE),
};

// World units: x toward the drummer's left, y up, z toward the front of the kit. Floor at y = 0.
export const DRUMS: Record<"tom1" | "tom2" | "snare" | "floor", { c: V3t; r: number; h: number; tilt: number }> = {
  tom1: { c: [0.75, 6.2, 4.6], r: 0.68, h: 0.8, tilt: -0.25 },
  tom2: { c: [-0.75, 6.2, 4.6], r: 0.68, h: 0.8, tilt: -0.25 },
  snare: { c: [0.5, 5.1, 2.9], r: 0.75, h: 0.45, tilt: -0.08 },
  floor: { c: [-2.6, 4.7, 2.4], r: 1.0, h: 1.6, tilt: 0 },
};
export const CYMBALS: Record<"hat" | "crashL" | "crashR" | "ride", { c: V3t; r: number; swing: number; tilt: number }> = {
  hat: { c: [2.4, 6.4, 3.2], r: 0.85, swing: 0.04, tilt: 0.05 },
  crashL: { c: [-2.3, 9.0, 4.4], r: 1.2, swing: 0.16, tilt: 0.32 },
  crashR: { c: [2.5, 8.8, 4.3], r: 1.2, swing: 0.16, tilt: 0.32 },
  ride: { c: [-3.3, 7.6, 2.2], r: 1.3, swing: 0.05, tilt: 0.2 },
};
export const KICK = { c: [0, 2, 4.5] as V3t, r: 2, length: 2.8 }; // c = centre of the drum
export const HOME: Record<Arm, HandKit> = { L: "snare", R: "hat" };
export const SIDE: Record<Arm, number> = { L: -1, R: 1 }; // arm L is the drummer's right hand (world -x)
export const POLE: Record<Arm, V> = { L: v3(-1, -0.8, 0), R: v3(1, -0.8, 0) }; // elbows point outward and down

// Cymbals lean toward the drummer, like a real setup.
export const tiltToDrummer = (c: V3t, angle: number) => {
  const toward = v3(-c[0], 0, -c[2]).normalize();
  return new THREE.Quaternion().setFromAxisAngle(toward.cross(UP).normalize().negate(), angle);
};
const drumRot = (tilt: number) => new THREE.Quaternion().setFromAxisAngle(v3(1, 0, 0), tilt);

// Where sticks land: the part of each head or cymbal nearest the drummer, following its tilt.
export const TIPS = Object.fromEntries(
  (["snare", "tom1", "tom2", "floor", "hat", "crashL", "crashR", "ride"] as HandKit[]).map((k) => {
    if (k in DRUMS) {
      const d = DRUMS[k as keyof typeof DRUMS];
      const toward = v3(-d.c[0], 0, -d.c[2]).normalize().multiplyScalar(0.45 * d.r);
      return [k, v3(...d.c).add(toward.add(v3(0, 0.03, 0)).applyQuaternion(drumRot(d.tilt)))];
    }
    const cy = CYMBALS[k as keyof typeof CYMBALS];
    // Crashes are struck on the edge; hi-hat and ride on the top.
    const reach = k === "crashL" || k === "crashR" ? 0.92 : 0.72;
    const toward = v3(-cy.c[0], 0, -cy.c[2]).normalize().multiplyScalar(reach * cy.r);
    return [k, v3(...cy.c).add(toward.add(v3(0, 0.06, 0)).applyQuaternion(tiltToDrummer(cy.c, cy.tilt)))];
  }),
) as Record<HandKit, V>;

// Each hand strikes its own side of a drum head, so two sticks never aim at the same point.
export const tipFor = (arm: Arm, kit: HandKit): V =>
  kit in DRUMS ? TIPS[kit].clone().add(v3(SIDE[arm] * 0.22 * DRUMS[kit as keyof typeof DRUMS].r, 0, 0)) : TIPS[kit];

// Direction from the stick tip back to the hand for each piece: [outward along the arm's side, up, forward].
const APPROACH: Record<HandKit, V3t> = {
  snare: [0.9, 0.8, 0.15],
  tom1: [0.35, 0.75, -1],
  tom2: [0.35, 0.75, -1],
  floor: [-0.3, 0.9, -0.1],
  hat: [0.25, 0.7, -0.35],
  crashL: [-0.1, -0.3, -0.75],
  crashR: [-0.1, -0.3, -0.75],
  ride: [-0.6, 0.9, 0.8],
};

// Torso: a capsule in hips space, sized from the mesh (scripts/measure-skeleton.mjs: about 0.15 m
// half-width, 0.146 m to the front). Head: a sphere at the middle of the Head bone.
export const TORSO = { r: 0.83, len: 0.85, y: 1.42, sx: 1.23, sz: 1.2 };
export const HEAD_LOCAL = rest("Head").add(rest("head_end")).multiplyScalar(0.5).sub(rest("Hips")).multiplyScalar(SCALE);
export const HEAD_R = ((SKEL.rest.head_end[1] - SKEL.rest.Head[1]) / 2) * SCALE;
// Feet rest on the pedals (ankle joints); knees bend forward and a little outward.
export const FEET: Record<Arm, V> = { L: v3(-0.35, 0.87, 2.6), R: v3(2.2, 0.87, 2.4) };
export const KNEE_POLE: Record<Arm, V> = { L: v3(-0.3, 1, 0.3), R: v3(0.3, 1, 0.3) };
const HAND_R = 0.26;

type Body = { torsoM: THREE.Matrix4; torsoInv: THREE.Matrix4; head: V };

// Distance from a point to the torso surface (negative inside).
const torsoGap = (p: V, body: Body) => {
  const q = p.clone().applyMatrix4(body.torsoInv);
  q.x /= TORSO.sx;
  q.z /= TORSO.sz;
  const ay = Math.min(TORSO.y + TORSO.len / 2, Math.max(TORSO.y - TORSO.len / 2, q.y));
  return Math.hypot(q.x, q.y - ay, q.z) - TORSO.r;
};

// Push a hand out of the torso, the head, the drums and the cymbals (with a small margin).
const pushOut = (p: V, body: Body): V => {
  const q = p.clone().applyMatrix4(body.torsoInv);
  const s = v3(q.x / TORSO.sx, q.y, q.z / TORSO.sz);
  const ay = Math.min(TORSO.y + TORSO.len / 2, Math.max(TORSO.y - TORSO.len / 2, s.y));
  const off = v3(s.x, s.y - ay, s.z);
  const need = TORSO.r + HAND_R + 0.12;
  if (off.length() < need) {
    // Push forward-outward, never back through the body.
    if (off.lengthSq() < 1e-6) off.set(0, 0, 1);
    off.z = Math.max(off.z, 0.3 * off.length());
    off.setLength(need);
    p = v3(off.x * TORSO.sx, ay + off.y, off.z * TORSO.sz).applyMatrix4(body.torsoM);
  }
  const fromHead = p.clone().sub(body.head);
  if (fromHead.length() < HEAD_R + HAND_R + 0.15) p = body.head.clone().add(fromHead.setLength(HEAD_R + HAND_R + 0.15));
  for (const d of Object.values(DRUMS)) {
    const rot = drumRot(d.tilt);
    const local = p.clone().sub(v3(...d.c)).applyQuaternion(rot.clone().invert());
    if (Math.hypot(local.x, local.z) < d.r + HAND_R && local.y < HAND_R + 0.05 && local.y > -d.h - HAND_R) {
      local.y = HAND_R + 0.05; // lift the hand above the head of the drum
      p = local.applyQuaternion(rot).add(v3(...d.c));
    }
  }
  // Keep the hand (and so the stick's butt) off the cymbal plates: move it to the nearer side.
  for (const cy of Object.values(CYMBALS)) {
    const q = tiltToDrummer(cy.c, cy.tilt);
    const local = p.clone().sub(v3(...cy.c)).applyQuaternion(q.clone().invert());
    const band = HAND_R + 0.08;
    if (Math.hypot(local.x, local.z) < cy.r + HAND_R && Math.abs(local.y) < band) {
      local.y = local.y >= 0 ? band : -band;
      p = local.applyQuaternion(q).add(v3(...cy.c));
    }
  }
  return p;
};

// Strike pose: the hand sits STICK away from the tip along the piece's approach direction,
// moved out of the body and drums if needed.
const solveStrike = (arm: Arm, kit: HandKit, body: Body): Pose => {
  const [o, u, f] = APPROACH[kit];
  const tip = tipFor(arm, kit);
  let hand = tip.clone().add(v3(o * SIDE[arm], u, f).normalize().multiplyScalar(STICK));
  for (let i = 0; i < 3; i++) hand = tip.clone().add(pushOut(hand, body).sub(tip).setLength(STICK));
  return { hand, dir: tip.clone().sub(hand).normalize() };
};

const segToPoint = (a: V, b: V, p: V) => {
  const ab = b.clone().sub(a);
  const k = clamp01(p.clone().sub(a).dot(ab) / ab.lengthSq());
  return a.clone().addScaledVector(ab, k).distanceTo(p);
};

const stickEnds = (p: Pose): [V, V] => [p.hand.clone().addScaledVector(p.dir, -0.3), p.hand.clone().addScaledVector(p.dir, STICK)];
const segToSeg = (a: V, b: V, c: V, d: V) => {
  let best = Infinity;
  for (let i = 0; i <= 20; i++) best = Math.min(best, segToPoint(c, d, a.clone().lerp(b, i / 20)));
  return best;
};
const DRUM_FRAMES = Object.values(DRUMS).map((d) => ({ c: v3(...d.c), r: d.r, h: d.h, inv: drumRot(d.tilt).invert() }));
const CYM_FRAMES = Object.values(CYMBALS).map((cy) => ({ c: v3(...cy.c), r: cy.r, inv: tiltToDrummer(cy.c, cy.tilt).invert() }));
// A stick is clear when it keeps away from the head and the torso and does not cut through a cymbal or a drum.
// The last tenth near the tip may touch: that is where it strikes.
const stickClear = (p: Pose, body: Body) => {
  const [a, b] = stickEnds(p);
  if (segToPoint(a, b, body.head) < HEAD_R + 0.12) return false;
  for (let i = 0; i <= 10; i++) if (torsoGap(a.clone().lerp(b, i / 10), body) < 0.1) return false;
  for (const cy of CYM_FRAMES) {
    for (let i = 0; i <= 9; i++) {
      const q = a.clone().lerp(b, (i / 9) * 0.9).sub(cy.c).applyQuaternion(cy.inv);
      if (Math.hypot(q.x, q.z) < cy.r + 0.03 && Math.abs(q.y) < 0.08) return false;
    }
  }
  for (const d of DRUM_FRAMES) {
    for (let i = 0; i <= 9; i++) {
      // The tip is included: between hits it must stay above the head, not sink into the drum.
      const q = a.clone().lerp(b, i / 9).sub(d.c).applyQuaternion(d.inv);
      if (Math.hypot(q.x, q.z) < d.r && q.y < -0.05 && q.y > -d.h) return false;
    }
  }
  return true;
};
// Turn the stick about its horizontal axis (toward vertical for positive angles).
const turn = (p: Pose, ang: number): Pose => {
  const axis = p.dir.clone().cross(UP);
  if (axis.lengthSq() < 1e-6) return p;
  return { hand: p.hand, dir: p.dir.clone().applyAxisAngle(axis.normalize(), ang) };
};

// Raised pose: the wrist turns the stick up toward vertical (up to 70 degrees, less if the stick
// would hit the head or a cymbal) and the hand rises a little.
const raise = (p: Pose, body: Body): Pose => {
  const lifted = { hand: p.hand.clone().add(v3(0, 0.35, 0)), dir: p.dir };
  for (let ang = Math.min(p.dir.angleTo(UP), (70 * Math.PI) / 180); ang > 0; ang -= 0.1) {
    const q = turn(lifted, ang);
    if (stickClear(q, body)) return q;
  }
  return lifted;
};
// Find the smallest turn (down first, then up) that clears the head and the cymbals.
const clearStick = (p: Pose, body: Body): Pose => {
  for (let ang = 0.1; ang < 1.6; ang += 0.1) {
    for (const q of [turn(p, -ang), turn(p, ang)]) if (stickClear(q, body)) return q;
  }
  return p;
};
const blend = (a: Pose, b: Pose, k: number): Pose => ({ hand: a.hand.clone().lerp(b.hand, k), dir: a.dir.clone().lerp(b.dir, k).normalize() });

const armPose = (arm: Arm, t: number, body: Body, bob: number): Pose => {
  const { lift, prev, next, gap, down } = strokeLift(ARM_HITS[arm], t);
  const from = ((prev ?? next)?.kit ?? HOME[arm]) as HandKit;
  const to = ((next ?? prev)?.kit ?? HOME[arm]) as HandKit;
  const k = prev && next ? easeInOut(clamp01((t - prev.t) / Math.max(1e-3, gap - down))) : 0;
  const strike = blend(solveStrike(arm, from, body), solveStrike(arm, to, body), k);
  // Arc up while moving between pieces so the hand clears rims on the way.
  strike.hand.y += 0.6 * Math.sin(Math.PI * k) * Math.min(1, TIPS[from].distanceTo(TIPS[to]) / 1.5);
  const active = blend(strike, raise(strike, body), lift);
  const homeStrike = solveStrike(arm, HOME[arm], body);
  const home = blend(homeStrike, raise(homeStrike, body), 0.55);
  home.hand.y -= bob * 0.02;
  const quiet = Math.min(prev ? t - prev.t : Infinity, next ? next.t - t : Infinity);
  const pose = blend(active, home, clamp01((quiet - 0.5) / 0.4));
  // Only cymbal strokes take the hand above the chin; for drums it stays lower so it never covers the face.
  const high = (k: HandKit) => k === "crashL" || k === "crashR" || k === "ride";
  // Never on a hit frame: there the tip must stay on the drum.
  if (lift > 0 && !high(from) && !high(to)) pose.hand.y = Math.min(pose.hand.y, body.head.y - 1.2);
  // In-between poses can drift into the body or a drum: push the hand back out.
  return lift > 0 ? { hand: pushOut(pose.hand, body), dir: pose.dir } : pose;
};
// Where an arm is heading (for the torso turn and the eyes).
const armFocus = (arm: Arm, t: number) => {
  const { prev, next, gap, down } = strokeLift(ARM_HITS[arm], t);
  const a = TIPS[((prev ?? next)?.kit ?? HOME[arm]) as HandKit];
  const b = TIPS[((next ?? prev)?.kit ?? HOME[arm]) as HandKit];
  const k = prev && next ? easeInOut(clamp01((t - prev.t) / Math.max(1e-3, gap - down))) : 0;
  return a.clone().lerp(b, k);
};
// Two-bone IK in 3D; the elbow bends toward `pole`.
export const twoBone = (S: V, H: V, pole: V, upper: number, fore: number): V => {
  const d = Math.max(0.01, Math.min(S.distanceTo(H), (upper + fore) * 0.999));
  const u = H.clone().sub(S).normalize();
  const a = (upper * upper + d * d - fore * fore) / (2 * d);
  const h = Math.sqrt(Math.max(0, upper * upper - a * a));
  const perp = pole.clone().sub(u.clone().multiplyScalar(pole.dot(u))).normalize();
  return S.clone().add(u.multiplyScalar(a)).add(perp.multiplyScalar(h));
};

// The fist wraps the stick, so the wrist sits beside the stick (PALM away, square to it, toward the
// elbow) and the forearm ends there. Solved in a few rounds because the wrist side depends on the elbow.
export const armChain = (arm: Arm, S: V, p: Pose) => {
  const { upper, fore } = ARM_LEN[arm];
  let E = twoBone(S, p.hand, POLE[arm], upper, fore + PALM);
  let W = p.hand.clone();
  for (let i = 0; i < 4; i++) {
    const toE = E.clone().sub(p.hand);
    const side = toE.sub(p.dir.clone().multiplyScalar(toE.dot(p.dir)));
    if (side.lengthSq() < 1e-8) break;
    W = p.hand.clone().addScaledVector(side.normalize(), PALM);
    E = twoBone(S, W, POLE[arm], upper, fore);
  }
  return { E, W };
};

// Everything about the drummer's body at time t.
export const rigAt = (t: number) => {
  // Beat bounce, a two-beat sway, and a forward lean when the playing gets dense.
  const beatIdx = events.beats.findIndex((b) => b > t) - 1;
  const { prev: beat, next: nextBeat } = around(events.beats.map((b) => ({ t: b })), t);
  const phase = beat && nextBeat ? (t - beat.t) / (nextBeat.t - beat.t) : 0;
  const bobAt = (ph: number) => (1 + Math.cos(2 * Math.PI * ph)) / 2;
  const bob = bobAt(phase);
  const sway = (beatIdx % 2 === 0 ? 1 : -1) * Math.sin(Math.PI * phase);
  const density = HITS.filter((h) => h.t > t - 1.5 && h.t <= t).length / 12;
  const kickFlash = flash("kick", t);
  const focusX = (armFocus("L", t).x + armFocus("R", t).x) / 2;

  const torsoPos = v3(0, HIP_Y - 0.1 * bob - 0.05 * kickFlash, 0);
  const torsoRot = new THREE.Euler(0.06 + 0.12 * clamp01(density), 0.12 * focusX, 0.04 * sway, "YXZ");
  const torsoM = new THREE.Matrix4().compose(torsoPos, new THREE.Quaternion().setFromEuler(torsoRot), v3(1, 1, 1));
  const headWorld = HEAD_LOCAL.clone().applyMatrix4(torsoM);
  const body: Body = { torsoM, torsoInv: torsoM.clone().invert(), head: headWorld };
  const liftL = strokeLift(ARM_HITS.L, t).lift;
  const liftR = strokeLift(ARM_HITS.R, t).lift;
  const shoulder = (arm: Arm, lift: number) => SHOULDER_LOCAL[arm].clone().add(v3(0, 0.12 * lift, 0)).applyMatrix4(torsoM);
  const SL = shoulder("L", liftL);
  const SR = shoulder("R", liftR);

  // The head lags the body a little, and the hair lags the head.
  const lagPhase = beat && nextBeat ? (t - 0.07 - beat.t) / (nextBeat.t - beat.t) : 0;
  const headNod = 0.12 * bobAt(lagPhase);
  const hairLag = 0.5 * (bobAt(lagPhase) - bobAt(lagPhase - 0.08));
  const crash = Math.max(flash("crashL", t), flash("crashR", t));
  const lookAt = armFocus("L", t).lerp(armFocus("R", t), 0.5);
  const lookDir = lookAt.clone().sub(headWorld).normalize();
  const look = v3(0.06 * lookDir.x, 0.05 * lookDir.y, 0);
  const kneeLift = strokeLift(KICKS, t).lift;

  const poseL = armPose("L", t, body, bob);
  const poseR = armPose("R", t, body, bob);
  // Resolve contacts together: sticks apart, hands out of the body, sticks clear of the head and
  // the cymbals. Hit frames (lift 0) stay as they are, so the tip stays on the drum.
  const arms = [{ p: poseL, lift: liftL }, { p: poseR, lift: liftR }];
  for (let i = 0; i < 16; i++) {
    let changed = false;
    const cl = armChain("L", SL, poseL), cr = armChain("R", SR, poseR);
    const forearmGap = segToSeg(cl.E, cl.W, cr.E, cr.W);
    if (segToSeg(...stickEnds(poseL), ...stickEnds(poseR)) < 0.14 || forearmGap < 0.42) {
      const mover = liftL >= liftR ? arms[0] : arms[1];
      if (mover.lift > 0) {
        mover.p.hand.y += 0.08;
        changed = true;
      }
    }
    for (const { p, lift } of arms) {
      if (lift === 0) continue;
      const h = pushOut(p.hand, body);
      if (h.distanceTo(p.hand) > 1e-4) {
        p.hand.copy(h);
        changed = true;
      }
      if (!stickClear(p, body)) {
        p.dir.copy(clearStick(p, body).dir);
        changed = true;
      }
    }
    if (!changed) break;
  }
  const chainL = armChain("L", SL, poseL);
  const chainR = armChain("R", SR, poseR);
  const [elbowL, elbowR, wristL, wristR] = [chainL.E, chainR.E, chainL.W, chainR.W];
  // Kick foot: the heel lifts before each kick. Hi-hat foot taps the beat.
  const feet = { L: FEET.L.clone().add(v3(0, 0.35 * kneeLift, 0)), R: FEET.R.clone().add(v3(0, 0.12 * bob, 0)) };
  return { bob, sway, density, kickFlash, torsoPos, torsoRot, torsoM, SL, SR, poseL, poseR, elbowL, elbowR, wristL, wristR, headNod, hairLag, crash, look, lookDir, kneeLift, headWorld, feet };
};
