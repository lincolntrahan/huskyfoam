import type { CutResult } from '../core/cut/pipeline';
import type { LoadedProfile } from '../core/io/loadProfile';
import type { SourceFile } from '../core/io/project';
import type { CutPlan } from '../core/plan/model';
import type { Rect } from '../core/plan/templates';
import type { JobSettings, MachinePreset, MaterialPreset, SegmentOverride } from '../core/types';
import type { KerfSide } from '../core/cut/contours';
import { defaultFaceMargin, defaultLayout, defaultSetback, fitBlockSize, type AlignH, type AlignV, type Layout } from '../core/cut/placement';
import { pairColor } from './DxfPicker';
import { NumberField, SelectField } from './Fields';
import { PlanPanel, type Pick } from './PlanPanel';
import type { PairTemplate } from '../core/plan/tree';
import { emptyPlan } from '../core/plan/model';
import { download, WirePowerNote } from './PresetEditor';
import { TransformPanel } from './TransformPanel';
import type { PresetOrigin } from './usePresets';

/** Everything the pages read and change; owned by App. */
export interface PageCtx {
  job: JobSettings;
  /** The job with its layout resolved (profile planes, part offset, block). */
  placed: JobSettings;
  /** Set when the profiles had to sit higher than the floor offset to keep the carriages in travel. */
  raisedTo: number | null;
  /** Set when the profiles were raised so the block could sit on the floor around them: their height then. */
  liftedTo: number | null;
  patch: (p: Partial<JobSettings>) => void;
  result: CutResult | null;
  plan: CutPlan | null;
  machine: MachinePreset;
  material: MaterialPreset;
  machines: MachinePreset[];
  materials: MaterialPreset[];
  origin: (kind: 'machine' | 'material', id: string) => PresetOrigin;
  setMachineId: (id: string) => void;
  applyMaterial: (m: MaterialPreset) => void;
  openEditor: (kind: 'machine' | 'material') => void;
  rootFile: SourceFile | null;
  tipFile: SourceFile | null;
  root: LoadedProfile | null;
  tip: LoadedProfile | null;
  loadRoot: (f: SourceFile) => void;
  loadTip: (f: SourceFile) => void;
  loadExample: () => void;
  fitBlock: () => Rect;
  clearance: number;
  setClearance: (v: number) => void;
  outBack: number;
  setOutBack: (v: number) => void;
  selectedStep: number | null;
  setSelectedStep: (i: number | null) => void;
  selectedPair: number | null;
  setSelectedPair: (p: number | null) => void;
  applyTemplate: (t: PairTemplate) => void;
  clearSequence: () => void;
  /** Rollback bar: steps from this index on are hidden; new steps go here. */
  bar: number;
  setBar: (i: number) => void;
  pick: Pick;
  setPick: (p: Pick) => void;
  jogHome: () => void;
  baseName: string;
  setNotice: (s: string | null) => void;
  /** Clear profiles and all job settings (asks first). */
  resetProject: () => void;
  /** Review: the warning picked out on the canvas (index into result.warnings), and picking one (switches to 2D). */
  selectedIssue: number | null;
  selectIssue: (i: number | null) => void;
  view3d: boolean;
}

function FileRow(props: { label: string; color: string; file: SourceFile | null; loaded: LoadedProfile | null; onLoad: (f: SourceFile) => void }) {
  const p = props.loaded;
  return (
    <div className="file-card">
      <div className="file-row">
        <span>
          <span className="swatch" style={{ background: props.color }} />
          {props.label}
        </span>
        <label style={{ display: 'flex', gap: 6, alignItems: 'center', minWidth: 0 }}>
          <input
            type="file"
            accept=".dxf,.DXF"
            style={{ display: 'none' }}
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (f) props.onLoad({ name: f.name, text: await f.text() });
              e.target.value = '';
            }}
          />
          <span className="name" style={{ flex: 1 }}>{props.file?.name ?? 'No file'}</span>
          <span role="button" tabIndex={0} className="file-btn">
            Open…
          </span>
        </label>
      </div>
      {p && (
        <small className="hint">
          {p.profile ? contourSummary(p) : 'No closed outline found'}
          {p.fileUnits ? ` · file units: ${p.fileUnits}` : ' · file units not stated'}
        </small>
      )}
    </div>
  );
}

