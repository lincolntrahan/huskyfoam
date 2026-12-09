import type { Profile } from '../geom/profile';
import type { Vec2 } from '../geom/vec';
import type { JobSettings, MachinePreset } from '../types';
import { generateCut, projector } from './pipeline';

export type AlignH = 'center' | 'left' | 'right';
export type AlignV = 'middle' | 'bottom' | 'top';

/**
 * How the part sits on the machine (SPEC M2d). The user arranges the profiles relative to
 * each other (transforms, profile distance); everything else follows from these:
 * - along the wire, the left profile is `profileFromLeft` from the left carriage;
 * - vertically, the lowest profile point is `floor` above Y = 0, or higher if a carriage would
 *   otherwise go below its travel limit (a steep slope between the profiles);
 * - in X, the block's front face (or the profiles' front, with no block) sits `setback` past the
 *   X travel limit, so jogs up and down at home's X clear the block; further back if a carriage
 *   would otherwise go past the limit, then on the nearest whole inch (25 mm) from X = 0 that works;
 * - the block is placed around the profiles by the three alignments.
 */
export interface Layout {
  /** Left carriage plane to the left-hand profile plane (along the wire). */
  profileFromLeft: number;
  /** Height of the lowest profile point above the floor (Y = 0). */
  floor: number;
  /** Foam block size: w along the chord (X), h vertical (Y), len along the wire. 0 = not set. */
  block: { w: number; h: number; len: number };
  /** Profiles in the block along the wire: centred, or flush with the left / right face. */
  alongWire: AlignH;
  /** Profiles in the block along the chord (X): centred, or flush with the -X / +X side. */
  alongChord: AlignH;
  /** Profiles in the block vertically: centred, or on the bottom / top face. */
  vertical: AlignV;
  /**
   * Foam left between the profiles and the block face they're set against: the top or bottom face,
   * or the -X / +X side (the ends along the wire stay flush). Missing = the default.
   */
  faceMargin?: number;
  /** Gap between X = 0 (the travel limit) and the block's front face. Missing = the default. */
  setback?: number;
}

/** Default setback of the block from X = 0: 1 in (25 mm). */
export const defaultSetback = (machine: MachinePreset) => (machine.units === 'mm' ? 25 : 1);

/** Default face margin: 0.1 in (2.5 mm). */
export const defaultFaceMargin = (machine: MachinePreset) => (machine.units === 'mm' ? 2.5 : 0.1);

export const defaultLayout = (machine: MachinePreset, distance: number): Layout => ({
  profileFromLeft: (machine.carriageSpacing - distance) / 2,
  floor: machine.units === 'mm' ? 6 : 0.25,
  block: { w: 0, h: 0, len: 0 },
  alongWire: 'center',
  alongChord: 'center',
  vertical: 'middle',
  faceMargin: defaultFaceMargin(machine),
  setback: defaultSetback(machine),
});

/** Where the block's ends and the profile planes are along the wire (from the left carriage). */
export function wireLayout(job: JobSettings, layout: Layout) {
  const distance = job.profile.distance ?? job.span;
  const zL = layout.profileFromLeft;
  const zR = zL + distance;
  const len = layout.block.len > 0 ? layout.block.len : distance;
  const left = layout.alongWire === 'left' ? zL : layout.alongWire === 'right' ? zR - len : (zL + zR) / 2 - len / 2;
  // inset of the root profile from the block's root face
  const inset = job.rootSide === 'left' ? zL - left : left + len - zR;
  return { distance, span: len, rootFaceFromLeft: left, inset };
}

function bounds(pts: Vec2[]) {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const p of pts) {
    x0 = Math.min(x0, p.x);
    y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x);
    y1 = Math.max(y1, p.y);
  }
  return { x0, y0, x1, y1 };
}

export interface Placement {
  /** The job with profile planes, part offset and block worked out. */
  job: JobSettings;
  /**
   * Set when the floor offset was too low: a carriage would have gone below its Y travel limit,
   * so the profiles were raised. The lowest profile point's actual height above Y = 0.
   */
  raisedTo: number | null;
  /**
   * Set when the vertical alignment would have put the block below the floor: the profiles were
   * raised so the block sits on Y = 0 with them still in place in it. The lowest profile point's
   * resulting height above Y = 0.
   */
  liftedTo: number | null;
}

/**
 * Resolve a job's layout into the positions the cut uses: profile planes, the part offset and
 * the block rectangle. Jobs without a layout (older projects) are returned unchanged.
 * `hold`: keep this part offset instead of fitting it (while the user drags a profile).
 */
export function placeJob(job: JobSettings, root: Profile[], tip: Profile[], machine: MachinePreset, hold?: Vec2 | null): JobSettings {
  return placeLayout(job, root, tip, machine, hold).job;
}

