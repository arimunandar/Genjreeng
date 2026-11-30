// Reads the rest skeleton from the rigged GLB (joint world positions in metres, bone lengths)
// and writes src/skeleton.json for the motion code. Run: node scripts/measure-skeleton.mjs <model.glb>
import fs from "node:fs";
import * as THREE from "three";
const buf = fs.readFileSync(process.argv[2]);
const len = buf.readUInt32LE(12);
const j = JSON.parse(buf.subarray(20, 20 + len).toString());
const parent = {};
j.nodes.forEach((n, i) => (n.children || []).forEach((c) => (parent[c] = i)));
const world = (i) => {
  const n = j.nodes[i];
  const m = new THREE.Matrix4().compose(
    new THREE.Vector3(...(n.translation || [0, 0, 0])),
    new THREE.Quaternion(...(n.rotation || [0, 0, 0, 1])),
    new THREE.Vector3(...(n.scale || [1, 1, 1])),
  );
  return i in parent ? world(parent[i]).multiply(m) : m;
};
const joints = j.skins[0].joints;
const pos = {};
for (const i of joints) pos[j.nodes[i].name] = new THREE.Vector3().setFromMatrixPosition(world(i));
const d = (a, b) => +pos[a].distanceTo(pos[b]).toFixed(4);
const r = (v) => v.toArray().map((x) => +x.toFixed(4));
const out = {
  source: process.argv[2].split("/").pop(),
  rest: Object.fromEntries(Object.entries(pos).map(([k, v]) => [k, r(v)])),
  lengths: {
    LeftUpper: d("LeftArm", "LeftForeArm"), LeftFore: d("LeftForeArm", "LeftHand"),
    RightUpper: d("RightArm", "RightForeArm"), RightFore: d("RightForeArm", "RightHand"),
    LeftThigh: d("LeftUpLeg", "LeftLeg"), LeftShin: d("LeftLeg", "LeftFoot"),
    RightThigh: d("RightUpLeg", "RightLeg"), RightShin: d("RightLeg", "RightFoot"),
  },
};
// Torso size from the mesh: vertices between the hips and the shoulders, away from the arms.
// A skinned mesh ignores its node transform (glTF), so its vertices are already in metres.
{
  const mi = j.nodes.findIndex((n) => n.mesh !== undefined);
  const prim = j.meshes[j.nodes[mi].mesh].primitives[0];
  const acc = j.accessors[prim.attributes.POSITION];
  const view = j.bufferViews[acc.bufferView];
  const binStart = 20 + len + 8;
  const off = binStart + (view.byteOffset || 0) + (acc.byteOffset || 0);
  const stride = view.byteStride || 12;
  const hips = pos.Hips, sh = pos.LeftArm;
  let maxX = 0, maxZ = 0, minZ = 0, n = 0;
  const v = new THREE.Vector3();
  for (let k = 0; k < acc.count; k++) {
    v.set(buf.readFloatLE(off + k * stride), buf.readFloatLE(off + k * stride + 4), buf.readFloatLE(off + k * stride + 8));
    const y = v.y - hips.y;
    if (y < 0.08 || y > sh.y - hips.y - 0.04) continue;
    const x = Math.abs(v.x - hips.x);
    if (x > 0.14) continue; // arms hang outside this in the rest pose
    n++;
    maxX = Math.max(maxX, x);
    maxZ = Math.max(maxZ, v.z - hips.z);
    minZ = Math.min(minZ, v.z - hips.z);
  }
  out.torso = { halfWidthUnder014: +maxX.toFixed(4), front: +maxZ.toFixed(4), back: +minZ.toFixed(4), vertices: n };
}
const minY = Math.min(...Object.values(pos).map((v) => v.y));
const maxY = Math.max(...Object.values(pos).map((v) => v.y));
out.jointHeight = +(maxY - minY).toFixed(4);
fs.writeFileSync(new URL("../src/skeleton.json", import.meta.url), JSON.stringify(out, null, 2) + "\n");
console.log(JSON.stringify({ torso: out.torso, lengths: out.lengths, jointHeight: out.jointHeight, hips: out.rest.Hips, LeftArm: out.rest.LeftArm, RightArm: out.rest.RightArm, Head: out.rest.Head, head_end: out.rest.head_end, LeftUpLeg: out.rest.LeftUpLeg, LeftFoot: out.rest.LeftFoot, LeftHand: out.rest.LeftHand }, null, 1));
