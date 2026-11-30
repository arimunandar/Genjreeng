import { useThree } from "@react-three/fiber";
import { ThreeCanvas } from "@remotion/three";
import { useEffect, useState } from "react";
import { AbsoluteFill, Audio, cancelRender, continueRender, delayRender, staticFile, useCurrentFrame } from "remotion";
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import events from "../public/events.json";
import { Bones, JOINTS, Rest, captureRest, poseModel } from "./pose-model";
import { CYMBALS, DRUMS, FEET, HIP_Y, KICK, Pose, SCALE, STICK, UP, V, V3t, rigAt, tiltToDrummer, v3 } from "./rig3d";
import { FPS } from "./Drummer";
import { FIRST_CUT, cameraAt } from "./shots";
import { clamp01, flash, since } from "./timing";

const OUTLINE = "#2b1d2e";
const SHELL = "#d93b3b";
const METAL = "#b8c0d0";
const BRASS = "#f4c542";
const WOOD = "#e8c27a";

// ---------- materials and shared geometry ----------
const GRADIENT = (() => {
  const tex = new THREE.DataTexture(new Uint8Array([110, 190, 255]), 3, 1, THREE.RedFormat);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.needsUpdate = true;
  return tex;
})();
const MATS = new Map<string, THREE.MeshToonMaterial>();
const toon = (color: string) => {
  if (!MATS.has(color)) MATS.set(color, new THREE.MeshToonMaterial({ color, gradientMap: GRADIENT }));
  return MATS.get(color)!;
};
// Ink outline: back faces pushed out along the normals (inverted hull).
const INK = new THREE.MeshBasicMaterial({ color: OUTLINE, side: THREE.BackSide });
INK.onBeforeCompile = (sh) => {
  sh.vertexShader = sh.vertexShader.replace("#include <begin_vertex>", "vec3 transformed = position + normal * 0.035;");
};
const HEAD_MATS = Object.fromEntries(
  ["snare", "tom1", "tom2", "floor", "kick"].map((k) => [k, new THREE.MeshToonMaterial({ color: "#f3eee4", gradientMap: GRADIENT, emissive: "#ffffff", emissiveIntensity: 0 })]),
) as Record<string, THREE.MeshToonMaterial>;

const SPHERE = new THREE.SphereGeometry(1, 32, 20);
const GEOS = new Map<string, THREE.BufferGeometry>();
const geo = (key: string, make: () => THREE.BufferGeometry) => {
  if (!GEOS.has(key)) GEOS.set(key, make());
  return GEOS.get(key)!;
};
const capsule = (r: number, len: number) => geo(`cap${r}-${len.toFixed(2)}`, () => new THREE.CapsuleGeometry(r, len, 6, 16));
const cylinder = (r: number, h: number) => geo(`cyl${r}-${h}`, () => new THREE.CylinderGeometry(r, r, h, 40));
const torus = (r: number, t: number) => geo(`tor${r}-${t}`, () => new THREE.TorusGeometry(r, t, 8, 48));
const cymbalGeo = (r: number) =>
  geo(`cym${r}`, () => {
    const pts = [[0, 0.1], [0.13, 0.095], [0.17, 0.04], [1, 0], [1, -0.02], [0.17, 0.02], [0.12, 0.07], [0, 0.075]];
    // Points run from the rim inward on the top so the faces point outward (visible).
    return new THREE.LatheGeometry(pts.reverse().map(([x, y]) => new THREE.Vector2(x * r, y * (r > 1 ? 1.2 : 1))), 48);
  });
const STAR = (() => {
  const s = new THREE.Shape();
  for (let i = 0; i < 10; i++) {
    const a = Math.PI / 2 + (i * Math.PI) / 5;
    const r = i % 2 ? 0.26 : 0.6;
    if (i) s.lineTo(r * Math.cos(a), r * Math.sin(a));
    else s.moveTo(r * Math.cos(a), r * Math.sin(a));
  }
  return new THREE.ShapeGeometry(s);
})();

type PartProps = {
  g: THREE.BufferGeometry;
  color?: string;
  mat?: THREE.Material;
  p?: V3t | V;
  r?: V3t;
  q?: THREE.Quaternion;
  s?: V3t | number;
  ink?: false | "normal" | V3t; // V3t = outline by scaling (for flat-capped shapes)
};
const Part = ({ g, color = "#fff", mat, p, r, q, s, ink = "normal" }: PartProps) => (
  <group position={p as V3t} rotation={r} quaternion={q} scale={s as V3t}>
    <mesh geometry={g} material={mat ?? toon(color)} castShadow receiveShadow />
    {ink === "normal" && <mesh geometry={g} material={INK} />}
    {Array.isArray(ink) && <mesh geometry={g} material={INK} scale={ink} />}
  </group>
);

