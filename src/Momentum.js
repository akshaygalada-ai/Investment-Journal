import { useState, useEffect, useMemo } from 'react';
import { supabase } from './supabase';
import { derive, flagInfo, matchJournal, myPortfolio } from './momentumLogic';

const UNIVERSES = {
  midcap150: { label: 'Midcap 150', size: 15, buffer: 22, rule: 'Top 15 · rebalance on the 1st of each month · hold until rank 22',
    origBuffer: 15, origRule: 'Original method: top 15 · rebalance on the 1st and 16th · sell when out of the top 15' },
  smallcap250: { label: 'Smallcap 250', size: 20, buffer: 30, rule: 'Top 20 · rebalance weekly · hold until rank 30',
    origBuffer: 25, origRule: 'Original method: top 20 · rebalance weekly · hold until rank 25' },
};
const GREEN = '#166534';
const RED = '#991b1b';
const ACTION_STYLE = {
  BUY: { bg: '#DCFCE7', color: GREEN },
  HOLD: { bg: '#DBEAFE', color: '#1e40af' },
  'HOLD (buffer)': { bg: '#E0E7FF', color: '#3730a3' },
  SELL: { bg: '#FEE2E2', color: RED },
  'WAIT (no vacancy)': { bg: '#FEF9C3', color: '#854d0e' },
};
const STATUS_STYLE = {
  OK: { bg: '#F1F5F9', color: '#475569', label: 'Hold' },
  'NEAR EXIT': { bg: '#FEF9C3', color: '#854d0e', label: 'Near exit' },
  EXIT: { bg: '#FEE2E2', color: RED, label: 'Exit' },
  REMOVED: { bg: '#FEE2E2', color: RED, label: 'Removed' },
};

function Chg({ v, d = 1 }) {
  if (v == null || Number.isNaN(v)) return <span className="mom-na">–</span>;
  const up = v >= 0;
  return <span style={{ color: up ? GREEN : RED, fontWeight: 600 }}>{up ? '+' : ''}{(v * 100).toFixed(d)}%</span>;
}
const Pct0 = ({ v }) => (v == null ? <span className="mom-na">–</span> : <>{(v * 100).toFixed(0)}%</>);
const price = (v) => (v == null ? '–' : v >= 1000 ? Math.round(v).toLocaleString('en-IN') : v.toFixed(1));
function Move({ v }) {
  if (v == null) return <span className="mom-na">–</span>;
  if (v === 0) return <span className="mom-na">=</span>;
  return <span style={{ color: v > 0 ? GREEN : RED }}>{v > 0 ? '▲' : '▼'}{Math.abs(v)}</span>;
}


