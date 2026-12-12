const DAY = 86400000;
const days = (a, b) => Math.round((new Date(a) - new Date(b)) / DAY);

export function derive({ runs, latestRanks, prevRanks, holdings, trades, cfg, fallback }) {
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
    // no recorded model entry (portfolio started before entries were tracked): use the user's own buy
    const fb = fallback && fallback[sym];
    const o = open[sym] || (fb && fb.price ? { price: fb.price, date: fb.date, rank: null } : null);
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


// ---- your own buys (actual fills) versus the Nifty 50 on the same dates ----
export function niftyAt(series, date) {
  if (!date || !series || !series.length) return null;
  let best = null;
  for (const p of series) {
    if (p.price_date <= date) best = p; else break;
  }
  return best;
}

export function myPortfolio(held, buys, nifty) {
  const last = nifty && nifty.length ? nifty[nifty.length - 1] : null;
  const map = {};
  (buys || []).forEach(b => { map[b.symbol] = b; });
  const rows = {};
  const list = [];
  (held || []).forEach(h => {
    const b = map[h.symbol];
    if (!b) return;
    const bp = Number(b.buy_price);
    const qty = b.qty == null || b.qty === '' ? null : Number(b.qty);
    const myRet = h.price && bp ? h.price / bp - 1 : null;
    let niftyRet = null;
    if (b.lots && b.lots.length && last) {
      // several buys: what the same money would have made in the Nifty, weighted by amount bought
      let w = 0;
      let acc = 0;
      let ok = true;
      b.lots.forEach(l => {
        const n = niftyAt(nifty, l.date);
        if (!n || !n.close) { ok = false; return; }
        const c = l.qty * l.price;
        w += c;
        acc += c * (last.close / n.close);
      });
      niftyRet = ok && w ? acc / w - 1 : null;
    } else {
      const nb = niftyAt(nifty, b.buy_date);
      niftyRet = nb && last && nb.close ? last.close / nb.close - 1 : null;
    }
    const row = {
      buy: bp, qty, date: b.buy_date, myRet, niftyRet,
      excess: myRet != null && niftyRet != null ? myRet - niftyRet : null,
      invested: qty && bp ? qty * bp : null,
      value: qty && h.price ? qty * h.price : null,
    };
    rows[h.symbol] = row;
    list.push(row);
  });
  const moneyWeighted = list.length > 0 && list.every(r => r.invested != null);
  const w = r => (moneyWeighted ? r.invested : 1);
  const comparable = list.filter(r => r.myRet != null && r.niftyRet != null);
  const wsum = comparable.reduce((s, r) => s + w(r), 0);
  const mine = wsum ? comparable.reduce((s, r) => s + w(r) * (1 + r.myRet), 0) / wsum - 1 : null;
  const nif = wsum ? comparable.reduce((s, r) => s + w(r) * (1 + r.niftyRet), 0) / wsum - 1 : null;
  const all = list.filter(r => r.myRet != null);
  const asum = all.reduce((s, r) => s + w(r), 0);
  const myAll = asum ? all.reduce((s, r) => s + w(r) * (1 + r.myRet), 0) / asum - 1 : null;
  return {
    rows, n: list.length, nCompared: comparable.length, moneyWeighted,
    myRet: myAll, myRetCompared: mine, niftyRet: nif,
    excess: mine != null && nif != null ? mine - nif : null,
    invested: moneyWeighted ? list.reduce((s, r) => s + r.invested, 0) : null,
    value: moneyWeighted ? list.reduce((s, r) => s + (r.value || 0), 0) : null,
    niftyDate: last ? last.price_date : null,
  };
}


// ---- your trades: average-cost positions and realised profit/loss ----
export function ledger(txns) {
  const bySym = {};
  const order = (a, b) => {
    if (a.txn_date !== b.txn_date) return a.txn_date < b.txn_date ? -1 : 1;
    const sa = a.side === 'BUY' ? 0 : 1;
    const sb = b.side === 'BUY' ? 0 : 1;
    return sa !== sb ? sa - sb : (a.id || 0) - (b.id || 0);
  };
  [...(txns || [])].sort(order).forEach(t => { (bySym[t.symbol] = bySym[t.symbol] || []).push(t); });
  const pos = {};
  const realised = [];
  const hasQty = t => t.qty != null && t.qty !== '' && Number(t.qty) > 0;
  Object.keys(bySym).forEach(sym => {
    const list = bySym[sym];
    const P = {
      symbol: sym, qty: 0, cost: 0, avg: null, entryAvg: null, firstDate: null, lots: [],
      buyQty: 0, buyCost: 0, soldQty: 0, soldValue: 0, soldCost: 0, realised: 0,
      qtyKnown: !list.some(t => t.side === 'BUY' && !hasQty(t)), oversold: false, txns: list,
    };
    if (!P.qtyKnown) {
      // an older buy was saved without a quantity: show a simple average, no sells or P&L
      const buys = list.filter(t => t.side === 'BUY');
      P.qty = null;
      P.avg = buys.reduce((a, t) => a + Number(t.price), 0) / buys.length;
      P.entryAvg = P.avg;
      P.firstDate = buys[0].txn_date;
      P.lots = buys.map(t => ({ price: Number(t.price), qty: 1, date: t.txn_date }));
      pos[sym] = P;
      return;
    }
    list.forEach(t => {
      const p = Number(t.price);
      const q = Number(t.qty);
      if (t.side === 'BUY') {
        if (!P.firstDate) P.firstDate = t.txn_date;
        P.qty += q;
        P.cost += q * p;
        P.buyQty += q;
        P.buyCost += q * p;
        P.lots.push({ price: p, qty: q, date: t.txn_date });
      } else {
        const avg = P.qty > 1e-9 ? P.cost / P.qty : p;
        const s = Math.min(q, P.qty);
        if (q > P.qty + 1e-9) P.oversold = true;
        P.realised += s * (p - avg);
        P.soldQty += s;
        P.soldValue += s * p;
        P.soldCost += s * avg;
        P.cost -= s * avg;
        P.qty -= s;
        if (P.qty < 1e-9) { P.qty = 0; P.cost = 0; }
      }
    });
    P.avg = P.qty > 0 ? P.cost / P.qty : null;
    P.entryAvg = P.buyQty ? P.buyCost / P.buyQty : null;
    pos[sym] = P;
    if (P.soldQty > 0) {
      realised.push({
        symbol: sym, soldQty: P.soldQty, avgBuy: P.soldCost / P.soldQty, avgSell: P.soldValue / P.soldQty,
        pnl: P.realised, pct: P.soldCost ? P.realised / P.soldCost : null, left: P.qty, soldCost: P.soldCost,
      });
    }
  });
  realised.sort((a, b) => (a.symbol < b.symbol ? -1 : 1));
  const total = realised.reduce((a, r) => a + r.pnl, 0);
  const cost = realised.reduce((a, r) => a + r.soldCost, 0);
  return { pos, realised, realisedTotal: total, realisedPct: cost ? total / cost : null, soldCostTotal: cost };
}

// positions still open, in the shape myPortfolio expects
export function openAsBuys(led) {
  return Object.values(led.pos).filter(p => p.qty == null || p.qty > 0).map(p => ({
    symbol: p.symbol, buy_price: p.avg, qty: p.qty, buy_date: p.firstDate, lots: p.lots,
  }));
}


// ---- several demat accounts (self, family): one ledger per account, or all of them combined ----
export const DEFAULT_ACCOUNT = 'Self';

export function ledgersByAccount(txns) {
  const g = {};
  (txns || []).forEach(t => { const a = t.account || DEFAULT_ACCOUNT; (g[a] = g[a] || []).push(t); });
  const out = {};
  Object.keys(g).forEach(a => { out[a] = ledger(g[a]); });
  return out;
}

// combined view: quantities and costs add up, so the average price is the true blended one;
// realised profit/loss is the sum of each account's own, never recomputed on blended prices
export function mergeLedgers(list) {
  const pos = {};
  list.forEach(L => {
    Object.values(L.pos).forEach(p => {
      const m = pos[p.symbol] || (pos[p.symbol] = {
        symbol: p.symbol, qty: 0, cost: 0, avg: null, entryAvg: null, firstDate: null, lots: [],
        buyQty: 0, buyCost: 0, soldQty: 0, soldValue: 0, soldCost: 0, realised: 0,
        qtyKnown: true, oversold: false, txns: [],
      });
      if (p.qty == null) m.qtyKnown = false; else m.qty += p.qty;
      m.cost += p.cost; m.buyQty += p.buyQty; m.buyCost += p.buyCost;
      m.soldQty += p.soldQty; m.soldValue += p.soldValue; m.soldCost += p.soldCost; m.realised += p.realised;
      m.lots = m.lots.concat(p.lots);
      m.txns = m.txns.concat(p.txns);
      m.oversold = m.oversold || p.oversold;
      if (p.firstDate && (!m.firstDate || p.firstDate < m.firstDate)) m.firstDate = p.firstDate;
    });
  });
  const realised = [];
  Object.values(pos).forEach(m => {
    m.txns.sort((a, b) => (a.txn_date === b.txn_date ? (a.id || 0) - (b.id || 0) : a.txn_date < b.txn_date ? -1 : 1));
    if (!m.qtyKnown) {
      m.qty = null;
      const w = m.lots.reduce((a, l) => a + l.qty, 0);
      m.avg = w ? m.lots.reduce((a, l) => a + l.qty * l.price, 0) / w : null;
      m.entryAvg = m.avg;
    } else {
      m.avg = m.qty > 0 ? m.cost / m.qty : null;
      m.entryAvg = m.buyQty ? m.buyCost / m.buyQty : null;
    }
    if (m.soldQty > 0) {
      realised.push({
        symbol: m.symbol, soldQty: m.soldQty, avgBuy: m.soldCost / m.soldQty, avgSell: m.soldValue / m.soldQty,
        pnl: m.realised, pct: m.soldCost ? m.realised / m.soldCost : null, left: m.qty, soldCost: m.soldCost,
      });
    }
  });
  realised.sort((a, b) => (a.symbol < b.symbol ? -1 : 1));
  const total = realised.reduce((a, r) => a + r.pnl, 0);
  const cost = realised.reduce((a, r) => a + r.soldCost, 0);
  return { pos, realised, realisedTotal: total, realisedPct: cost ? total / cost : null, soldCostTotal: cost };
}

export function ledgerView(byAcct, account) {
  if (account === 'All') return mergeLedgers(Object.values(byAcct));
  return byAcct[account] || ledger([]);
}

// per-account summary for the combined view; prices is {symbol: last price}
export function accountSummary(byAcct, prices) {
  return Object.keys(byAcct).sort().map(a => {
    const L = byAcct[a];
    let cost = 0;
    let value = 0;
    let priced = 0;
    Object.values(L.pos).forEach(p => {
      if (p.qty > 0 && prices[p.symbol]) { cost += p.cost; value += p.qty * prices[p.symbol]; priced += 1; }
    });
    return { account: a, cost, value, priced, unrealisedPct: cost ? value / cost - 1 : null, realised: L.realisedTotal };
  });
}
