import { useState, useEffect } from 'react';
import { supabase } from './supabase';

const UNIVERSES = {
  midcap150: { label: 'Midcap 150', size: 15, buffer: 15, rule: 'Top 15 · rebalance 1st & 16th · no buffer' },
  smallcap250: { label: 'Smallcap 250', size: 20, buffer: 25, rule: 'Top 20 · rebalance weekly · hold until rank 25' },
};

const pct = (v) => (v == null ? '–' : `${(v * 100).toFixed(0)}%`);

const ACTION_STYLE = {
  BUY: { bg: '#DCFCE7', color: '#166534' },
  HOLD: { bg: '#DBEAFE', color: '#1e40af' },
  'HOLD (buffer)': { bg: '#E0E7FF', color: '#3730a3' },
  SELL: { bg: '#FEE2E2', color: '#991b1b' },
  'WAIT (no vacancy)': { bg: '#FEF9C3', color: '#854d0e' },
};

export default function Momentum() {
  const [uni, setUni] = useState('smallcap250');
  const [rows, setRows] = useState([]);
  const [run, setRun] = useState(null);
  const [holdings, setHoldings] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    let alive = true;
    async function load() {
      setLoading(true);
      setError('');
      try {
        const r = await supabase.from('momentum_runs').select('*').eq('universe', uni)
          .order('run_date', { ascending: false }).limit(1);
        if (r.error) throw r.error;
        const latest = r.data && r.data[0];
        const s = await supabase.from('momentum_state').select('holdings').eq('universe', uni);
        if (s.error) throw s.error;
        let ranks = [];
        if (latest) {
          const k = await supabase.from('momentum_ranks').select('*').eq('universe', uni)
            .eq('run_date', latest.run_date).order('rank', { ascending: true }).limit(60);
          if (k.error) throw k.error;
          ranks = k.data || [];
        }
        if (!alive) return;
        setRun(latest || null);
        setHoldings((s.data && s.data[0] && s.data[0].holdings) || []);
        setRows(ranks);
      } catch (e) {
        if (alive) setError(e.message || 'Could not load momentum data');
      }
      if (alive) setLoading(false);
    }
    load();
    return () => { alive = false; };
  }, [uni]);

  const cfg = UNIVERSES[uni];
  const held = new Set(holdings);
  const shown = showAll ? rows : rows.slice(0, cfg.buffer + 5);
  const rankOf = Object.fromEntries(rows.map(r => [r.symbol, r.rank]));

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
          <button key={k} onClick={() => { setUni(k); setShowAll(false); }}
            className={`filter-btn ${uni === k ? 'active' : ''}`}
            style={uni === k ? { background: '#f1f5f9', color: '#0f172a', borderColor: '#0f172a' } : {}}>
            {v.label}
          </button>
        ))}
      </div>

      {error && <div className="error-msg">{error}</div>}
      {loading && <div className="loading">Loading ranks...</div>}

      {!loading && !run && !error && (
        <div className="loading">No runs yet. Run the workflow on GitHub first.</div>
      )}

      {!loading && run && (
        <>
          <div className="mom-meta">
            Run {run.run_date} · prices as of {run.as_of} · {run.n_ranked}/{run.n_constituents} stocks ranked
            {!run.rebalance_applied && <span className="mom-preview"> · preview only, no rebalance this week</span>}
          </div>

          {holdings.length > 0 && (
            <div className="card mom-block">
              <div className="mom-block-title">Paper portfolio ({holdings.length})</div>
              <div className="mom-chips">
                {holdings.map(s => (
                  <span key={s} className="mom-chip">
                    {s}<small> #{rankOf[s] || '>60'}</small>
                  </span>
                ))}
              </div>
            </div>
          )}

          <div className="card">
            <table className="mom-table">
              <thead>
                <tr><th>#</th><th>Stock</th><th>Score</th><th>1Y</th><th>6M</th><th></th></tr>
              </thead>
              <tbody>
                {shown.map(r => {
                  const st = ACTION_STYLE[r.action];
                  return (
                    <tr key={r.symbol} className={r.rank <= cfg.size ? 'mom-top' : ''}>
                      <td>{r.rank}</td>
                      <td>
                        <div className="mom-sym">{r.symbol}{held.has(r.symbol) && <span className="mom-held"> ●</span>}{r.flag && <span title="Single-day move over 35%"> ⚠</span>}</div>
                        <div className="mom-name">{r.name}</div>
                      </td>
                      <td>{r.z_avg == null ? '–' : r.z_avg.toFixed(2)}</td>
                      <td>{pct(r.ret_1y)}</td>
                      <td>{pct(r.ret_6m)}</td>
                      <td>{r.action && st && <span className="mom-badge" style={{ background: st.bg, color: st.color }}>{r.action.replace(' (no vacancy)', '')}</span>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {rows.length > shown.length && (
              <button className="btn-sm mom-more" onClick={() => setShowAll(true)}>Show all {rows.length}</button>
            )}
          </div>

          <div className="the-rule">
            <strong>How to read:</strong> Score = average of two Z-scores (1-year and 6-month return divided by volatility). ● = in the paper portfolio. ⚠ = a single-day move over 35% in the last year, so check the chart for a split or data error. This is a rules-based list. It does not place any trade.
          </div>
        </>
      )}
    </div>
  );
}