function StandingSearch({ entries }) {
  const [q, setQ] = useState('');
  const [res, setRes] = useState(null); // null = idle, [] = none found
  const [busy, setBusy] = useState(false);
  const [dates, setDates] = useState({});

  useEffect(() => {
    (async () => {
      const out = {};
      for (const u of Object.keys(UNIVERSES)) {
        const r = await supabase.from('momentum_runs').select('run_date').eq('universe', u)
          .order('run_date', { ascending: false }).limit(1);
        if (r.data && r.data[0]) out[u] = r.data[0].run_date;
      }
      setDates(out);
    })();
  }, []);

  useEffect(() => {
    const term = q.replace(/[^a-zA-Z0-9 &.-]/g, '').trim();
    if (term.length < 2) { setRes(null); return undefined; }
    let alive = true;
    const t = setTimeout(async () => {
      setBusy(true);
      const found = [];
      for (const u of Object.keys(UNIVERSES)) {
        if (!dates[u]) continue;
        const r = await supabase.from('momentum_ranks')
          .select('universe,symbol,name,rank,z_avg,ret_1y,ret_6m,flag,traded_value_cr')
          .eq('universe', u).eq('run_date', dates[u])
          .or(`symbol.ilike.%${term}%,name.ilike.%${term}%`)
          .order('rank', { ascending: true }).limit(8);
        if (r.data) found.push(...r.data);
      }
      if (alive) { setRes(found); setBusy(false); }
    }, 250);
    return () => { alive = false; clearTimeout(t); };
  }, [q, dates]);

  const verdict = (r) => {
    const c = UNIVERSES[r.universe];
    if (r.rank <= c.size) return { t: `In the top ${c.size}: a buy candidate if you have a free slot`, color: GREEN };
    if (r.rank <= c.buffer) return { t: `Rank ${r.rank}: ${c.size === c.buffer ? 'outside' : 'inside the hold zone but not a buy'}`, color: '#854d0e' };
    return { t: `Outside the portfolio zone (top ${c.buffer})`, color: RED };
  };

  return (
    <div className="mom-search">
      <div className="search-wrap">
        <span className="search-icon">🔍</span>
        <input className="search-inp" value={q} onChange={e => setQ(e.target.value)}
          placeholder="Where does a stock stand? Type a name or symbol..." />
      </div>
      {busy && <div className="mom-meta">Searching...</div>}
      {res && res.length === 0 && !busy && (
        <div className="mom-meta">
          Not found in the Midcap 150 or Smallcap 250 ranking. It may belong to another index, or it has under a year of price history and is not ranked.
        </div>
      )}
      {res && res.map(r => {
        const v = verdict(r);
        const total = UNIVERSES[r.universe].label;
        return (
          <div key={r.universe + r.symbol} className="card mom-block">
            <div className="mom-sym">{r.symbol} <span className="mom-name" style={{ display: 'inline' }}>{r.name}</span></div>
            <div className="mom-meta" style={{ marginBottom: 4 }}>
              {total} · <strong>Rank {r.rank}</strong> · Score {r.z_avg == null ? '–' : r.z_avg.toFixed(2)} · 1Y <Pct0 v={r.ret_1y} /> · 6M <Pct0 v={r.ret_6m} />
            </div>
            <div style={{ fontSize: 12, color: v.color, fontWeight: 600 }}>{v.t}</div>
            <Notes flag={r.flag} traded={r.traded_value_cr} />
            <div style={{ marginTop: 6 }}><JournalTag entry={matchJournal(entries, r.name)} showEmpty /></div>
          </div>
        );
      })}
    </div>
  );
}

const VERDICT_STYLE = {
  hold: { bg: '#DCFCE7', color: GREEN, label: 'Hold / Buy' },
  watch: { bg: '#FEF9C3', color: '#854d0e', label: 'Watch more' },
  avoid: { bg: '#FEE2E2', color: RED, label: 'Avoid' },
  undecided: { bg: '#F1F5F9', color: '#475569', label: 'Undecided' },
};

function Notes({ flag, traded }) {
  const f = flagInfo(flag, traded);
  if (!f.length) return null;
  return <div>{f.map(x => <span key={x.key} className="mom-warn" title={x.hint}>⚠ {x.label}</span>)}</div>;
}

function JournalTag({ entry, showEmpty }) {
  if (!entry) return showEmpty ? <span className="mom-jr mom-jr-none">📓 Not researched yet</span> : null;
  const v = VERDICT_STYLE[entry.verdict] || VERDICT_STYLE.undecided;
  return <span className="mom-jr" style={{ background: v.bg, color: v.color }}>📓 Journal: {v.label}</span>;
}

