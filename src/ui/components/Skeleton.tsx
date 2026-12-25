// What shows while a screen's data loads: grey bars in the screen's shape, so nothing jumps when it arrives.
export function Skeleton({ kind = 'form' }: { kind?: 'form' | 'cards' }) {
  return (
    <div className="skeleton" role="status" aria-live="polite">
      <span className="sr-only">Loading…</span>
      <i className="w40" aria-hidden="true" />
      {kind === 'cards'
        ? <div className="row4" aria-hidden="true"><i className="tall" /><i className="tall" /><i className="tall" /><i className="tall" /></div>
        : <><i className="w80" aria-hidden="true" /><i className="w60" aria-hidden="true" /></>}
      <i aria-hidden="true" />
      <i className="w60" aria-hidden="true" />
    </div>
  );
}
