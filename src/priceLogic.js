// Price-at-analysis and price-at-each-update logic for the journal. Pure functions.
export const num = (v) => (v === '' || v == null || Number.isNaN(Number(v)) ? null : Number(v));
export const pctChange = (from, to) => (from == null || to == null || !from ? null : to / from - 1);

// chronological points: analysis price, then each update that has a price
export function buildTrack(entry) {
  const tl = entry.timeline || [];
  const pts = [];
  if (num(entry.price) != null) pts.push({ kind: 'analysis', date: entry.date, price: num(entry.price) });
  [...tl].reverse().forEach(n => {
    if (num(n.price) != null) pts.push({ kind: 'note', date: n.date, type: n.type, price: num(n.price) });
  });
  const first = pts.length ? pts[0].price : null;
  return pts.map((p, i) => ({
    ...p,
    vsPrev: i ? pctChange(pts[i - 1].price, p.price) : null,
    vsStart: i ? pctChange(first, p.price) : null,
  }));
}

// timeline is stored newest first. Change of note[index] against the next older priced point.
export function noteDelta(entry, index) {
  const tl = entry.timeline || [];
  const n = tl[index];
  if (!n || num(n.price) == null) return null;
  let prev = null;
  for (let j = index + 1; j < tl.length; j++) {
    if (num(tl[j].price) != null) { prev = num(tl[j].price); break; }
  }
  if (prev == null) prev = num(entry.price);
  return pctChange(prev, num(n.price));
}

export function headline(entry) {
  const tl = entry.timeline || [];
  const latestNote = tl.find(n => num(n.price) != null);
  const a = num(entry.price);
  const latest = latestNote ? num(latestNote.price) : null;
  return { analysis: a, latest, change: a != null && latest != null ? pctChange(a, latest) : null };
}
