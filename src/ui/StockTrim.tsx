import { kerfAt } from '../core/cut/kerfTable';
import { defaultStockTrim, type stockTrim, type StockTrimSpec } from '../core/cut/stockTrim';
import type { JobSettings, MachinePreset } from '../core/types';
import { NumberField } from './Fields';
import { download } from './PresetEditor';

/** Kerf the job would use at this wire speed (a straight wire: both faces move at it). */
function kerfFor(job: JobSettings, speed: number) {
  return job.kerf.mode === 'auto' ? kerfAt(job.kerfTable, speed).kerf : (job.kerf.root + job.kerf.tip) / 2;
}

export type StockTrimResult = ReturnType<typeof stockTrim>;

/**
 * The stock trim as it stands: defaults that follow the job (the profile distance, block
 * height, cut speed and kerf), with whatever was typed on the Trim Stock page on top.
 */
export function stockSpecFor(job: JobSettings, machine: MachinePreset, edits: Partial<StockTrimSpec>): StockTrimSpec {
  const d = defaultStockTrim(machine.units);
  const speed = edits.speed ?? job.cutSpeed;
  return {
    length: job.profile.distance ?? job.span,
    thickness: job.layout?.block.h || job.block.h,
    setback: d.setback,
    trimFront: d.trimFront,
    backOffset: d.backOffset,
    kerf: kerfFor(job, speed),
    clearance: job.jogClearance,
    ...edits,
    speed,
  };
}

/** A new speed also moves the kerf when it comes from the kerf table. */
export function stockEdit(job: JobSettings, edits: Partial<StockTrimSpec>, p: Partial<StockTrimSpec>): Partial<StockTrimSpec> {
  const next = { ...edits, ...p };
  if (p.speed !== undefined && p.kerf === undefined && job.kerf.mode === 'auto') delete next.kerf;
  return next;
}

/**
 * Trim Stock page: trims a raw board to the distance between the profiles. The board lies
 * turned 90°, so its eventual left / right faces are cut as its front and back.
 */
export function StockTrimPanel(props: {
  spec: StockTrimSpec;
  res: StockTrimResult;
  units: 'in' | 'mm';
  edited: boolean;
  onChange: (p: Partial<StockTrimSpec>) => void;
  onReset: () => void;
}) {
  const { spec, res, units: u } = props;
  const set = props.onChange;
  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  return (
    <>
      <section>
        <small className="hint">
          Optional: trims a raw board to length with a straight wire before the part is cut. Lay it on the floor turned 90° from how it will be cut,
          so its future left and right faces are at the front and back here. The wire cuts down through the front, pulls out, jogs over the board, cuts
          down through the back, steps back and cuts up through the waste. Skip this step if the block is already to length.
        </small>
      </section>
      <section>
        <h2>Confirm the stock</h2>
        <NumberField label={`Finished length (${u})`} value={r3(spec.length)} min={0} onChange={(v) => set({ length: v })} hint="Kept face to kept face: the distance between the profiles" />
        <NumberField label={`Board thickness (${u})`} value={r3(spec.thickness)} min={0} onChange={(v) => set({ thickness: v })} hint="Its height lying on the floor" />
      </section>
      <section>
        <h2>Place it</h2>
        <NumberField label={`X = 0 to the board's front (${u})`} value={spec.setback} min={0} onChange={(v) => set({ setback: v })} hint="How far back from the wire at home the raw board's front face sits" />
        <NumberField label={`Trim off the front (${u})`} value={spec.trimFront} min={0} onChange={(v) => set({ trimFront: v })} hint="Waste cut off the front to get a clean face" />
        <NumberField
          label={`Back step before cutting up (${u})`}
          value={spec.backOffset}
          min={0}
          onChange={(v) => set({ backOffset: v })}
          hint="After the back cut, the wire steps this far back into the waste and cuts back up, so the kept face is cut only once"
        />
      </section>
      <section>
        <h2>Wire</h2>
        <NumberField label={`Cut speed (${u}/min)`} value={spec.speed} min={0} onChange={(v) => set({ speed: v })} />
        <NumberField label={`Kerf, full width (${u})`} value={r3(spec.kerf)} min={0} onChange={(v) => set({ kerf: v })} hint="Each cut runs half of it into the waste" />
        <NumberField label={`Clearance above the board (${u})`} value={spec.clearance} min={0} onChange={(v) => set({ clearance: v })} />
        {!res.errors.length && (
          <small className="hint">
            Wire centre: front cut at X = {r3(res.front)}, back cut at X = {r3(res.back)}, back up at X = {r3(res.up)}; travel at Y = {r3(res.safe)}.
          </small>
        )}
        {res.errors.map((e) => (
          <div key={e} className="msg err">
            {e}
          </div>
        ))}
      </section>
      <section>
        <h2>Export</h2>
        <button className="primary wide" disabled={!res.gcode} onClick={() => download(`stock-trim-${r3(spec.length)}${u}.nc`, res.gcode)}>
          Download trim G-code
        </button>
        <button disabled={!props.edited} onClick={props.onReset} title="Back to the values that follow the job (profile distance, block height, cut speed)">
          Reset to the job's values
        </button>
      </section>
    </>
  );
}