/** "Closed outline, 7 entities" or "3 contours: outline + 2 holes, 1 open". */
export function contourSummary(p: LoadedProfile): string {
  const n = p.contours.length;
  if (n <= 1) return p.profile && p.profile.closed !== false ? `Closed outline, ${p.profile.breaks.length} entities` : 'One open contour';
  const holes = p.contours.slice(1).filter((c) => c.closed !== false).length;
  const open = n - 1 - holes;
  const parts = [holes ? `${holes} hole${holes === 1 ? '' : 's'}` : '', open ? `${open} open` : ''].filter(Boolean);
  return `${n} contours: outline + ${parts.join(', ')}`;
}

function presetOptions(list: { id: string; name: string }[], origin: (id: string) => string) {
  const groups: [string, string][] = [
    ['repo', 'Team (repo)'],
    ['local', 'This browser'],
    ['project', 'From a project'],
  ];
  return groups.map(([key, label]) => {
    const items = list.filter((p) => origin(p.id) === key);
    return items.length ? (
      <optgroup key={key} label={label}>
        {items.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </optgroup>
    ) : null;
  });
}

const round6 = (v: number) => Math.round(v * 1e6) / 1e6;

/** One line describing what the selected material sets (cut speed, kerf, power). */
function materialSummary(job: JobSettings, u: string): string {
  const kerf =
    job.kerf.mode === 'auto' && job.kerfTable.length
      ? `kerf from a ${job.kerfTable.length}-row speed table`
      : `kerf ${job.kerf.root} root / ${job.kerf.tip} tip`;
  const power = job.wireWatts != null ? `${job.wireWatts} W` : 'no wire power set';
  const wire = job.wireDiameter != null ? `${job.wireDiameter} ${u} wire` : 'no wire diameter set';
  return `Cuts at ${job.cutSpeed} ${u}/min · ${kerf} ${u} · ${power} · ${wire}. Change these in the material (Edit…).`;
}

// ---------------------------------------------------------------- 1. Import
export function ImportPage(c: PageCtx) {
  return (
    <>
      <section>
        <h2>Profiles</h2>
        <small className="hint">
          Load the root and tip outlines as DXF (e.g. exported from SolidWorks). Each needs a closed outer outline; holes inside it (spar channels) and
          open lines are cut too.
        </small>
        <small className="hint">
          On the right, choose which geometry to cut: click an entity to include or exclude it, drag a box to include everything inside (Shift-drag
          excludes). Text is shown but never cut. <i>Auto pick</i> uses the largest closed outline and everything inside it.
        </small>
        <FileRow label="Root" color="var(--root)" file={c.rootFile} loaded={c.root} onLoad={c.loadRoot} />
        <FileRow label="Tip" color="var(--tip)" file={c.tipFile} loaded={c.tip} onLoad={c.loadTip} />
        <small className="hint">If a profile comes in on its side (CAD and cutter axes differ), turn it with the ⟲ / ⟳ 90° buttons above its picker. ⇆ and ⇅ mirror it as shown, left-right or top-bottom.</small>
        <div className="row-buttons">
          <button onClick={c.loadExample}>Load V-tail example</button>
          <button className="danger" disabled={!c.rootFile && !c.tipFile} onClick={c.resetProject} title="Clear both profiles and every job setting (presets are kept)">
            Reset project
          </button>
        </div>
      </section>
      <PairingSection {...c} />
    </>
  );
}

// ---------------------------------------------------------------- 2. Arrange profiles
export function TransformPage(c: PageCtx) {
  const { job, patch } = c;
  const u = c.machine.units;
  const distance = job.profile.distance ?? job.span;
  return (
    <>
      <section>
        <h2>Profile spacing ({u})</h2>
        <small className="hint">
          Arrange the root and tip relative to each other here. Where the part ends up on the machine follows from <i>Place in Machine</i>: it sits the
          floor offset above Y = 0 and as close to X = 0 as the carriages allow.
        </small>
        <NumberField
          label="Distance between profiles"
          value={distance}
          min={0}
          onChange={(v) => v > 0 && patch({ profile: { distance: v, inset: null } })}
          hint="Along the wire, root plane to tip plane (the panel span)"
        />
        <small className="hint">Drag a profile on the canvas to move it relative to the other one (it updates Move X / Y below).</small>
      </section>
      <TransformPanel value={job.transforms} units={u} onChange={(t, opts) => patch({ transforms: t, ...(opts?.resetPlan ? { plan: emptyPlan() } : {}) })} />
    </>
  );
}

/**
 * How high the block's bottom face sits above the floor (Y = 0): the shims to put under it.
 * Nothing when no block size is set.
 */
function ShimCallout({ placed, units }: { placed: JobSettings; units: string }) {
  const b = placed.block;
  if (!(b.w > 0 && b.h > 0)) return null;
  const y = Math.round(b.y * 1000) / 1000;
  // placement never puts the block below the floor (it rests on Y = 0 instead)
  if (y === 0) return <div className="callout">The block sits straight on the floor: no shims needed.</div>;
  return (
    <div className="callout warn">
      Shim the block up <strong>{y} {units}</strong>
      <small>Its bottom face has to sit {y} {units} above the floor (Y = 0) for the cut to land where the preview shows.</small>
    </div>
  );
}

// ---------------------------------------------------------------- 3. Place in machine
const ALONG_WIRE = [
  { value: 'center', label: 'Profiles centred' },
  { value: 'left', label: 'Left profile on the left face' },
  { value: 'right', label: 'Right profile on the right face' },
] as const;
const ALONG_CHORD = [
  { value: 'center', label: 'Profiles centred' },
  { value: 'left', label: 'Profiles near the −X side (margin)' },
  { value: 'right', label: 'Profiles near the +X side (margin)' },
] as const;
const VERTICAL = [
  { value: 'middle', label: 'Profiles in the middle' },
  { value: 'bottom', label: 'Profiles near the bottom face (margin)' },
  { value: 'top', label: 'Profiles near the top face (margin)' },
] as const;

export function SetupPage(c: PageCtx) {
  const { job, patch, machine, placed } = c;
  const u = machine.units;
  const L = job.layout ?? defaultLayout(machine, job.profile.distance ?? job.span);
  const setL = (p: Partial<Layout>) => patch({ layout: { ...L, ...p } });
  const distance = job.profile.distance ?? job.span;
  const outlines = c.result?.pairs.flatMap((p) => [...p.pts.root, ...p.pts.tip]) ?? [];
  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  const blockSet = placed.block.w > 0 && placed.block.h > 0;
  return (
    <>
      <section>
        <h2>Machine &amp; material</h2>
        <label className="field">
          <span>Machine</span>
          <span className="pick">
            <select value={machine.id} onChange={(e) => c.setMachineId(e.target.value)}>
              {presetOptions(c.machines, (id) => c.origin('machine', id))}
            </select>
            <button onClick={() => c.openEditor('machine')} title="Edit or copy this machine">
              Edit…
            </button>
          </span>
        </label>
        <label className="field">
          <span>Material</span>
          <span className="pick">
            <select value={c.material.id} onChange={(e) => c.applyMaterial(c.materials.find((m) => m.id === e.target.value)!)}>
              {presetOptions(c.materials, (id) => c.origin('material', id))}
            </select>
            <button onClick={() => c.openEditor('material')} title="Edit or copy this material (kerf table, kerf test, dwell, wire power)">
              Edit…
            </button>
          </span>
        </label>
        <small className="hint">{materialSummary(job, u)}</small>
      </section>

      <section>
        <h2>Profiles on the machine ({u})</h2>
        <small className="hint">
          Carriages are {machine.carriageSpacing} {u} apart and the profiles {r3(distance)} {u} apart. Measure from either carriage; the other side
          follows.
        </small>
        <div className="dual">
          <NumberField label="Left carriage to left profile" value={round6(L.profileFromLeft)} onChange={(v) => setL({ profileFromLeft: v })} />
          <NumberField
            label="Right carriage to right profile"
            value={round6(machine.carriageSpacing - distance - L.profileFromLeft)}
            onChange={(v) => setL({ profileFromLeft: machine.carriageSpacing - distance - v })}
          />
        </div>
        <SelectField
          label="Root profile on"
          value={job.rootSide}
          options={[
            { value: 'left', label: 'Left (tip on right)' },
            { value: 'right', label: 'Right (tip on left)' },
          ]}
          onChange={(v) => patch({ rootSide: v })}
        />
        <div className="row-buttons">
          <button title="Cut the opposite-hand panel from the same files: swaps which carriage gets the root" onClick={() => patch({ rootSide: job.rootSide === 'left' ? 'right' : 'left' })}>
            Mirror L/R
          </button>
          <button onClick={() => setL({ profileFromLeft: (machine.carriageSpacing - distance) / 2 })}>Center between carriages</button>
        </div>
        <NumberField label="Height above floor" value={L.floor} onChange={(v) => setL({ floor: v })} hint="Lowest profile point above Y = 0" />
        {c.raisedTo !== null && (
          <div className="callout warn">
            The slope between the profiles takes the lower carriage further down than the profiles. At {L.floor} {u} it would go below the machine's
            Y travel ({machine.travel.y[0]} {u}), so the profiles are raised to the lowest height that keeps it in travel:{' '}
            <b>
              {r3(c.raisedTo)} {u}
            </b>{' '}
            above the floor.
          </div>
        )}
        <small className="hint">
          The block's front sits the setback from X = {machine.travel.x[0]} (further back if a carriage would pass X = {machine.travel.x[0]}, then on the next whole {u === 'mm' ? '25 mm' : 'inch'}): part offset (
          {r3(placed.offset.x)}, {r3(placed.offset.y)}).
        </small>
      </section>

      <section>
        <h2>Foam block ({u})</h2>
        <NumberField label="Width (X, along the chord)" value={L.block.w} min={0} onChange={(v) => setL({ block: { ...L.block, w: v } })} />
        <NumberField label="Height (Y)" value={L.block.h} min={0} onChange={(v) => setL({ block: { ...L.block, h: v } })} />
        <NumberField
          label="Length (along the wire)"
          value={L.block.len}
          min={0}
          onChange={(v) => setL({ block: { ...L.block, len: v } })}
          hint="0 = the profile distance"
        />
        <SelectField label="Along the wire" value={L.alongWire} options={[...ALONG_WIRE]} onChange={(v) => setL({ alongWire: v as AlignH })} />
        <SelectField label="Along the chord" value={L.alongChord} options={[...ALONG_CHORD]} onChange={(v) => setL({ alongChord: v as AlignH })} />
        <SelectField label="Vertical" value={L.vertical} options={[...VERTICAL]} onChange={(v) => setL({ vertical: v as AlignV })} />
        <NumberField
          label="Setback from X = 0"
          value={L.setback ?? defaultSetback(machine)}
          min={0}
          onChange={(v) => setL({ setback: v })}
          hint="Gap between X = 0 and the block's front face (the profiles' front with no block), so the jogs up from home clear the foam"
        />
        <NumberField
          label="Margin to block face"
          value={L.faceMargin ?? defaultFaceMargin(machine)}
          min={0}
          onChange={(v) => setL({ faceMargin: v })}
          hint="Foam left between the profiles and the top or bottom face, or the −X / +X side, when they're set near it (not along the wire)"
        />
        <button disabled={!outlines.length} onClick={() => setL({ block: fitBlockSize(placed, outlines, u === 'mm' ? 5 : 0.2) })}>
          Fit block to profiles
        </button>
        <small className="hint">
          {blockSet
            ? `Block X ${r3(placed.block.x)} to ${r3(placed.block.x + placed.block.w)}, Y ${r3(placed.block.y)} to ${r3(placed.block.y + placed.block.h)}; faces ${r3(placed.rootFaceFromLeft)} and ${r3(placed.rootFaceFromLeft + placed.span)} from the left carriage.`
            : 'Width or height 0 = no block: jog-through-foam checks are off.'}
        </small>
        {c.liftedTo !== null && (
          <div className="callout warn">
            At {L.floor} {u} the block would sit below the floor, so the profiles are raised to <b>{r3(c.liftedTo)} {u}</b> above it. The block rests on the
            floor with the profiles still {L.vertical === 'top' ? 'against its top face' : 'centred in it'}.
          </div>
        )}
        <ShimCallout placed={placed} units={u} />
      </section>
    </>
  );
}