// Capsule from a to b.
const Limb = ({ a, b, r, color }: { a: V; b: V; r: number; color: string }) => {
  const d = b.clone().sub(a);
  const len = Math.max(0.01, d.length());
  const q = new THREE.Quaternion().setFromUnitVectors(UP, d.normalize());
  return <Part g={capsule(r, Math.round(len * 20) / 20)} color={color} p={a.clone().add(b).multiplyScalar(0.5)} q={q} />;
};
// Thin metal rod from a to b (stands, mounts).
const Rod = ({ a, b, r = 0.05 }: { a: V; b: V; r?: number }) => <Limb a={a} b={b} r={r} color={METAL} />;
const Tripod = ({ x, z, top }: { x: number; z: number; top: number }) => (
  <group>
    <Rod a={v3(x, top, z)} b={v3(x, 0.6, z)} />
    {[0, 2.1, 4.2].map((a) => (
      <Rod key={a} a={v3(x, 0.9, z)} b={v3(x + 0.6 * Math.cos(a), 0.03, z + 0.6 * Math.sin(a))} r={0.04} />
    ))}
  </group>
);

// ---------- kit ----------
const Drum3D = ({ kit, t }: { kit: keyof typeof DRUMS; t: number }) => {
  const { c, r, h, tilt } = DRUMS[kit];
  const f = flash(kit, t);
  HEAD_MATS[kit].emissiveIntensity = 0.5 * f;
  return (
    <group position={c} rotation={[tilt, 0, 0]}>
      <group position={[0, -0.05 * f, 0]}>
        <Part g={cylinder(r, h)} color={SHELL} p={[0, -h / 2, 0]} ink={[1.04, 1.03, 1.04]} />
        <Part g={cylinder(r * 0.97, 0.03)} mat={HEAD_MATS[kit]} p={[0, 0.01, 0]} ink={false} />
        <Part g={torus(r, 0.04)} color={METAL} r={[Math.PI / 2, 0, 0]} p={[0, 0.02, 0]} />
        <Part g={torus(r, 0.04)} color={METAL} r={[Math.PI / 2, 0, 0]} p={[0, -h, 0]} />
        {Array.from({ length: 8 }, (_, i) => {
          const a = (i / 8) * Math.PI * 2;
          return <Part key={i} g={capsule(0.04, h * 0.4)} color={METAL} p={[(r + 0.03) * Math.cos(a), -h / 2, (r + 0.03) * Math.sin(a)]} ink={false} />;
        })}
      </group>
    </group>
  );
};

const Cymbal3D = ({ kit, t }: { kit: keyof typeof CYMBALS; t: number }) => {
  const { c, r, swing } = CYMBALS[kit];
  const { dt, v } = since(kit, t);
  const wob = Number.isFinite(dt) ? swing * (0.5 + 0.5 * v) * Math.exp(-dt * 5) : 0;
  const hat = kit === "hat";
  const close = hat ? 0.05 * flash("hat", t) : 0;
  return (
    <group>
      <Tripod x={c[0]} z={c[2]} top={c[1] - 0.1} />
      {hat && <Part g={cymbalGeo(r)} color="#c99a22" p={[c[0], c[1] - 0.16, c[2]]} r={[Math.PI, 0, 0]} ink={[1.02, 1.5, 1.02]} />}
      <group position={[c[0], c[1] - close, c[2]]} quaternion={tiltToDrummer(c, CYMBALS[kit].tilt)}>
        <group rotation={[wob * Math.sin(dt * 30), 0, wob * Math.cos(dt * 27)]}>
        <Part g={cymbalGeo(r)} color={BRASS} ink={[1.02, 1.5, 1.02]} />
        {hat && <Rod a={v3(0, 0, 0)} b={v3(0, 0.6, 0)} r={0.03} />}
        </group>
      </group>
    </group>
  );
};