/** Side view: the board (kept part shaded), the wire path (cuts solid, jogs dashed) and the finished length. */
export function StockTrimView({ spec, res, units }: { spec: StockTrimSpec; res: StockTrimResult; units: string }) {
  if (!res.path.length) return <div className="empty-panel">Set a length and thickness to see the trim cuts.</div>;
  const pts = res.path.map((s) => s.p);
  const boardEnd = res.up + Math.max(spec.backOffset, spec.length * 0.08);
  const xs = [...pts.map((p) => p.x), boardEnd];
  const ys = [...pts.map((p) => p.y), spec.thickness];
  const x0 = Math.min(...xs);
  const x1 = Math.max(...xs);
  const y1 = Math.max(...ys);
  const w = x1 - x0 || 1;
  const pad = w * 0.06;
  const h = y1 || 1;
  const vb = `${x0 - pad} ${-h - pad} ${w + 2 * pad} ${h + 2 * pad + w * 0.08}`;
  const keptA = spec.setback + spec.trimFront;
  const keptB = keptA + spec.length;
  const font = w * 0.025;
  return (
    <div className="canvas-wrap stock-view">
      <svg viewBox={vb} preserveAspectRatio="xMidYMid meet" role="img" aria-label="Side view of the trim cuts">
        <rect x={spec.setback} y={-spec.thickness} width={Math.max(0, boardEnd - spec.setback)} height={spec.thickness} fill="var(--block)" stroke="var(--block-edge)" strokeDasharray="6 3" vectorEffect="non-scaling-stroke" />
        <rect x={keptA} y={-spec.thickness} width={Math.max(0, spec.length)} height={spec.thickness} fill="rgba(47,123,255,0.18)" stroke="var(--accent)" vectorEffect="non-scaling-stroke" />
        <line x1={x0 - pad} y1={0} x2={x1 + pad} y2={0} stroke="var(--border)" vectorEffect="non-scaling-stroke" />
        {res.path.slice(1).map((s, i) => (
          <line
            key={i}
            x1={res.path[i].p.x}
            y1={-res.path[i].p.y}
            x2={s.p.x}
            y2={-s.p.y}
            stroke="var(--cut)"
            strokeWidth={2}
            strokeDasharray={s.kind === 'jog' ? '5 4' : undefined}
            vectorEffect="non-scaling-stroke"
          />
        ))}
        <text x={(keptA + keptB) / 2} y={font * 1.8} fontSize={font} textAnchor="middle" fill="var(--text)">
          kept: {Math.round(spec.length * 1000) / 1000} {units}
        </text>
        <text x={spec.setback} y={font * 1.8} fontSize={font * 0.8} textAnchor="start" fill="var(--muted)">
          front
        </text>
        <text x={boardEnd} y={font * 1.8} fontSize={font * 0.8} textAnchor="end" fill="var(--muted)">
          back
        </text>
      </svg>
      <div className="layers">
        <span className="hint">Side view, looking along the wire. Solid = cut, dashed = jog.</span>
      </div>
    </div>
  );
}
