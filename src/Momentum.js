import { useState, useEffect, useMemo } from 'react';
import { supabase } from './supabase';
import { derive } from './momentumLogic';

const UNIVERSES = {
  midcap150: { label: 'Midcap 150', size: 15, buffer: 15, rule: 'Top 15 · rebalance 1st & 16th · no buffer' },
  smallcap250: { label: 'Smallcap 250', size: 20, buffer: 25, rule: 'Top 20 · rebalance weekly · hold until rank 25' },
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

export default function Momentum() {
  const [uni, setUni] = useState('smallcap250');
  const [view, setView] = useState('week');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [showAll, setShowAll] = useState(false);
  const cfg = UNIVERSES[uni];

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
        if (alive) setData({ runs, latestRanks, prevRanks, holdings, trades: tradesQ.data || [] });
      } catch (e) {
        if (alive) setError(e.message || 'Could not load momentum data');
      }
      if (alive) setLoading(false);
    }
    load();
    return () => { alive = false; };
  }, [uni]);

  const d = useMemo(() => (data && data.runs.length ? derive({ ...data, cfg }) : null), [data, cfg]);
  const heldSet = new Set(data ? data.holdings : []);

  const q = query.trim().toLowerCase();
  let table = [];
  if (d) {
    if (q) table = d.rows.filter(r => r.symbol.toLowerCase().includes(q) || (r.name || '').toLowerCase().includes(q));
    else table = showAll ? d.rows : d.rows.slice(0, cfg.buffer + 5);
  }

  return (
    <div className="app">
      <div className="app-header">
        <div>
          <div className="app-title">Momentum</div>
          <div className="app-sub">{cfg.rule}</div>
        </div>
      </div>

      <div className="filter-row">
        {Object.entries(UNIVERSES).map(([k, v]) => (
          <button key={k} onClick={() => { setUni(k); setShowAll(false); setQuery(''); }}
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
          <div className="search-wrap">
            <span className="search-icon">🔍</span>
            <input className="search-inp" value={query} onChange={e => setQuery(e.target.value)}
              placeholder="Search any stock in this universe..." />
          </div>
          <div className="card">
            <table className="mom-table">
              <thead>
                <tr><th>#</th><th>Stock</th><th>Move</th><th>1W</th><th>1Y</th><th>6M</th><th></th></tr>
              </thead>
              <tbody>
                {table.map(r => {
                  const st = ACTION_STYLE[r.action];
                  return (
                    <tr key={r.symbol} className={r.rank <= cfg.size ? 'mom-top' : ''}>
                      <td>{r.rank}</td>
                      <td>
                        <div className="mom-sym">{r.symbol}{heldSet.has(r.symbol) && <span className="mom-held"> ●</span>}{r.flag && <span title="Single-day move over 35%"> ⚠</span>}</div>
                        <div className="mom-name">{r.name}</div>
                      </td>
                      <td><Move v={r.move} /></td>
                      <td><Chg v={r.wk} d={1} /></td>
                      <td><Pct0 v={r.ret_1y} /></td>
                      <td><Pct0 v={r.ret_6m} /></td>
                      <td>{r.action && st && <span className="mom-badge" style={{ background: st.bg, color: st.color }}>{r.action.replace(' (no vacancy)', '')}</span>}</td>
                    </tr>
                  );
                })}
                {table.length === 0 && <tr><td colSpan="7" className="mom-na">No match. If you expected it here, it may not be in this index.</td></tr>}
              </tbody>
            </table>
            {!q && d.rows.length > table.length && (
              <button className="btn-sm mom-more" onClick={() => setShowAll(true)}>Show all {d.rows.length}</button>
            )}
          </div>
          <div className="the-rule">
            <strong>How to read:</strong> Move = change in rank since last week (▲ up, ▼ down). 1W = price change since last week's run. 1Y and 6M are price returns. ● = in your paper portfolio. ⚠ = a single-day move over 35% in the last year, so check the chart for a split or data error. This is a rules-based list. It does not place any trade.
          </div>
        </>
      )}

      {/* ---------------- PORTFOLIO ---------------- */}
      {!loading && d && view === 'portfolio' && (
        <>
          <div className="stats-strip">
            <div className="stat-card" style={{ background: '#f1f5f9' }}>
              <div className="stat-num" style={{ fontSize: 18 }}><Chg v={d.avgRet} d={1} /></div>
              <div className="stat-label">Avg since entry</div>
            </div>
            <div className="stat-card" style={{ background: '#f1f5f9' }}>
              <div className="stat-num" style={{ fontSize: 18 }}><Chg v={d.benchRet} d={1} /></div>
              <div className="stat-label">Index {d.benchStart ? `since ${d.benchStart}` : '(no data yet)'}</div>
            </div>
            <div className="stat-card" style={{ background: '#f1f5f9' }}>
              <div className="stat-num" style={{ fontSize: 18 }}>{d.held.length}</div>
              <div className="stat-label">Holdings</div>
            </div>
          </div>

          {d.held.length === 0 ? (
            <div className="loading">
              {uni === 'midcap150'
                ? 'The midcap portfolio starts on its first rebalance (the 1st or 16th).'
                : 'No holdings yet.'}
            </div>
          ) : (
            <div className="card">
              <table className="mom-table">
                <thead>
                  <tr><th>Stock</th><th>Entry</th><th>Now</th><th>Gain</th><th>Wks</th><th>Rank</th><th></th></tr>
                </thead>
                <tbody>
                  {d.held.map(h => {
                    const s = STATUS_STYLE[h.status];
                    return (
                      <tr key={h.symbol}>
                        <td><div className="mom-sym">{h.symbol}</div><div className="mom-name">{h.name}</div></td>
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
          {d.closed.length === 0 ? (
            <div className="loading">Nothing sold yet.</div>
          ) : (
            <>
              <div className="mom-meta">
                {d.closedSummary.n} exits · {d.closedSummary.wins} winners · average return <Chg v={d.closedSummary.avg} d={1} />
              </div>
              <div className="card">
                <table className="mom-table">
                  <thead><tr><th>Stock</th><th>Entry</th><th>Exit</th><th>Return</th><th>Days</th></tr></thead>
                  <tbody>
                    {d.closed.map(c => (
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
            <strong>Note:</strong> Entry and exit prices are the run-day closing prices (the Friday close before each Monday), not your actual fills. "Avg since entry" is the simple average across holdings, so it is an approximation of portfolio return. The index figure compares the index level at your first rebalance with the latest run.
          </div>
        </>
      )}

      {/* ---------------- HISTORY ---------------- */}
      {!loading && d && view === 'history' && (
        <>
          {d.history.map(h => (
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
