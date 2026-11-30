// Turns detected drum classes into kit pieces, then gives every hand hit to an arm.
import events from "../public/events.json";

export type Kit = "kick" | "snare" | "hat" | "tom1" | "tom2" | "floor" | "ride" | "crashL" | "crashR";
// L = screen-left arm (drummer's right hand), R = screen-right arm (drummer's left hand).
export type Arm = "L" | "R";
export type Hit = { t: number; kit: Kit; v: number };

type Raw = { t: number; piece: "kick" | "snare" | "tom" | "hat" | "cymbal"; v: number };
export const FPS = 60;
// Hits snap to the nearest video frame (at most 8 ms off), so a stick can touch its drum on an exact frame.
const RAW = (events.hits as Raw[])
  .map((h) => ({ ...h, t: Math.round(h.t * FPS) / FPS }))
  .sort((a, b) => a.t - b.t);

const TOM_RUN_GAP = 0.35; // tom hits closer than this belong to one fill
const RIDE_GAP = 0.45; // cymbal hits closer than this (and without a kick) are a ride pattern
const TOGETHER = 0.03; // hits within 30 ms are played at the same time
const MIN_REPEAT = 0.05; // one hand cannot strike twice within 50 ms
const COMFORT = 0.12; // a hand that rested this long plays its own side; otherwise the other hand helps
// Left-to-right order of the pieces as the drummer sees them (drummer's right = negative).
const ORDER: Record<Exclude<Kit, "kick">, number> = { ride: -3.2, floor: -2.2, crashL: -2.2, tom2: -0.75, snare: 0.45, tom1: 0.75, hat: 2.3, crashR: 2.4 };

const toKit = (): Hit[] => {
  const out: Hit[] = [];
  const kicks = RAW.filter((h) => h.piece === "kick").map((h) => h.t);
  const toms = RAW.filter((h) => h.piece === "tom");
  let crashSide: Kit = "crashL";
  let prevCymbal = -Infinity;
  let single = 0;

  // A fill rolls from the high tom down to the floor tom.
  for (let i = 0; i < toms.length; ) {
    let j = i + 1;
    while (j < toms.length && toms[j].t - toms[j - 1].t < TOM_RUN_GAP) j++;
    const n = j - i;
    const order: Kit[] = ["tom1", "tom2", "floor"];
    for (let k = 0; k < n; k++) {
      const kit = n === 1 ? order[single++ % 3] : order[Math.min(2, Math.floor((3 * k) / n))];
      out.push({ ...toms[i + k], kit });
    }
    i = j;
  }

  for (const h of RAW) {
    if (h.piece === "tom") continue;
    if (h.piece === "cymbal") {
      const withKick = kicks.some((k) => Math.abs(k - h.t) < 0.04);
      let kit: Kit = "ride";
      if (withKick || h.t - prevCymbal >= RIDE_GAP) {
        crashSide = crashSide === "crashL" ? "crashR" : "crashL";
        kit = crashSide;
      }
      prevCymbal = h.t;
      out.push({ t: h.t, v: h.v, kit });
    } else {
      out.push({ t: h.t, v: h.v, kit: h.piece });
    }
  }
  return out.sort((a, b) => a.t - b.t);
};

// Arms that can reach each piece, preferred arm first.
const REACH: Record<Exclude<Kit, "kick">, Arm[]> = {
  hat: ["R"], crashR: ["R"], tom1: ["R", "L"], snare: ["R", "L"],
  tom2: ["L", "R"], floor: ["L"], ride: ["L"], crashL: ["L"],
};
const PRIORITY: Record<Exclude<Kit, "kick">, number> = {
  crashL: 5, crashR: 5, snare: 4, tom1: 3, tom2: 3, floor: 3, ride: 2, hat: 1,
};

const assign = (hits: Hit[]) => {
  const arms: Record<Arm, Hit[]> = { L: [], R: [] };
  const last: Record<Arm, number> = { L: -Infinity, R: -Infinity };
  const lastKit: Partial<Record<Arm, keyof typeof REACH>> = {};
  const hand = hits.filter((h) => h.kit !== "kick") as (Hit & { kit: keyof typeof REACH })[];

  for (let i = 0; i < hand.length; ) {
    let j = i + 1;
    while (j < hand.length && hand[j].t - hand[i].t < TOGETHER) j++;
    // Pieces only one arm can reach go first; among those, the more important piece wins.
    const group = hand.slice(i, j).sort(
      (a, b) => REACH[a.kit].length - REACH[b.kit].length || PRIORITY[b.kit] - PRIORITY[a.kit],
    );
    const used = new Set<Arm>();
    for (const h of group) {
      const free = REACH[h.kit].filter((a) => !used.has(a) && h.t - last[a] >= MIN_REPEAT);
      if (!free.length) continue; // no free hand: this hit is not animated
      // The natural-side hand plays when it is rested, so arms rarely cross. In fast passages the
      // other hand takes over (alternating sticking).
      const natural = REACH[h.kit][0];
      const other = free.find((a) => a !== natural);
      // Arm L (drummer's right hand) must stay on the drummer's right of arm R, and the other way round.
      const crosses = (a: Arm) => {
        const p = lastKit[a === "L" ? "R" : "L"];
        return p !== undefined && (a === "L" ? ORDER[h.kit] > ORDER[p] : ORDER[h.kit] < ORDER[p]);
      };
      const naturalFree = free.includes(natural);
      const arm =
        naturalFree && h.t - last[natural] >= COMFORT ? natural
        : other && !crosses(other) ? other
        : naturalFree ? natural
        : other!;
      used.add(arm);
      last[arm] = h.t;
      lastKit[arm] = h.kit;
      arms[arm].push(h);
    }
    i = j;
  }
  return arms;
};

export const HITS = toKit();
export const ARM_HITS = assign(HITS);
export const KICKS = HITS.filter((h) => h.kit === "kick");