// ---------------------------------------------------------------- 4. Segment
const kind = (closed: boolean) => (closed ? 'closed' : 'open');
const SIDE_LABEL: Record<KerfSide, string> = { auto: 'Auto', outside: 'Outside', inside: 'Inside', left: 'Left of path', right: 'Right of path', none: 'None (on the line)' };

/** Which tip contour each root contour is cut with, as shown and set on Import. */
function currentPairs(c: PageCtx): number[] {
  const roots = c.root?.contours ?? [];
  return roots.map((_, r) => c.result?.pairs.find((p) => p.root === r)?.tip ?? c.job.contours.pairs?.[r] ?? (r === 0 ? 0 : -1));
}

/** Pair root contours with tip contours. Shown on Import when a profile has several contours. */
function PairingSection(c: PageCtx) {
  const { job, patch } = c;
  const roots = c.root?.contours ?? [];
  const tips = c.tip?.contours ?? [];
  if (roots.length < 2 && tips.length < 2) return null;
  const current = currentPairs(c);
  const pairNo = (r: number) => c.result?.pairs.findIndex((p) => p.root === r) ?? -1;
  const setPair = (r: number, t: number) => {
    const pairs = current.slice();
    // a tip contour pairs with one root contour at a time
    pairs.forEach((x, i) => {
      if (i !== r && x === t) pairs[i] = -1;
    });
    pairs[r] = t;
    const sync = { ...job.contours.sync };
    delete sync[r];
    patch({ contours: { ...job.contours, pairs, sync }, plan: emptyPlan() });
  };
  return (
    <section>
      <h2>Contour pairs</h2>
      <small className="hint">
        Contours with the same number (and colour) on the two pickers are cut together. Holes are paired in order along the outline when both
        profiles have the same number; otherwise by where they sit. Change a pairing here if it guessed wrong.
      </small>
      <table className="contours">
        <thead>
          <tr>
            <th>Pair</th>
            <th>Root contour</th>
            <th>Tip contour</th>
          </tr>
        </thead>
        <tbody>
          {roots.map((p, r) => {
            const n = pairNo(r);
            return (
              <tr key={r}>
                <td>
                  <span className="swatch" style={{ background: n < 0 ? 'var(--muted)' : pairColor(n, 'var(--text)') }} /> {n < 0 ? '–' : n + 1}
                </td>
                <td>
                  {r + 1} <small className="hint">{r === 0 ? 'outline' : kind(p.closed !== false)}</small>
                </td>
                <td>
                  {r === 0 ? (
                    <span>1 (outline)</span>
                  ) : (
                    <select value={current[r]} onChange={(e) => setPair(r, Number(e.target.value))}>
                      <option value={-1}>not cut</option>
                      {tips.map((q, t) =>
                        t === 0 ? null : (
                          <option key={t} value={t}>
                            {t + 1} ({kind(q.closed !== false)})
                          </option>
                        ),
                      )}
                    </select>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <button disabled={!job.contours.pairs} onClick={() => patch({ contours: { ...job.contours, pairs: null, sync: {} }, plan: emptyPlan() })}>
        Pair automatically
      </button>
    </section>
  );
}

/** Kerf side per contour pair. Shown on Segment when there are several contours. */
function KerfSideSection(c: PageCtx) {
  const { job, patch, result } = c;
  if (!result || result.pairs.length < 2) return null;
  const setSide = (r: number, side: KerfSide) => patch({ contours: { ...job.contours, kerfSide: { ...job.contours.kerfSide, [r]: side } } });
  return (
    <section>
      <h2>Kerf side</h2>
      <small className="hint">
        Which side of each contour the wire's kerf goes. Open contours are left or right of the direction they were drawn in; turn on the kerf layer to
        check.
      </small>
      <table className="contours">
        <tbody>
          {result.pairs.map((pr, i) => {
            const sides: KerfSide[] = pr.closed ? ['auto', 'outside', 'inside', 'none'] : ['auto', 'left', 'right', 'none'];
            return (
              <tr key={pr.root}>
                <td>
                  <span className="swatch" style={{ background: pairColor(i, 'var(--text)') }} /> Pair {i + 1}{' '}
                  <small className="hint">{i === 0 ? 'outline' : kind(pr.closed)}</small>
                </td>
                <td>
                  <select value={job.contours.kerfSide[pr.root] ?? 'auto'} onChange={(e) => setSide(pr.root, e.target.value as KerfSide)}>
                    {sides.map((s) => (
                      <option key={s} value={s}>
                        {s === 'auto' ? `Auto (${pr.autoKerfSide})` : SIDE_LABEL[s]}
                      </option>
                    ))}
                  </select>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

export function SegmentPage(c: PageCtx) {
  const { job, patch } = c;
  const u = c.machine.units;
  const hand = !!job.sync || Object.keys(job.contours.sync).length > 0;
  return (
    <>
      <KerfSideSection {...c} />
      <section>
        <h2>Sync points</h2>
        <small className="hint">
          Segment <b>N</b> on the root is cut together with segment <b>N</b> on the tip. On the canvas: click a profile outline to add a split (the
          matching one is added on the other profile), drag a marker to slide it, click a marker for more options. Splits are linked: dragging one moves
          its partner to the same relative position. Unlink one from its menu to move it on one profile only (it gets a dashed ring).
        </small>
        <small className="hint">
          If the two profiles get different numbers of splits (they're drawn from different entities), splits are added and removed one profile at a
          time until the counts match: click an extra split and choose <i>Remove split (that profile only)</i>.
        </small>
        <small className="hint">{hand ? 'Splits are edited by hand.' : 'Splits are automatic (entity boundaries + sharp corners).'}</small>
        <button
          disabled={!hand}
          onClick={() => {
            patch({ sync: null, contours: { ...job.contours, sync: {} }, plan: emptyPlan() });
            c.setNotice(null);
          }}
        >
          Reset splits to automatic
        </button>
        <NumberField
          label="Corner split angle (°)"
          value={job.cornerSplitDeg}
          min={1}
          onChange={(v) => patch({ cornerSplitDeg: v, sync: null, contours: { ...job.contours, sync: {} }, plan: emptyPlan() })}
          hint="Corners sharper than this become automatic splits. Changing it resets the splits and the plan."
        />
      </section>
      <section>
        <h2>Point spacing</h2>
        <SelectField
          label="Spacing"
          value={job.sampling.mode}
          options={[{ value: 'adaptive', label: 'Curvature-adaptive' }, { value: 'uniform', label: 'Uniform' }]}
          onChange={(v) => patch({ sampling: { ...job.sampling, mode: v } })}
        />
        {job.sampling.mode === 'uniform' ? (
          <NumberField label={`Step (${u})`} value={job.sampling.step} min={0.001} onChange={(v) => v > 0 && patch({ sampling: { ...job.sampling, step: v } })} />
        ) : (
          <>
            <NumberField label={`Tolerance (${u})`} value={job.sampling.tolerance} min={0.0001} step={0.0005} onChange={(v) => v > 0 && patch({ sampling: { ...job.sampling, tolerance: v } })} />
            <NumberField label={`Max step (${u})`} value={job.sampling.maxStep} min={0.001} onChange={(v) => v > 0 && patch({ sampling: { ...job.sampling, maxStep: v } })} />
          </>
        )}
      </section>
    </>
  );
}

// ---------------------------------------------------------------- 5. Sequence
export function SequencePage(c: PageCtx) {
  const { job, patch, plan, result } = c;
  const u = c.machine.units;
  if (!plan || !result) return null;
  return (
    <>
      <PlanPanel
        overrides={job.segmentOverrides}
        onOverride={(seg, o: SegmentOverride) => {
          const next = { ...job.segmentOverrides };
          if (o.kerf === undefined && o.speed === undefined) delete next[seg];
          else next[seg] = o;
          patch({ segmentOverrides: next });
        }}
        units={u}
        plan={plan}
        result={result}
        onChange={(p) => patch({ plan: p })}
        selected={c.selectedStep}
        onSelect={c.setSelectedStep}
        pair={c.selectedPair}
        onPair={c.setSelectedPair}
        onTemplate={c.applyTemplate}
        onClear={c.clearSequence}
        bar={c.bar}
        onBar={c.setBar}
        pick={c.pick}
        onPick={c.setPick}
        onJogHome={c.jogHome}
      />
      <section>
        <h2>Jog &amp; run-out settings</h2>
        <NumberField
          label={`Jog clearance (${u})`}
          value={job.jogClearance}
          min={0}
          onChange={(v) => patch({ jogClearance: v })}
          hint="How far above the block (or the profiles, with no block) jogs over the block travel and plunges start"
        />
        <NumberField
          label={`Minor cut-in length (${u})`}
          value={job.minorCutIn}
          min={0}
          onChange={(v) => patch({ minorCutIn: v })}
          hint="The templates cut into the part in two lines: a major cut-in that turns the wire and stops this far short of the start, then a minor cut-in that slides the wire straight onto it without turning, so both carriages move at the same speed next to the part (no slow side dwelling at the LE / TE). Leaving mirrors it. 0 = one line."
        />
        <NumberField label={`Template clearance (${u})`} value={c.clearance} min={0} onChange={c.setClearance} hint="How far outside the block the LE→TE template puts run-in/out and jog points" />
        <NumberField label={`Out-and-back distance (${u})`} value={c.outBack} min={0} onChange={c.setOutBack} hint="How far past the split an out-and-back runs out" />
        <small className="hint">
          Jogs run at {c.machine.jogSpeed} {u}/min (machine preset).
        </small>
      </section>
    </>
  );
}


// ---------------------------------------------------------------- 6. Preview
export function PreviewPage(c: PageCtx) {
  const r = c.result;
  return (
    <>
    <section>
      <h2>Preview cut path</h2>
      <small className="hint">
        The 3D view shows the machine, the foam block, both profiles, the surface the wire cuts and both carriage paths (green = root side, purple = tip
        side). Each cut move's surface is <b className="ok-text">green</b> when it is fine and <b style={{ color: 'var(--warn)' }}>yellow</b> when a
        warning below applies to it. Press ▶ to play the cut (pick a speed on the right); drag the slider to scrub. Use the checkboxes to hide parts.
      </small>
      <small className="hint">The 2D view outlines in yellow the moves and segments each warning is about; pick a warning below to frame just that one.</small>
      {r && (
        <ul className="summary">
          <li>
            Cut time <b>{r.stats.cutMinutes.toFixed(1)} min</b>
          </li>
          <li>
            Fastest carriage{' '}
            <b>
              {r.stats.maxCarriageSpeed.toFixed(2)} {c.machine.units}/min
            </b>{' '}
            (cap {c.machine.maxSpeed})
          </li>
          <li>
            Moves <b>{r.stats.moves}</b>
          </li>
        </ul>
      )}
    </section>
    {r && <ProblemList {...c} />}
    </>
  );
}

/** Errors and warnings of the whole job, each one a button that shows where it is in 2D. */
function ProblemList(c: PageCtx) {
  const r = c.result!;
  const located = (i: number) => !!(r.warnings[i].path?.length || r.warnings[i].segs?.length);
  return (
    <section>
      <h2>Problems</h2>
      {!r.errors.length && !r.warnings.length && <small className="hint ok-text">No errors or warnings: every cut is green.</small>}
      {r.errors.map((e, i) => (
        <div key={`e${i}`} className="msg err">
          {e}
        </div>
      ))}
      <div className="issue-list">
        {r.warnings.map((w, i) => {
          const sel = c.selectedIssue === i;
          return (
            <button
              key={`w${i}`}
              className={`msg warn issue ${sel ? 'active' : ''}`}
              aria-pressed={sel}
              disabled={!located(i)}
              title={located(i) ? (sel ? 'Show every warning again' : 'Show only this one, framed in the 2D view') : 'Not tied to a place on the cut'}
              onClick={() => c.selectIssue(sel ? null : i)}
            >
              <span>{w.message}</span>
              {located(i) && <span className="issue-go">{sel ? 'Showing ✓' : `Show (${(w.path?.length ?? 0) + (w.segs?.length ?? 0)})`}</span>}
            </button>
          );
        })}
      </div>
      {c.selectedIssue !== null && (
        <button onClick={() => c.selectIssue(null)}>Show all warnings</button>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- 7. Export
export function ExportPage(c: PageCtx & { fileName: string; setFileName: (s: string) => void }) {
  const { job, patch, result: r, machine } = c;
  const lines = r?.gcode ? r.gcode.split('\n') : [];
  const SHOW = 300;
  return (
    <>
      {job.wireWatts != null ? (
        <div className="callout">
          Before cutting, set the hot-wire power to <strong>{job.wireWatts} W</strong>
          {job.wireDiameter != null && (
            <>
              {' '}
              with <strong>{job.wireDiameter} {machine.units}</strong> wire
            </>
          )}
          <small>from material “{c.material.name}”</small>
          <WirePowerNote />
        </div>
      ) : (
        <div className="callout warn">
          No wire power is set for “{c.material.name}”. Add it in Place in Machine → Material → Edit…, or set the power by hand before cutting.
        </div>
      )}
      <ShimCallout placed={c.placed} units={machine.units} />
      <section>
        <h2>Corner dwell</h2>
        <label className="check">
          <input type="checkbox" checked={job.dwell.enabled} onChange={(e) => patch({ dwell: { ...job.dwell, enabled: e.target.checked } })} />
          Pause at sharp corners
        </label>
        {job.dwell.enabled && (
          <>
            <NumberField label="Corners sharper than (°)" value={job.dwell.angleDeg} min={1} onChange={(v) => patch({ dwell: { ...job.dwell, angleDeg: v } })} />
            <NumberField label="Pause (s)" value={job.dwell.seconds} min={0} onChange={(v) => patch({ dwell: { ...job.dwell, seconds: v } })} />
            <small className="hint">
              Sent as G4 P{machine.dwellUnits === 'ms' ? ' in milliseconds' : ' in seconds'} (machine setting). {r ? `${r.stats.dwells} pause${r.stats.dwells === 1 ? '' : 's'} in this cut.` : ''}
            </small>
          </>
        )}
      </section>

      <section>
        <h2>Summary</h2>
        {r && (
          <ul className="summary">
            <li>
              Machine <b>{machine.name}</b>, material <b>{c.material.name}</b>
            </li>
            <li>
              {r.stats.segments} segments, {c.plan?.steps.length ?? 0} plan steps, {r.stats.moves} moves
            </li>
            <li>
              Cut time <b>{r.stats.cutMinutes.toFixed(1)} min</b>
              {r.stats.dwells ? ` (incl. ${r.stats.dwells} dwells)` : ''}
            </li>
            <li>
              {machine.feedMode} feed, axes {machine.axisOrder.map((k) => machine.axes[k]).join(' ')}, {machine.units === 'in' ? 'inches' : 'mm'}
            </li>
            <li className="hint">
              Mach3's feed readout shows the combined speed of all four axes, not the wire speed: about 1.41× when root and tip move together, and a
              varying amount on a tapered part. Time a move with a stopwatch to check the real speed.
            </li>
          </ul>
        )}
      </section>

      <section>
        <h2>Export</h2>
        <label className="field">
          <span>File name</span>
          <input value={c.fileName} onChange={(e) => c.setFileName(e.target.value)} />
        </label>
        <button className="primary wide" disabled={!r?.ok} onClick={() => r && download(c.fileName.endsWith('.nc') ? c.fileName : `${c.fileName}.nc`, r.gcode)}>
          Export G-code
        </button>
        {!r?.ok && <small className="hint">Fix the problems listed below to export.</small>}
      </section>

      {lines.length > 0 && (
        <section>
          <h2>G-code ({lines.length - 1} lines)</h2>
          <pre className="gcode">
            {lines.slice(0, SHOW).join('\n')}
            {lines.length > SHOW ? `\n… ${lines.length - SHOW} more lines` : ''}
          </pre>
        </section>
      )}
    </>
  );
}