const Kick3D = ({ t }: { t: number }) => {
  const { c, r, length } = KICK;
  const f = flash("kick", t);
  HEAD_MATS.kick.emissiveIntensity = 0.3 * f;
  const front = length / 2;
  return (
    <group position={c}>
      <group rotation={[Math.PI / 2, 0, 0]}>
        <Part g={cylinder(r, length)} color={SHELL} ink={[1.02, 1.01, 1.02]} />
      </group>
      <group position={[0, 0, front]} scale={1 + 0.03 * f}>
        <Part g={cylinder(r * 0.96, 0.04)} mat={HEAD_MATS.kick} r={[Math.PI / 2, 0, 0]} ink={false} />
        <Part g={torus(r, 0.09)} color={METAL} />
        <Part g={geo("emblem", () => new THREE.CircleGeometry(0.85, 48))} color="#1d2b53" p={[0, 0, 0.03]} ink={false} />
        <Part g={STAR} color={BRASS} p={[0, 0, 0.04]} s={1.1} ink={false} />
        {Array.from({ length: 10 }, (_, i) => {
          const a = (i / 10) * Math.PI * 2 + 0.3;
          return <Part key={i} g={capsule(0.05, 0.3)} color={METAL} p={[(r + 0.05) * Math.cos(a), (r + 0.05) * Math.sin(a), -0.2]} r={[Math.PI / 2, 0, 0]} ink={false} />;
        })}
      </group>
      <Part g={torus(r, 0.09)} color={METAL} p={[0, 0, -front]} />
      {[-1, 1].map((sd) => (
        <Rod key={sd} a={v3(sd * 1.7, -0.9, 0.9)} b={v3(sd * 2.2, -1.98, 1.2)} r={0.05} />
      ))}
    </group>
  );
};

const KitStands = () => {
  const fl = DRUMS.floor;
  const sn = DRUMS.snare;
  return (
    <group>
      {[[-0.8, 0.5], [0.8, 0.5], [0, -0.85]].map(([dx, dz], i) => (
        <Rod key={i} a={v3(fl.c[0] + dx * fl.r, fl.c[1] - fl.h + 0.1, fl.c[2] + dz * fl.r)} b={v3(fl.c[0] + dx * fl.r * 1.15, 0.03, fl.c[2] + dz * fl.r * 1.15)} />
      ))}
      <Tripod x={sn.c[0]} z={sn.c[2]} top={sn.c[1] - sn.h} />
      {(["tom1", "tom2"] as const).map((k) => (
        <Rod key={k} a={v3(0, 4.05, KICK.c[2])} b={v3(DRUMS[k].c[0] * 0.6, DRUMS[k].c[1] - DRUMS[k].h, DRUMS[k].c[2])} r={0.07} />
      ))}
    </group>
  );
};

// ---------- drummer (Meshy model) ----------
type Model = { root: THREE.Group; bones: Bones; rest: Rest };
// Ink outline for the skinned model: offset in the mesh's own space (metres), bends with the skeleton.
// The hull is also pushed away from the camera, so in the face's concave creases (eyes, nose, cheeks)
// the front surface hides it and only the outer silhouette shows a line.
const MODEL_INK = new THREE.MeshBasicMaterial({ color: OUTLINE, side: THREE.BackSide });
MODEL_INK.onBeforeCompile = (sh) => {
  sh.vertexShader = sh.vertexShader
    .replace("#include <begin_vertex>", "vec3 transformed = position + normal * 0.004;")
    .replace("#include <project_vertex>", "#include <project_vertex>\n  mvPosition.z -= 0.15;\n  gl_Position = projectionMatrix * mvPosition;");
};

const useModel = () => {
  const [model, setModel] = useState<Model | null>(null);
  const [handle] = useState(() => delayRender("drummer model"));
  useEffect(() => {
    // drummer_skin.jpg is the Meshy retexture (clean face); it shares the rigged model's UV layout.
    Promise.all([new GLTFLoader().loadAsync(staticFile("drummer.glb")), new THREE.TextureLoader().loadAsync(staticFile("drummer_skin.jpg"))])
      .then(([gltf, skin]) => {
        skin.flipY = false; // glTF texture convention
        skin.colorSpace = THREE.SRGBColorSpace;
        const root = new THREE.Group();
        root.scale.setScalar(SCALE);
        root.add(gltf.scene);
        const skinned: THREE.SkinnedMesh[] = [];
        gltf.scene.traverse((o) => {
          if ((o as THREE.SkinnedMesh).isSkinnedMesh) skinned.push(o as THREE.SkinnedMesh);
        });
        for (const mesh of skinned) {
          mesh.material = new THREE.MeshToonMaterial({ map: skin, gradientMap: GRADIENT });
          mesh.castShadow = true;
          mesh.frustumCulled = false; // posed far from its bind pose, the default bounds would cull it
          const ink = new THREE.SkinnedMesh(mesh.geometry, MODEL_INK);
          ink.frustumCulled = false;
          ink.bind(mesh.skeleton, mesh.bindMatrix);
          mesh.parent!.add(ink);
        }
        const bones = Object.fromEntries(JOINTS.map((n) => [n, gltf.scene.getObjectByName(n)!])) as Bones;
        setModel({ root, bones, rest: captureRest(bones) });
        continueRender(handle);
      })
      .catch((e) => cancelRender(e));
  }, [handle]);
  return model;
};