export function placeLayout(job: JobSettings, root: Profile[], tip: Profile[], machine: MachinePreset, hold?: Vec2 | null): Placement {
  const done = (j: JobSettings, raisedTo: number | null = null, liftedTo: number | null = null): Placement => ({ job: j, raisedTo, liftedTo });
  const layout = job.layout;
  if (!layout) return done(job);
  const w = wireLayout(job, layout);
  const base: JobSettings = {
    ...job,
    span: w.span,
    rootFaceFromLeft: w.rootFaceFromLeft,
    profile: { distance: w.distance, inset: w.inset },
    offset: { x: 0, y: 0 },
    block: { x: 0, y: 0, w: 0, h: 0 },
  };
  if (!root.length || !tip.length) return done(base);

  // Lay the part out at no offset, then shift it (the cut is translation-invariant).
  const first = generateCut(root, tip, base, machine);
  const outlines = first.pairs.length ? first.pairs.flatMap((p) => [...p.pts.root, ...p.pts.tip]) : [...first.profilePts.root, ...first.profilePts.tip];
  if (!outlines.length) return done(base);
  const b0 = bounds(outlines);

  const { w: bw, h: bh } = layout.block;
  const margin = layout.faceMargin ?? defaultFaceMargin(machine);
  const blockFor = (o: Vec2) => {
    const b = { x0: b0.x0 + o.x, x1: b0.x1 + o.x, y0: b0.y0 + o.y, y1: b0.y1 + o.y };
    return bw > 0 && bh > 0
      ? {
          x: layout.alongChord === 'left' ? b.x0 - margin : layout.alongChord === 'right' ? b.x1 - bw + margin : (b.x0 + b.x1) / 2 - bw / 2,
          y: layout.vertical === 'bottom' ? b.y0 - margin : layout.vertical === 'top' ? b.y1 - bh + margin : (b.y0 + b.y1) / 2 - bh / 2,
          w: bw,
          h: bh,
        }
      : base.block;
  };

  let offset = hold ?? null;
  let raisedTo: number | null = null;
  if (!offset) {
    // the closest any carriage comes to -X, and how low it goes, along the kerfed cut, before shifting
    const project = projector(base, machine);
    let minX = Infinity;
    let minY = Infinity;
    for (const pr of first.pairs) {
      for (const s of pr.kerfStations) {
        const c = project(s.r, s.t);
        minX = Math.min(minX, c.left.x, c.right.x);
        minY = Math.min(minY, c.left.y, c.right.y);
      }
    }
    // the minor cut-in points sit out from the part (towards home), so they count too
    const plan = first.plan;
    if (plan) {
      for (const p of first.path) {
        const st = plan.steps[p.step];
        if (p.speed === 'gap' || st?.kind !== 'line' || plan.points[st.to]?.kind !== 'approach') continue;
        const c = project(p.r, p.t);
        minX = Math.min(minX, c.left.x, c.right.x);
        minY = Math.min(minY, c.left.y, c.right.y);
      }
    }
    if (!Number.isFinite(minX)) minX = b0.x0; // no cut yet (e.g. unmatched splits): use the outlines
    let dy = layout.floor - b0.y0;
    // never lower the part so far that a carriage passes its bottom travel limit
    const lowest = machine.travel.y[0] - minY;
    if (Number.isFinite(minY) && dy < lowest - 1e-9) {
      dy = lowest;
      raisedTo = b0.y0 + dy;
    }
    // the block's front (or the profiles' front) at the setback, unless a carriage needs it further back
    const front = bw > 0 && bh > 0 ? blockFor({ x: 0, y: 0 }).x : b0.x0;
    const setback = layout.setback ?? defaultSetback(machine);
    const x0 = machine.travel.x[0];
    const carriage = x0 - minX;
    let ox = x0 + setback - front;
    if (carriage > ox + 1e-9) {
      // a carriage needs the part further back than the setback: put the front on the next whole
      // inch (25 mm) out from X = 0 that keeps it in travel, so the block is easy to set
      const step = machine.units === 'mm' ? 25 : 1;
      ox = x0 + Math.ceil((front + carriage - x0) / step - 1e-9) * step - front;
    }
    offset = { x: ox, y: dy };
  }

  let block = blockFor(offset);
  // The block can't sit below the floor: raise the profiles until it rests on Y = 0, so they stay
  // centred in it (or against its top face). While a profile is dragged the offset is held, so the
  // block just rests on the floor until the drag ends.
  let liftedTo: number | null = null;
  if (block.w > 0 && block.y < -1e-9) {
    if (hold) block = { ...block, y: 0 };
    else {
      offset = { x: offset.x, y: offset.y - block.y };
      block = blockFor(offset);
      liftedTo = b0.y0 + offset.y;
    }
  }
  return done({ ...base, offset, block }, raisedTo, liftedTo);
}

/** The block size that just holds the profiles, plus `margin` all round (and the profile distance along the wire). */
export function fitBlockSize(placed: JobSettings, outlines: Vec2[], margin: number): Layout['block'] {
  const b = bounds(outlines);
  return { w: b.x1 - b.x0 + 2 * margin, h: b.y1 - b.y0 + 2 * margin, len: (placed.profile.distance ?? placed.span) + 2 * margin };
}
