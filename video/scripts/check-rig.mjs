// Checks the drummer on every frame. Run: npm run check:rig
// The Meshy skeleton is built from public/drummer.glb and posed with the same code the video uses
// (poseModel), so the checks measure where the model's joints really are, not where the rig asked.
import fs from "node:fs";
import { build } from "esbuild";
const entry = new URL("./rig-entry.ts", import.meta.url).pathname;
const out = await build({ entryPoints: [entry], bundle: true, format: "esm", write: false, platform: "node", loader: { ".json": "json" } });
const m = await import("data:text/javascript;base64," + Buffer.from(out.outputFiles[0].text).toString("base64"));
const { THREE, rigAt, tipFor, DRUMS, CYMBALS, KICK, STICK, ARM_LEN, TORSO, HEAD_R, tiltToDrummer, v3, ARM_HITS, SCALE, JOINTS, captureRest, poseModel, measureModel } = m;
const FPS = 60;
const frames = Math.ceil(m.EVENTS.duration * FPS);

// Skeleton from the GLB: same nodes, transforms and hierarchy as the loader builds.
const glb = fs.readFileSync(new URL("../public/drummer.glb", import.meta.url));
const gj = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString());
const objs = gj.nodes.map((n) => {
  const o = new THREE.Object3D();
  o.name = n.name;
  o.position.fromArray(n.translation || [0, 0, 0]);
  o.quaternion.fromArray(n.rotation || [0, 0, 0, 1]);
  o.scale.fromArray(n.scale || [1, 1, 1]);
  return o;
});
gj.nodes.forEach((n, i) => (n.children || []).forEach((c) => objs[i].add(objs[c])));
const top = new THREE.Group();
top.scale.setScalar(SCALE);
gj.scenes[0].nodes.forEach((i) => top.add(objs[i]));
const bones = Object.fromEntries(JOINTS.map((n) => [n, objs.find((o) => o.name === n)]));
const rest = captureRest(bones);

const segPt = (a, b, p) => { const ab = b.clone().sub(a); const k = Math.max(0, Math.min(1, p.clone().sub(a).dot(ab) / ab.lengthSq())); return a.clone().addScaledVector(ab, k).distanceTo(p); };
const segSeg = (a, b, c, d) => { let best = Infinity; for (let i = 0; i <= 20; i++) best = Math.min(best, segPt(c, d, a.clone().lerp(b, i / 20))); return best; };
const issues = {}; const worst = {};
const note = (k, f, amt) => { issues[k] = (issues[k] || 0) + 1; if (!worst[k] || amt > worst[k].amt) worst[k] = { f, amt: +amt.toFixed(3) }; };
const hitErr = [];
const fit = { wrist: 0, shoulder: 0, foot: 0 };
const hitFrames = { L: new Map(), R: new Map() };
for (const a of ["L", "R"]) for (const h of ARM_HITS[a]) hitFrames[a].set(Math.round(h.t * FPS), h);
const drumFrames = Object.entries(DRUMS).map(([k, dr]) => ({ k, dr, c: v3(...dr.c), inv: new THREE.Quaternion().setFromAxisAngle(v3(1, 0, 0), -dr.tilt) }));
const insideDrum = (p, d, pad) => { const q = p.clone().sub(d.c).applyQuaternion(d.inv); return Math.hypot(q.x, q.z) < d.dr.r + pad && q.y < pad && q.y > -d.dr.h - pad; };
const insideKick = (p, pad) => { const q = p.clone().sub(v3(...KICK.c)); return Math.hypot(q.x, q.y) < KICK.r + pad && Math.abs(q.z) < KICK.length / 2 + pad; };

