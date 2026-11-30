// Poses the Meshy character's skeleton from the rig (rigAt): hips follow the torso, the head nods and
// turns, collarbones shrug, arms and legs reach their targets with two-bone IK. Plain three.js, so the
// check script runs the same code on a skeleton built from the GLB.
import * as THREE from "three";
import { Arm } from "./choreo";
import SKEL from "./skeleton.json";
import { KNEE_POLE, SCALE, armChain, rigAt, twoBone } from "./rig3d";

type Rig = ReturnType<typeof rigAt>;
export type Bones = Record<string, THREE.Object3D>;
export const JOINTS = Object.keys(SKEL.rest);
const SIDE = { L: "Right", R: "Left" } as const; // arm L is the drummer's right hand
const LEG: Record<Arm, { thigh: number; shin: number }> = {
  L: { thigh: SKEL.lengths.RightThigh * SCALE, shin: SKEL.lengths.RightShin * SCALE },
  R: { thigh: SKEL.lengths.LeftThigh * SCALE, shin: SKEL.lengths.LeftShin * SCALE },
};

export type Rest = { local: Map<THREE.Object3D, { p: THREE.Vector3; q: THREE.Quaternion }>; hipsWorld: THREE.Quaternion };

export const captureRest = (bones: Bones): Rest => {
  let top: THREE.Object3D = bones.Hips;
  while (top.parent) top = top.parent;
  top.updateMatrixWorld(true);
  const local = new Map<THREE.Object3D, { p: THREE.Vector3; q: THREE.Quaternion }>();
  for (const b of Object.values(bones)) local.set(b, { p: b.position.clone(), q: b.quaternion.clone() });
  return { local, hipsWorld: bones.Hips.getWorldQuaternion(new THREE.Quaternion()) };
};

const worldPos = (o: THREE.Object3D) => o.getWorldPosition(new THREE.Vector3());
const setWorldQuat = (o: THREE.Object3D, q: THREE.Quaternion) => {
  o.quaternion.copy(o.parent!.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(q));
  o.updateMatrixWorld(true);
};
// Turn a bone (whose child lies along its local +Y) by the smallest rotation that points it at `target`.
const aim = (o: THREE.Object3D, target: THREE.Vector3) => {
  const wq = o.getWorldQuaternion(new THREE.Quaternion());
  const cur = new THREE.Vector3(0, 1, 0).applyQuaternion(wq).normalize();
  const want = target.clone().sub(worldPos(o)).normalize();
  setWorldQuat(o, new THREE.Quaternion().setFromUnitVectors(cur, want).multiply(wq));
};

export const poseModel = (bones: Bones, rest: Rest, r: Rig) => {
  for (const [b, t] of rest.local) {
    b.position.copy(t.p);
    b.quaternion.copy(t.q);
  }
  bones.Hips.parent!.updateMatrixWorld(true);

  // Hips: at the rig's hips joint, turned with the torso.
  const torsoQ = new THREE.Quaternion().setFromEuler(r.torsoRot);
  bones.Hips.position.copy(bones.Hips.parent!.worldToLocal(r.torsoPos.clone()));
  setWorldQuat(bones.Hips, torsoQ.clone().multiply(rest.hipsWorld));

  // Head: nod, turn toward the drums and roll with the sway, in torso space.
  const headDelta = new THREE.Quaternion().setFromEuler(new THREE.Euler(r.headNod - 0.08 * Math.min(1, r.density), 0.25 * r.lookDir.x, -0.05 * r.sway));
  const headQ = bones.Head.getWorldQuaternion(new THREE.Quaternion());
  setWorldQuat(bones.Head, torsoQ.clone().multiply(headDelta).multiply(torsoQ.clone().invert()).multiply(headQ));

  for (const arm of ["L", "R"] as Arm[]) {
    const side = SIDE[arm];
    const pose = arm === "L" ? r.poseL : r.poseR;
    // Collarbone shrug: move the shoulder joint to where the rig put it.
    aim(bones[`${side}Shoulder`], arm === "L" ? r.SL : r.SR);
    // Solve from the rig's shoulder (the collarbone lands within ~0.01 of it) so model and rig agree.
    const { E, W } = armChain(arm, arm === "L" ? r.SL : r.SR, pose);
    aim(bones[`${side}Arm`], E);
    aim(bones[`${side}ForeArm`], W);
    // The mesh hand is open and has no finger bones: shrink it into the wrist, where the built fist
    // (Drummer3D) wraps the stick instead.
    aim(bones[`${side}Hand`], pose.hand);
    bones[`${side}Hand`].scale.setScalar(0.02);
    bones[`${side}Hand`].updateMatrixWorld(true);

    const hip = worldPos(bones[`${side}UpLeg`]);
    const foot = r.feet[arm];
    const knee = twoBone(hip, foot, KNEE_POLE[arm], LEG[arm].thigh, LEG[arm].shin);
    aim(bones[`${side}UpLeg`], knee);
    aim(bones[`${side}Leg`], foot);
    aim(bones[`${side}Foot`], foot.clone().add(new THREE.Vector3(0, -0.35, 1)));
  }
};

// Where the posed model really put its joints (used by the check script and in-browser measurement).
export const measureModel = (bones: Bones) => {
  const out: Record<string, THREE.Vector3> = {};
  for (const arm of ["L", "R"] as Arm[]) {
    const side = SIDE[arm];
    out[`${arm}shoulder`] = worldPos(bones[`${side}Arm`]);
    out[`${arm}elbow`] = worldPos(bones[`${side}ForeArm`]);
    out[`${arm}wrist`] = worldPos(bones[`${side}Hand`]);
    out[`${arm}knee`] = worldPos(bones[`${side}Leg`]);
    out[`${arm}foot`] = worldPos(bones[`${side}Foot`]);
  }
  out.head = worldPos(bones.Head);
  return out;
};