// Fist built around the stick, shaped like a real grip: the stick lies against the palm, four curled
// fingers (slightly overlapping, so they read as one fist) wrap over it from the palm's edge, and the
// thumb lies along the stick toward the tip. X = stick direction, Y = toward the wrist.
const FIST_SKIN = "#d4a08a"; // sampled from the concept image's face
const FINGER = geo("finger", () => new THREE.TorusGeometry(0.12, 0.1, 12, 24, (280 * Math.PI) / 180));
const PALM_BOX = geo("palm", () => new RoundedBoxGeometry(0.6, 0.55, 0.3, 4, 0.12));
const Fist = ({ grip, dir, wrist }: { grip: V; dir: V; wrist: V }) => {
  const X = dir.clone().normalize();
  const toW = wrist.clone().sub(grip);
  const Y = toW.sub(X.clone().multiplyScalar(toW.dot(X))).normalize();
  const Z = X.clone().cross(Y);
  const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(X, Y, Z));
  const thumbSide = Z.y >= 0 ? 1 : -1; // thumb on the upper side; the palm rests on the other side
  return (
    <group position={grip} quaternion={q}>
      <Part g={PALM_BOX} color={FIST_SKIN} p={[0, 0.27, -thumbSide * 0.08]} />
      {[-0.21, -0.07, 0.07, 0.21].map((x, i) => (
        // Torus axis turned onto the stick; the open part of the curl faces the palm.
        <Part key={i} g={FINGER} color={FIST_SKIN} p={[x, 0, 0]} r={[0, Math.PI / 2, Math.PI / 2 + (thumbSide > 0 ? 0.5 : -0.5)]} s={i === 0 ? 0.85 : 1} />
      ))}
      <Part g={capsule(0.095, 0.24)} color={FIST_SKIN} p={[0.2, 0.08, thumbSide * 0.17]} r={[0, 0, Math.PI / 2]} />
    </group>
  );
};

const StickAndFist = ({ pose, wrist }: { pose: Pose; wrist: V }) => (
  <group>
    <Limb a={pose.hand.clone().addScaledVector(pose.dir, -0.3)} b={pose.hand.clone().addScaledVector(pose.dir, STICK)} r={0.045} color={WOOD} />
    <Fist grip={pose.hand} dir={pose.dir} wrist={wrist} />
  </group>
);

const Pedals = ({ kneeLift }: { kneeLift: number }) => {
  const backHead = KICK.c[2] - KICK.length / 2;
  return (
    <group>
      {(["L", "R"] as const).map((a) => (
        <Part key={a} g={geo("pedal", () => new THREE.BoxGeometry(0.5, 0.08, 1.1))} color={METAL} p={[FEET[a].x, 0.06, FEET[a].z + 0.35]} />
      ))}
      {/* Kick beater touches the head on each kick and swings back with the foot */}
      <group position={[FEET.L.x, 0.6, backHead - 0.3]} rotation={[0.22 - 0.9 * kneeLift, 0, 0]}>
        <Rod a={v3(0, 0, 0)} b={v3(0, 1.2, 0)} r={0.035} />
        <Part g={SPHERE} color="#eee" p={[0, 1.25, 0]} s={0.13} />
      </group>
      {/* Throne: the seat top sits just under the hips */}
      <Part g={cylinder(0.85, 0.28)} color="#1f1a24" p={[0, HIP_Y - 0.78, -0.1]} ink={[1.04, 1.1, 1.04]} />
      <Tripod x={0} z={-0.1} top={HIP_Y - 0.92} />
    </group>
  );
};

