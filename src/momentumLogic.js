const DAY = 86400000;
const days = (a, b) => Math.round((new Date(a) - new Date(b)) / DAY);

export function derive({ runs, latestRanks, prevRanks, holdings, trades, cfg }) {
  const latest = runs[0] || null;
  const prevMap = {};
  (prevRanks || []).forEach(r => { prevMap[r.symbol] = r; });
  const havePrev = (prevRanks || []).length > 0;

  const rows = (latestRanks || []).map(r => {
    const p = prevMap[r.symbol];
    return {
      ...r,
      wk: p && p.last_price && r.last_price ? r.last_price / p.last_price - 1 : null,
      move: havePrev ? (p ? p.rank - r.rank : null) : null,
    };
  });
  const rowMap = {};
  rows.forEach(r => { rowMap[r.symbol] = r; });

  // pair BUY -> SELL per symbol, oldest first
  const sorted = [...(trades || [])].sort((a, b) =>
    a.run_date === b.run_date ? (a.action === 'SELL' ? -1 : 1) : a.run_date < b.run_date ? -1 : 1);
  const open = {};
  const closed = [];
  sorted.forEach(t => {
    if (t.action === 'BUY') {
      open[t.symbol] = { price: t.last_price, date: t.run_date, rank: t.rank };
    } else if (t.action === 'SELL' && open[t.symbol]) {
      const o = open[t.symbol];
      closed.push({
        symbol: t.symbol, name: t.name, entry: o.price, exit: t.last_price,
        entry_date: o.date, exit_date: t.run_date,
        ret: o.price && t.last_price ? t.last_price / o.price - 1 : null,
        days: days(t.run_date, o.date),
      });
      delete open[t.symbol];
    }
  });
  closed.reverse();

  const held = (holdings || []).map(sym => {
    const r = rowMap[sym];
    const o = open[sym];
    const ret = r && o && o.price && r.last_price ? r.last_price / o.price - 1 : null;
    let status = 'OK';
    if (!r) status = 'REMOVED';
    else if (r.rank > cfg.buffer) status = 'EXIT';
    else if (r.rank >= cfg.buffer - 2) status = 'NEAR EXIT';
    return {
      symbol: sym, name: r ? r.name : '', rank: r ? r.rank : null, price: r ? r.last_price : null,
      entry: o ? o.price : null, entry_date: o ? o.date : null,
      weeks: o && latest ? Math.floor(days(latest.run_date, o.date) / 7) : null,
      ret, wk: r ? r.wk : null, status,
      flag: r ? r.flag : null, traded: r ? r.traded_value_cr : null,
    };
  }).sort((a, b) => (b.ret == null ? -9 : b.ret) - (a.ret == null ? -9 : a.ret));

  const rets = held.map(h => h.ret).filter(v => v != null);
  const avgRet = rets.length ? rets.reduce((s, v) => s + v, 0) / rets.length : null;

  // benchmark: index level at the first rebalance vs latest
  const withBench = [...runs].filter(r => r.notes && r.notes.benchmark && r.notes.benchmark.price)
    .sort((a, b) => (a.run_date < b.run_date ? -1 : 1));
  const startRun = withBench.find(r => r.rebalance_applied) || withBench[0];
  const endRun = withBench[withBench.length - 1];
  const benchRet = startRun && endRun && startRun !== endRun
    ? endRun.notes.benchmark.price / startRun.notes.benchmark.price - 1 : null;

  const wins = closed.filter(c => c.ret != null && c.ret > 0).length;
  const valid = closed.filter(c => c.ret != null);
  const closedSummary = {
    n: valid.length, wins,
    avg: valid.length ? valid.reduce((s, c) => s + c.ret, 0) / valid.length : null,
  };

  // history grouped by run
  const byRun = {};
  (trades || []).forEach(t => {
    (byRun[t.run_date] = byRun[t.run_date] || { BUY: [], SELL: [] })[t.action].push(t);
  });
  const history = runs.map(r => {
    const ev = byRun[r.run_date] || { BUY: [], SELL: [] };
    const extra = ((r.notes && r.notes.sells) || []).filter(x => !ev.SELL.some(a => a.symbol === x));
    return { run: r, buys: [...ev.BUY].sort((a, b) => a.rank - b.rank), sells: ev.SELL, extraSells: extra };
  });

  return { latest, rows, held, avgRet, benchRet, closed, closedSummary, history,
    benchStart: startRun ? startRun.run_date : null };
}


// ---- notes only: these never change a rank ----
const FLAG_TEXT = {
  VLOW_LIQ: 'Very low liquidity',
  LOW_LIQ: 'Low liquidity',
  CIRCUIT: 'Circuit-prone',
  BIG_MOVE: 'Big 1-day move',
};
export function flagInfo(flag, traded) {
  if (!flag) return [];
  return String(flag).split(',').filter(Boolean).map(f => ({
    key: f,
    label: FLAG_TEXT[f] || f,
    hint: f === 'VLOW_LIQ' || f === 'LOW_LIQ'
      ? `Median daily traded value is about Rs ${traded == null ? '?' : Number(traded).toFixed(2)} crore. Check you can enter and exit your size.`
      : f === 'CIRCUIT'
        ? 'Several recent days moved almost exactly 5%, which is a sign of a 5% circuit band. Check NSE ASM/GSM lists.'
        : 'A single-day move over 35% in the last year. Check the chart for a split, bonus or data error.',
  }));
}

const STOP = ['limited', 'ltd', 'the', 'pvt', 'private', 'and', 'company', 'co', 'corporation', 'corp'];
export function normName(n) {
  return String(n || '').toLowerCase().replace(/&/g, ' ').replace(/[^a-z0-9 ]/g, ' ')
    .split(/\s+/).filter(w => w && !STOP.includes(w)).join('');
}
// find a journal entry for an index stock by company name
export function matchJournal(entries, name) {
  const n = normName(name);
  if (n.length < 4) return null;
  for (const e of entries || []) {
    const en = normName(e.name);
    if (en.length >= 4 && (en === n || en.includes(n) || n.includes(en))) return e;
  }
  return null;
}
