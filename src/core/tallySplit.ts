// A big Tally export, cut into parts the server can take one at a time (Stockwell Cloud limits each request's
// size and time). Each part is a whole Tally file: the same envelope around a run of its TALLYMESSAGE blocks, in
// the original order, so vouchers still come after the vouchers they refer to.

const MESSAGE = /<TALLYMESSAGE\b[\s\S]*?<\/TALLYMESSAGE\s*>/gi;

export function splitTallyXml(xml: string, perPart: number): string[] {
  if (perPart < 1) throw new Error('perPart must be at least 1');
  const spans: [number, number][] = [];
  for (const m of xml.matchAll(MESSAGE)) spans.push([m.index!, m.index! + m[0].length]);
  if (spans.length <= perPart) return [xml];
  const head = xml.slice(0, spans[0][0]);
  const tail = xml.slice(spans[spans.length - 1][1]);
  const parts: string[] = [];
  for (let i = 0; i < spans.length; i += perPart) {
    const group = spans.slice(i, i + perPart);
    parts.push(head + xml.slice(group[0][0], group[group.length - 1][1]) + tail);
  }
  return parts;
}

/** Adds up what each part of an import brought in. */
export function mergeVoucherResults(a: any, b: any): any {
  if (!a) return b;
  if (!b) return a;
  const byType: Record<string, number> = { ...(a.byType ?? {}) };
  for (const [k, n] of Object.entries(b.byType ?? {})) byType[k] = (byType[k] ?? 0) + Number(n);
  const min = (x?: string | null, y?: string | null) => (!x ? y : !y ? x : x < y ? x : y);
  const max = (x?: string | null, y?: string | null) => (!x ? y : !y ? x : x > y ? x : y);
  return {
    ...a,
    vouchers: (a.vouchers ?? 0) + (b.vouchers ?? 0),
    already: (a.already ?? 0) + (b.already ?? 0),
    updated: (a.updated ?? 0) + (b.updated ?? 0),
    removed: (a.removed ?? 0) + (b.removed ?? 0),
    byType,
    from: min(a.from, b.from) ?? null,
    to: max(a.to, b.to) ?? null,
    skipped: [...(a.skipped ?? []), ...(b.skipped ?? [])],
  };
}