// ---------- world ----------
const BUILDINGS = Array.from({ length: 18 }, (_, i) => {
  const r = (k: number) => Math.abs(Math.sin(i * 12.9898 + k * 78.233) * 43758.5453) % 1;
  return { x: -34 + i * 4 + r(1) * 2, z: -22 - r(2) * 8, w: 3 + r(3) * 2, h: 8 + r(4) * 18 };
});
const World = ({ beatPulse }: { beatPulse: number }) => (
  <group>
    <mesh rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
      <planeGeometry args={[160, 160]} />
      <meshToonMaterial color="#2a1f3d" gradientMap={GRADIENT} />
    </mesh>
    <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.01, 1]} receiveShadow>
      <circleGeometry args={[5.6, 64]} />
      <meshToonMaterial color="#7a2f3f" gradientMap={GRADIENT} />
    </mesh>
    <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.02, 1]}>
      <ringGeometry args={[5.0, 5.15, 64]} />
      <meshBasicMaterial color="#c4566a" />
    </mesh>
    {BUILDINGS.map((b, i) => (
      <group key={i} position={[b.x, b.h / 2, b.z]}>
        <mesh>
          <boxGeometry args={[b.w, b.h, 3]} />
          <meshBasicMaterial color="#2c2350" />
        </mesh>
        {Array.from({ length: Math.floor(b.h / 2.2) * 2 }, (_, j) => (
          <mesh key={j} position={[(j % 2 ? 0.6 : -0.6) * (b.w / 3), -b.h / 2 + 1.5 + Math.floor(j / 2) * 2.2, 1.52]}>
            <planeGeometry args={[0.7, 0.9]} />
            <meshBasicMaterial color={(i * 7 + j) % 4 === 0 ? "#ffd27a" : "#3d3470"} />
          </mesh>
        ))}
      </group>
    ))}
    {/* Stage light beams pulse with the beat */}
    {[[-6, "#ff4fa3"], [6, "#4fd8ff"]].map(([x, col]) => (
      <mesh key={x as number} position={[x as number, 9, -2]} rotation={[0, 0, (x as number) > 0 ? 0.35 : -0.35]}>
        <coneGeometry args={[3, 18, 32, 1, true]} />
        <meshBasicMaterial color={col as string} transparent opacity={0.08 + 0.12 * beatPulse} depthWrite={false} side={THREE.DoubleSide} blending={THREE.AdditiveBlending} />
      </mesh>
    ))}
  </group>
);

const Scene = ({ model }: { model: Model }) => {
  const t = useCurrentFrame() / FPS;
  const { camera, scene } = useThree();
  scene.background = new THREE.Color("#3a2d63");
  scene.fog = new THREE.Fog("#3a2d63", 30, 75);

  const cam = cameraAt(t);
  const pc = camera as THREE.PerspectiveCamera;
  pc.position.set(...cam.position);
  pc.fov = cam.fov;
  pc.near = 0.1;
  pc.far = 200;
  pc.lookAt(...cam.look);
  pc.updateProjectionMatrix();

  const r = rigAt(t);
  poseModel(model.bones, model.rest, r);

  return (
    <>
      <ambientLight intensity={0.9} />
      <directionalLight position={[6, 14, 12]} intensity={2.2} castShadow shadow-mapSize={[2048, 2048]} shadow-camera-left={-9} shadow-camera-right={9} shadow-camera-top={12} shadow-camera-bottom={-4} />
      <directionalLight position={[-8, 8, -8]} intensity={1.2} color="#ff6fb5" />
      <directionalLight position={[9, 6, -6]} intensity={0.9} color="#4fd8ff" />

      <World beatPulse={r.kickFlash} />
      <Kick3D t={t} />
      <KitStands />
      {(Object.keys(DRUMS) as (keyof typeof DRUMS)[]).map((k) => (
        <Drum3D key={k} kit={k} t={t} />
      ))}
      {(Object.keys(CYMBALS) as (keyof typeof CYMBALS)[]).map((k) => (
        <Cymbal3D key={k} kit={k} t={t} />
      ))}

      <Pedals kneeLift={r.kneeLift} />
      <primitive object={model.root} />
      <StickAndFist pose={r.poseL} wrist={r.wristL} />
      <StickAndFist pose={r.poseR} wrist={r.wristR} />
    </>
  );
};

export const Drummer3D = ({ title }: { title: string }) => {
  const t = useCurrentFrame() / FPS;
  const titleOpacity = clamp01((FIRST_CUT - t) / 0.4);
  const model = useModel();
  return (
  <AbsoluteFill style={{ backgroundColor: "#3a2d63" }}>
    <Audio src={staticFile("audio.wav")} />
    {model && (
      <ThreeCanvas width={1080} height={1920} shadows flat gl={{ antialias: true }} camera={{ fov: 40, near: 0.1, far: 200 }}>
        <Scene model={model} />
      </ThreeCanvas>
    )}
    <AbsoluteFill style={{ padding: "150px 70px", fontFamily: "Helvetica, Arial", pointerEvents: "none", opacity: titleOpacity }}>
      <div style={{ color: "#fff", fontWeight: 700, fontSize: 64, textShadow: "0 4px 0 #2b1d2e" }}>{title}</div>
      <div style={{ color: "#ffd27a", fontSize: 34, marginTop: 8, textShadow: "0 3px 0 #2b1d2e" }}>music-sync POC · {events.tempo} bpm</div>
    </AbsoluteFill>
  </AbsoluteFill>
  );
};