for (let f = 0; f < frames; f++) {
  const t = f / FPS; const r = rigAt(t);
  poseModel(bones, rest, r);
  const mm = measureModel(bones);
  const inv = r.torsoM.clone().invert();
  const torsoD = (p) => { const q = p.clone().applyMatrix4(inv); q.x /= TORSO.sx; q.z /= TORSO.sz; return segPt(v3(0, TORSO.y - TORSO.len / 2, 0), v3(0, TORSO.y + TORSO.len / 2, 0), q) - TORSO.r; };
  const arms = {};
  for (const a of ["L", "R"]) {
    const P = r["pose" + a], d = P.dir;
    // The model must put its grip, shoulder and foot where the rig asked.
    const we = mm[a + "wrist"].distanceTo(r["wrist" + a]);
    if (we > fit.wrist) { fit.wrist = we; fit.wristAt = `${a} f${f}`; }
    fit.shoulder = Math.max(fit.shoulder, mm[a + "shoulder"].distanceTo(r["S" + a]));
    fit.foot = Math.max(fit.foot, mm[a + "foot"].distanceTo(r.feet[a]));
    // H: the fist around the stick; the forearm runs from the elbow to the wrist beside it.
    const S = mm[a + "shoulder"], E = mm[a + "elbow"], W = mm[a + "wrist"], H = P.hand;
    const tip = P.hand.clone().addScaledVector(d, STICK), butt = P.hand.clone().addScaledVector(d, -0.3);
    arms[a] = { E, W, H, tip, butt };
    // Reach is judged on the rig's wrist target: a model wrist that stops short would hide it.
    const over = r["wrist" + a].distanceTo(r["S" + a]) - (ARM_LEN[a].upper + ARM_LEN[a].fore); if (over > 0.01) note(`${a} arm overstretched`, f, over);
    const h = hitFrames[a].get(f); if (h) { const e = tip.distanceTo(tipFor(a, h.kit)); hitErr.push(e); if (e > 0.1) note(`${a} tip off target on hit`, f, e); }
    const hd = Math.min(segPt(butt, tip, r.headWorld) - HEAD_R - 0.045, segPt(E, W, r.headWorld) - HEAD_R - 0.2, H.distanceTo(r.headWorld) - HEAD_R - 0.26);
    if (hd < 0) note(`${a} stick/arm/hand inside head`, f, -hd);
    let td = Infinity;
    for (let i = 0; i <= 10; i++) { td = Math.min(td, torsoD(butt.clone().lerp(tip, i / 10)) - 0.045, torsoD(E.clone().lerp(W, i / 10)) - 0.2); }
    td = Math.min(td, torsoD(H) - 0.26, torsoD(E) - 0.22);
    if (td < -0.05) note(`${a} stick/arm inside torso`, f, -td);
    for (const dd of drumFrames) {
      for (let i = 0; i <= 10; i++) {
        const q = butt.clone().lerp(tip, i / 10).sub(dd.c).applyQuaternion(dd.inv); const rad = Math.hypot(q.x, q.z);
        const limit = i === 10 ? -0.08 : -0.03;
        if (rad < dd.dr.r && q.y < limit && q.y > -dd.dr.h) { note(`${a} stick through ${dd.k}`, f, Math.min(dd.dr.r - rad, -q.y)); break; }
      }
      const qh = H.clone().sub(dd.c).applyQuaternion(dd.inv); const rh = Math.hypot(qh.x, qh.z);
      if (rh < dd.dr.r + 0.2 && qh.y < 0.26 && qh.y > -dd.dr.h - 0.26) note(`${a} hand into ${dd.k}`, f, 0.26 - qh.y);
    }
    for (let i = 0; i <= 10; i++) { const p = butt.clone().lerp(tip, i / 10); if (insideKick(p, 0)) { note(`${a} stick through kick`, f, 0.1); break; } }
    for (const [k, cy] of Object.entries(CYMBALS)) {
      const c = v3(...cy.c); const q0 = tiltToDrummer(cy.c, cy.tilt).invert();
      for (let i = 0; i <= 9; i++) {
        const q = butt.clone().lerp(tip, i / 10).sub(c).applyQuaternion(q0);
        if (Math.hypot(q.x, q.z) < cy.r && Math.abs(q.y) < 0.06) { note(`${a} stick through ${k}`, f, 0.06 - Math.abs(q.y)); break; }
      }
    }
    // Legs (thigh radius ~0.5, shin ~0.35) must stay out of the drums and the kick.
    const hip = bones[(a === "L" ? "Right" : "Left") + "UpLeg"].getWorldPosition(new THREE.Vector3());
    const knee = mm[a + "knee"], foot = mm[a + "foot"];
    for (let i = 0; i <= 10; i++) {
      const th = hip.clone().lerp(knee, i / 10), sh = knee.clone().lerp(foot, i / 10);
      for (const dd of drumFrames) {
        if (insideDrum(th, dd, 0.45) || insideDrum(sh, dd, 0.3)) { note(`${a} leg into ${dd.k}`, f, 0.1); break; }
      }
      if (insideKick(th, 0.45) || insideKick(sh, 0.3)) { note(`${a} leg into kick`, f, 0.1); break; }
    }
  }
  const ss = segSeg(arms.L.butt, arms.L.tip, arms.R.butt, arms.R.tip); if (ss < 0.09) note("sticks collide", f, 0.09 - ss);
  const ff = segSeg(arms.L.E, arms.L.W, arms.R.E, arms.R.W); if (ff < 0.38) note("forearms collide", f, 0.38 - ff);
  if (arms.L.H.distanceTo(arms.R.H) < 0.55) note("fists collide", f, 0.55 - arms.L.H.distanceTo(arms.R.H));
}
hitErr.sort((a, b) => a - b);
console.log(`frames checked: ${frames}; hits checked: ${hitErr.length}; tip error on hit frames: median ${hitErr[hitErr.length >> 1]?.toFixed(3)}, max ${hitErr.at(-1)?.toFixed(3)} (units; a drum head radius is 0.7-1.05)`);
console.log(`model fit (max distance from target): wrist ${fit.wrist.toFixed(3)} (${fit.wristAt}), shoulder ${fit.shoulder.toFixed(3)}, foot ${fit.foot.toFixed(3)}`);
const keys = Object.keys(issues).sort();
if (!keys.length) console.log("no problems found");
for (const k of keys) console.log(`${k}: ${issues[k]} frames (worst frame ${worst[k].f}, depth ${worst[k].amt})`);
if (keys.length || hitErr.at(-1) > 0.01 || fit.wrist > 0.02 || fit.shoulder > 0.05 || fit.foot > 0.02) process.exit(1);