export default function Momentum() {
  const [uni, setUni] = useState('smallcap250');
  const [view, setView] = useState('week');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showAll, setShowAll] = useState(false);
  const [entries, setEntries] = useState([]);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState({ price: '', qty: '', date: '' });
  const [saving, setSaving] = useState(false);
  const [saveErr, setSaveErr] = useState('');
  const [rules, setRules] = useState('new');
  const cfg = UNIVERSES[uni];

  useEffect(() => {
    supabase.from('entries').select('id,name,verdict').then(r => { if (r.data) setEntries(r.data); });
  }, []);

  useEffect(() => {
    let alive = true;
    async function load() {
      setLoading(true);
      setError('');
      try {
        const runsQ = await supabase.from('momentum_runs').select('*').eq('universe', uni)
          .order('run_date', { ascending: false }).limit(52);
        if (runsQ.error) throw runsQ.error;
        const runs = runsQ.data || [];
        const stateQ = await supabase.from('momentum_state').select('holdings').eq('universe', uni);
        if (stateQ.error) throw stateQ.error;
        const tradesQ = await supabase.from('momentum_ranks')
          .select('run_date,symbol,name,rank,action,last_price')
          .eq('universe', uni).in('action', ['BUY', 'SELL'])
          .order('run_date', { ascending: true }).limit(1000);
        if (tradesQ.error) throw tradesQ.error;
        let latestRanks = [];
        let prevRanks = [];
        if (runs[0]) {
          const a = await supabase.from('momentum_ranks').select('*').eq('universe', uni)
            .eq('run_date', runs[0].run_date).order('rank', { ascending: true }).limit(400);
          if (a.error) throw a.error;
          latestRanks = a.data || [];
        }
        if (runs[1]) {
          const b = await supabase.from('momentum_ranks').select('symbol,rank,last_price')
            .eq('universe', uni).eq('run_date', runs[1].run_date).limit(400);
          if (b.error) throw b.error;
          prevRanks = b.data || [];
        }
        const holdings = (stateQ.data && stateQ.data[0] && stateQ.data[0].holdings) || [];
        // your own buys and the Nifty 50 history; if the tables are not created yet, carry on without them
        const buysQ = await supabase.from('momentum_buys').select('*').eq('universe', uni);
        const niftyQ = await supabase.from('index_prices').select('price_date,close')
          .eq('symbol', 'NIFTY50').order('price_date', { ascending: true }).limit(1500);
        // the original-rules comparison portfolio (tolerates the table not existing yet)
        const shS = await supabase.from('momentum_state').select('holdings').eq('universe', `${uni}_orig`);
        const shT = await supabase.from('momentum_shadow_trades')
          .select('run_date,symbol,name,rank,action,last_price').eq('universe', uni)
          .order('run_date', { ascending: true }).limit(1000);
        const origOk = !shT.error && !shS.error;
        if (alive) {
          setData({
            runs, latestRanks, prevRanks, holdings, trades: tradesQ.data || [],
            origOk,
            origHoldings: origOk && shS.data && shS.data[0] ? shS.data[0].holdings || [] : [],
            origTrades: origOk ? (shT.data || []) : [],
            buys: buysQ.error ? [] : (buysQ.data || []), nifty: niftyQ.error ? [] : (niftyQ.data || []),
            buysMissing: !!buysQ.error,
          });
        }
      } catch (e) {
        if (alive) setError(e.message || 'Could not load momentum data');
      }
      if (alive) setLoading(false);
    }
    load();
    return () => { alive = false; };
  }, [uni]);

  // your own buys stand in as the entry for stocks the model has no entry record for
  const fallback = useMemo(() => {
    const f = {};
    ((data && data.buys) || []).forEach(b => { f[b.symbol] = { price: Number(b.buy_price), date: b.buy_date }; });
    return f;
  }, [data]);
  const d = useMemo(() => (data && data.runs.length ? derive({ ...data, cfg, fallback }) : null), [data, cfg, fallback]);
  // the same ranking viewed under the original rules (own holdings, own trades, own exit rank)
  const dOrig = useMemo(() => (data && data.runs.length && data.origOk && data.origHoldings.length
    ? derive({ ...data, holdings: data.origHoldings, trades: data.origTrades, cfg: { ...cfg, buffer: cfg.origBuffer }, fallback })
    : null), [data, cfg, fallback]);
  const isOrig = rules === 'orig' && view !== 'week' && !!dOrig;
  const dv = isOrig ? dOrig : d;
  const heldSet = new Set(data ? data.holdings : []);
  const mine = useMemo(
    () => (d && data ? myPortfolio(d.held, data.buys || [], data.nifty || []) : null), [d, data]);
  const mineV = isOrig ? null : mine;

  const openEdit = (h) => {
    const b = (data.buys || []).find(x => x.symbol === h.symbol);
    setForm({
      price: b ? String(b.buy_price) : '',
      qty: b && b.qty != null ? String(b.qty) : '',
      date: (b && b.buy_date) || h.entry_date || new Date().toISOString().slice(0, 10),
    });
    setSaveErr('');
    setEditing(h.symbol);
  };
  const saveBuy = async (symbol) => {
    const p = parseFloat(form.price);
    const q = form.qty === '' ? null : parseFloat(form.qty);
    if (!(p > 0)) { setSaveErr('Enter the price you paid per share.'); return; }
    if (q != null && !(q > 0)) { setSaveErr('Quantity must be a positive number, or leave it empty.'); return; }
    setSaving(true);
    setSaveErr('');
    const row = { universe: uni, symbol, buy_price: p, qty: q, buy_date: form.date || null, updated_at: new Date().toISOString() };
    const r = await supabase.from('momentum_buys').upsert(row, { onConflict: 'universe,symbol' });
    setSaving(false);
    if (r.error) { setSaveErr(r.error.message); return; }
    setData(prev => ({ ...prev, buys: [...(prev.buys || []).filter(b => b.symbol !== symbol), row] }));
    setEditing(null);
  };
  const removeBuy = async (symbol) => {
    setSaving(true);
    const r = await supabase.from('momentum_buys').delete().eq('universe', uni).eq('symbol', symbol);
    setSaving(false);
    if (r.error) { setSaveErr(r.error.message); return; }
    setData(prev => ({ ...prev, buys: (prev.buys || []).filter(b => b.symbol !== symbol) }));
    setEditing(null);
  };

  let table = [];
  if (d) {
    table = showAll ? d.rows : d.rows.slice(0, cfg.buffer + 5);
  }

  return (
    <div className="app">
      <div className="app-header">
        <div>
          <div className="app-title">Momentum</div>
          <div className="app-sub">{cfg.rule}</div>
        </div>
      </div>

      <StandingSearch entries={entries} />

      <div className="filter-row">
        {Object.entries(UNIVERSES).map(([k, v]) => (
          <button key={k} onClick={() => { setUni(k); setShowAll(false); }}
            className={`filter-btn ${uni === k ? 'active' : ''}`}
            style={uni === k ? { background: '#f1f5f9', color: '#0f172a', borderColor: '#0f172a' } : {}}>{v.label}</button>
        ))}
      </div>
      <div className="filter-row">
        {[['week', 'This week'], ['portfolio', 'Portfolio'], ['history', 'History']].map(([k, l]) => (
          <button key={k} onClick={() => setView(k)} className={`filter-btn ${view === k ? 'active' : ''}`}
            style={view === k ? { background: '#f1f5f9', color: '#0f172a', borderColor: '#0f172a' } : {}}>{l}</button>
        ))}
      </div>

      {view !== 'week' && (
        <div className="filter-row">
          {[['new', 'My rules'], ['orig', 'Original rules (comparison)']].map(([k, l]) => (
            <button key={k} onClick={() => { setRules(k); setEditing(null); }}
              className={`filter-btn ${rules === k ? 'active' : ''}`}
              style={rules === k ? { background: '#f1f5f9', color: '#0f172a', borderColor: '#0f172a' } : {}}>{l}</button>
          ))}
        </div>
      )}
      {view !== 'week' && rules === 'orig' && (
        <div className="mom-meta">
          {dOrig ? cfg.origRule + '. Paper-tracked only for comparison; entries are the run-day closing prices.'
            : data && data.origOk === false ? 'Run the new SQL step first (original-rules table is missing).'
            : 'The original-rules portfolio starts at the next weekly run.'}
        </div>
      )}
      {error && <div className="error-msg">{error}</div>}
      {loading && <div className="loading">Loading...</div>}
      {!loading && !error && !d && <div className="loading">No runs yet. Run the workflow on GitHub first.</div>}

      {!loading && d && (
        <div className="mom-meta">
          Run {d.latest.run_date} · prices as of {d.latest.as_of} · {d.latest.n_ranked}/{d.latest.n_constituents} ranked
          {!d.latest.rebalance_applied && <span className="mom-preview"> · preview only, no rebalance this week</span>}
        </div>
      )}

      {/* ---------------- THIS WEEK ---------------- */}
      {!loading && d && view === 'week' && (
        <>
          <div className="card">
            <table className="mom-table">
              <thead>
                <tr><th>#</th><th>Stock</th><th>Score</th><th>Move</th><th>1W</th><th>1Y</th><th>6M</th></tr>
              </thead>
              <tbody>
                {table.map(r => {
                  const st = ACTION_STYLE[r.action];
                  return (
                    <tr key={r.symbol} className={r.rank <= cfg.size ? 'mom-top' : ''}>
                      <td>{r.rank}</td>
                      <td>
                        <div className="mom-sym">{r.symbol}{heldSet.has(r.symbol) && <span className="mom-held"> ●</span>}</div>
                        <div className="mom-name">{r.name}</div>
                        <Notes flag={r.flag} traded={r.traded_value_cr} />
                        <JournalTag entry={matchJournal(entries, r.name)} showEmpty={r.rank <= cfg.size} />
                        {r.action && st && <span className="mom-badge" style={{ background: st.bg, color: st.color }}>{r.action.replace(' (no vacancy)', '')}</span>}
                      </td>
                      <td><strong>{r.z_avg == null ? '–' : r.z_avg.toFixed(2)}</strong></td>
                      <td><Move v={r.move} /></td>
                      <td><Chg v={r.wk} d={1} /></td>
                      <td><Pct0 v={r.ret_1y} /></td>
                      <td><Pct0 v={r.ret_6m} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {d.rows.length > table.length && (
              <button className="btn-sm mom-more" onClick={() => setShowAll(true)}>Show all {d.rows.length}</button>
            )}
          </div>
          <div className="the-rule">
            <strong>How to read:</strong> Score = the momentum score (higher is better; 1 or more is strong). Move = change in rank since last week (▲ up, ▼ down). 1W = price change since last week's run. 1Y and 6M are price returns. ● = in your paper portfolio. ⚠ tags are notes only and never change a rank: low liquidity (hard to enter or exit), circuit-prone (recent days stuck near the 5% band, so also check NSE's ASM/GSM lists yourself), or a big 1-day move (check for a split or bonus). 📓 shows whether you have already researched the company in your journal. A stock that tops this list should still pass your own checks before you buy. This is a rules-based list and does not place any trade.
          </div>
        </>
      )}

      {/* ---------------- PORTFOLIO ---------------- */}
      {!loading && d && view === 'portfolio' && (
        <>
          <div className="stats-strip">
            <div className="stat-card" style={{ background: '#f1f5f9' }}>
              <div className="stat-num" style={{ fontSize: 18 }}><Chg v={dv.avgRet} d={1} /></div>
              <div className="stat-label">Avg since entry</div>
            </div>
            <div className="stat-card" style={{ background: '#f1f5f9' }}>
              <div className="stat-num" style={{ fontSize: 18 }}><Chg v={dv.benchRet} d={1} /></div>
              <div className="stat-label">Index {dv.benchStart ? `since ${dv.benchStart}` : '(no data yet)'}</div>
            </div>
            <div className="stat-card" style={{ background: '#f1f5f9' }}>
              <div className="stat-num" style={{ fontSize: 18 }}>{dv.held.length}</div>
              <div className="stat-label">Holdings</div>
            </div>
          </div>

          {dOrig && (
            <div className="card mom-block">
              <div className="mom-block-title">New rules vs original rules</div>
              <table className="mom-table">
                <thead><tr><th></th><th>My rules</th><th>Original</th></tr></thead>
                <tbody>
                  <tr><td>Open holdings, average gain</td><td><Chg v={d.avgRet} d={1} /></td><td><Chg v={dOrig.avgRet} d={1} /></td></tr>
                  <tr><td>Exited trades, average return</td>
                    <td>{d.closedSummary.n ? <><Chg v={d.closedSummary.avg} d={1} /> ({d.closedSummary.n})</> : '–'}</td>
                    <td>{dOrig.closedSummary.n ? <><Chg v={dOrig.closedSummary.avg} d={1} /> ({dOrig.closedSummary.n})</> : '–'}</td></tr>
                  <tr><td>Different stocks held</td><td colSpan="2">{d.held.filter(h => !dOrig.held.some(o => o.symbol === h.symbol)).length} only in mine · {dOrig.held.filter(h => !d.held.some(o => o.symbol === h.symbol)).length} only in original</td></tr>
                </tbody>
              </table>
              <div className="mom-meta">Both use the same ranking and the same entry prices, so the gap shows only the effect of the hold buffer and rebalance schedule. Judge after several months, not weeks.</div>
            </div>
          )}
          {mineV && mineV.n > 0 && (
            <div className="stats-strip">
              <div className="stat-card" style={{ background: '#f1f5f9' }}>
                <div className="stat-num" style={{ fontSize: 18 }}><Chg v={mineV.myRet} d={1} /></div>
                <div className="stat-label">Your return ({mineV.n} stocks)</div>
              </div>
              <div className="stat-card" style={{ background: '#f1f5f9' }}>
                <div className="stat-num" style={{ fontSize: 18 }}><Chg v={mineV.niftyRet} d={1} /></div>
                <div className="stat-label">Nifty 50, same dates</div>
              </div>
              <div className="stat-card" style={{ background: '#f1f5f9' }}>
                <div className="stat-num" style={{ fontSize: 18 }}><Chg v={mineV.excess} d={1} /></div>
                <div className="stat-label">You vs Nifty 50</div>
              </div>
            </div>
          )}
          {mineV && mineV.n > 0 && (
            <div className="mom-meta">
              {mineV.moneyWeighted
                ? `Weighted by money invested (₹${Math.round(mineV.invested).toLocaleString('en-IN')} invested, now ₹${Math.round(mineV.value).toLocaleString('en-IN')}).`
                : 'Some buys have no quantity, so every stock counts equally.'}
              {mineV.nCompared < mineV.n && ` Nifty comparison covers ${mineV.nCompared} of ${mineV.n} (needs Nifty history from your buy date).`}
            </div>
          )}
          {data.buysMissing && <div className="error-msg">Your-buys tables are not created yet. Run the SQL step first.</div>}

          {dv.held.length === 0 ? (
            <div className="loading">
              {uni === 'midcap150'
                ? 'The midcap portfolio starts on its first rebalance (the 1st of the month).'
                : 'No holdings yet.'}
            </div>
          ) : (
            <div className="card">
              <table className="mom-table">
                <thead>
                  <tr><th>Stock</th><th>Entry</th><th>Now</th><th>Gain</th><th>Wks</th><th>Rank</th><th></th></tr>
                </thead>
                <tbody>
                  {dv.held.map(h => {
                    const s = STATUS_STYLE[h.status];
                    return (
                      <tr key={h.symbol}>
                        <td>
                          <div className="mom-sym">{h.symbol}</div>
                          <div className="mom-name">{h.name}</div>
                          <Notes flag={h.flag} traded={h.traded} />
                          <JournalTag entry={matchJournal(entries, h.name)} showEmpty />
                          {editing === h.symbol ? (
                            <div className="mom-buy-form">
                              <label>Price paid<input type="number" inputMode="decimal" step="any" value={form.price}
                                onChange={e => setForm({ ...form, price: e.target.value })} /></label>
                              <label>Quantity<input type="number" inputMode="decimal" step="any" value={form.qty}
                                onChange={e => setForm({ ...form, qty: e.target.value })} /></label>
                              <label>Date bought<input type="date" value={form.date}
                                onChange={e => setForm({ ...form, date: e.target.value })} /></label>
                              {saveErr && <div className="mom-buy-err">{saveErr}</div>}
                              <div className="mom-buy-actions">
                                <button className="btn-sm" disabled={saving} onClick={() => saveBuy(h.symbol)}>{saving ? 'Saving...' : 'Save'}</button>
                                <button className="btn-sm" disabled={saving} onClick={() => setEditing(null)}>Cancel</button>
                                {mineV && mineV.rows[h.symbol] && <button className="btn-sm" disabled={saving} onClick={() => removeBuy(h.symbol)}>Remove</button>}
                              </div>
                            </div>
                          ) : mineV && mineV.rows[h.symbol] ? (
                            <div className="mom-buy-line">
                              Your buy ₹{price(mineV.rows[h.symbol].buy)}{mineV.rows[h.symbol].qty != null ? ` × ${mineV.rows[h.symbol].qty}` : ''}
                              {mineV.rows[h.symbol].date ? ` · ${mineV.rows[h.symbol].date}` : ''}<br />
                              <Chg v={mineV.rows[h.symbol].myRet} d={1} /> vs Nifty <Chg v={mineV.rows[h.symbol].niftyRet} d={1} />
                              {' '}<button className="mom-link" onClick={() => openEdit(h)}>edit</button>
                            </div>
                          ) : isOrig ? null : (
                            <button className="mom-link" onClick={() => openEdit(h)}>+ add my buy price</button>
                          )}
                        </td>
                        <td>{price(h.entry)}</td>
                        <td>{price(h.price)}</td>
                        <td><Chg v={h.ret} d={0} /></td>
                        <td>{h.weeks == null ? '–' : h.weeks}</td>
                        <td>{h.rank == null ? '–' : h.rank}</td>
                        <td><span className="mom-badge" style={{ background: s.bg, color: s.color }}>{s.label}</span></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          <div className="mom-block-title mom-sect">Exited stocks</div>
          {dv.closed.length === 0 ? (
            <div className="loading">Nothing sold yet.</div>
          ) : (
            <>
              <div className="mom-meta">
                {dv.closedSummary.n} exits · {dv.closedSummary.wins} winners · average return <Chg v={dv.closedSummary.avg} d={1} />
              </div>
              <div className="card">
                <table className="mom-table">
                  <thead><tr><th>Stock</th><th>Entry</th><th>Exit</th><th>Return</th><th>Days</th></tr></thead>
                  <tbody>
                    {dv.closed.map(c => (
                      <tr key={c.symbol + c.exit_date}>
                        <td><div className="mom-sym">{c.symbol}</div><div className="mom-name">{c.exit_date}</div></td>
                        <td>{price(c.entry)}</td>
                        <td>{price(c.exit)}</td>
                        <td><Chg v={c.ret} d={0} /></td>
                        <td>{c.days}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
          <div className="the-rule">
            <strong>Note:</strong> Entry and exit prices are the run-day closing prices (the Friday close before each Monday), not your actual fills. "Avg since entry" is the simple average across holdings, so it is an approximation of portfolio return. The index figure compares the sector index level at your first rebalance with the latest run. "Your buy" figures use the price, quantity and date you enter yourself. The "Nifty 50, same dates" figure uses the Nifty 50 price index (no dividends) from each buy date to the latest close, so it needs the weekly job to have run once since the update to load the Nifty history.
          </div>
        </>
      )}

      {/* ---------------- HISTORY ---------------- */}
      {!loading && d && view === 'history' && (
        <>
          {dv.history.map(h => (
            <div key={h.run.run_date} className="card mom-block">
              <div className="mom-block-title">
                {h.run.run_date}
                {!h.run.rebalance_applied && <span className="mom-preview"> · no rebalance (preview)</span>}
              </div>
              {h.run.rebalance_applied && h.buys.length === 0 && h.sells.length === 0 && h.extraSells.length === 0 && (
                <div className="mom-name">No changes this week</div>
              )}
              {h.buys.length > 0 && (
                <div className="mom-hist-row">
                  <span className="mom-badge" style={{ background: '#DCFCE7', color: GREEN }}>BOUGHT</span>
                  {h.buys.map(b => <span key={b.symbol} className="mom-chip">{b.symbol}<small> #{b.rank}</small></span>)}
                </div>
              )}
              {(h.sells.length > 0 || h.extraSells.length > 0) && (
                <div className="mom-hist-row">
                  <span className="mom-badge" style={{ background: '#FEE2E2', color: RED }}>EXITED</span>
                  {h.sells.map(b => <span key={b.symbol} className="mom-chip">{b.symbol}<small> #{b.rank}</small></span>)}
                  {h.extraSells.map(x => <span key={x} className="mom-chip">{x}<small> removed</small></span>)}
                </div>
              )}
            </div>
          ))}
        </>
      )}
    </div>
  );
}
