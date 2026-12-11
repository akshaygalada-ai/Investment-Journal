"""
Backtest of the momentum rules and some candidate improvements.

IMPORTANT LIMITS (also printed in the report):
  * Universe = TODAY's index members, so stocks that fell out or were delisted
    are missing (survivorship bias). Absolute returns are flattered.
    Everything is therefore compared with an equal-weight basket of the SAME
    stocks and with random picks from the same stocks, which share the bias.
  * Signals use data up to the day BEFORE the trade day (no look-ahead).
  * Costs: 0.3% per side. Tax: 20% on gains held <=1 year, 12.5% after; losses
    are not set off (conservative); unrealised gains taxed at the end.
Run:  python momentum/backtest.py
"""
import os
import sys
import time
import warnings
import numpy as np
import pandas as pd

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import momentum as m  # noqa: E402

warnings.filterwarnings("ignore", category=RuntimeWarning)
START = "2014-06-01"
COST = 0.003
INIT = 100.0
N_RANDOM = 100
ERAS = [("2016-2019", "2016-01-01", "2019-12-31"),
        ("2020-2022", "2020-01-01", "2022-12-31"),
        ("2023-2026", "2023-01-01", "2026-12-31")]
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "output")


# ------------------------------------------------------------------ data
def load_prices(symbols, cache):
    if os.path.exists(cache):
        return pd.read_csv(cache, index_col=0, parse_dates=True)
    import yfinance as yf
    frames = []
    for i in range(0, len(symbols), 60):
        part = symbols[i:i + 60]
        tick = [s + ".NS" for s in part]
        for attempt in range(3):
            try:
                d = yf.download(tick, start=START, interval="1d", auto_adjust=True,
                                progress=False, threads=True)["Close"]
                if isinstance(d, pd.Series):
                    d = d.to_frame(tick[0])
                d.columns = [c.replace(".NS", "") for c in d.columns]
                frames.append(d)
                break
            except Exception as e:  # noqa: BLE001
                print(f"  chunk {i} attempt {attempt + 1}: {e}")
                time.sleep(5 * (attempt + 1))
        time.sleep(2)
    closes = pd.concat(frames, axis=1)
    closes = closes.loc[:, ~closes.columns.duplicated()].sort_index()
    closes = closes.dropna(how="all")
    os.makedirs(os.path.dirname(cache), exist_ok=True)
    closes.to_csv(cache)
    return closes


# ------------------------------------------------------------------ schedule
def rebalance_idx(dates, schedule):
    s = pd.Series(np.arange(len(dates)), index=dates)
    if schedule == "weekly":
        g = s.groupby([dates.isocalendar().year.values, dates.isocalendar().week.values]).first()
        return sorted(g.tolist())
    if schedule == "monthly":
        g = s.groupby([dates.year, dates.month]).first()
        return sorted(g.tolist())
    if schedule == "fortnightly":
        out = []
        for (y, mo), grp in s.groupby([dates.year, dates.month]):
            out.append(int(grp.iloc[0]))
            late = grp[grp.index.day >= 16]
            if len(late):
                out.append(int(late.iloc[0]))
        return sorted(out)
    raise ValueError(schedule)


# ------------------------------------------------------------------ scoring
class Scorer:
    def __init__(self, P):
        self.P = P
        with np.errstate(divide="ignore", invalid="ignore"):
            self.R = P[1:] / P[:-1] - 1.0
        self.R = np.vstack([np.full((1, P.shape[1]), np.nan), self.R])
        self.cache = {}

    def _ret_sd(self, e, w):
        key = (e, w)
        if key in self.cache:
            return self.cache[key]
        P, R = self.P, self.R
        if e - w < 0:
            res = None
        else:
            seg = R[e - w + 1:e + 1]
            cnt = np.isfinite(seg).sum(0)
            ok = (cnt >= w - 2) & np.isfinite(P[e]) & np.isfinite(P[e - w])
            with np.errstate(all="ignore"):
                ret = P[e] / P[e - w] - 1.0
                sd = np.nanstd(seg, axis=0, ddof=1)
            ok &= np.isfinite(sd) & (sd > 0)
            res = (ret, sd, ok)
        self.cache[key] = res
        return res

    def score(self, s, wins=(252, 126), skip=0, raw=False, trend=False):
        N = self.P.shape[1]
        out = np.full(N, np.nan)
        e = s - skip
        parts, valid = [], np.ones(N, bool)
        for w in wins:
            rs = self._ret_sd(e, w)
            if rs is None:
                return out
            ret, sd, ok = rs
            with np.errstate(all="ignore"):
                x = ret if raw else ret / sd
            parts.append(x)
            valid &= ok
        if trend:
            if s - 199 < 0:
                return out
            seg = self.P[s - 199:s + 1]
            with np.errstate(all="ignore"):
                sma = seg.mean(0)
            valid &= np.isfinite(sma) & (self.P[s] > sma)
        if valid.sum() < 5:
            return out
        z = []
        for x in parts:
            v = x[valid]
            z.append((x - v.mean()) / v.std())
        out[valid] = np.mean(z, axis=0)[valid]
        return out


# ------------------------------------------------------------------ engine
def run_engine(R, dord, reb, score_fn, size, buffer, tax, min_valid):
    n, N = R.shape
    cash = INIT
    idxs = np.array([], dtype=int)
    vals = np.array([])
    basis = np.array([])
    ent = np.array([], dtype=int)
    eq = np.full(n, np.nan)
    started = False
    turnover = 0.0
    n_exits = 0
    reb = set(reb)
    for d in range(n):
        if len(idxs):
            vals = vals * (1.0 + np.nan_to_num(R[d, idxs]))
        if d in reb and d >= 1:
            sc = score_fn(d - 1)
            valid = np.isfinite(sc)
            if not started and valid.sum() < min_valid:
                continue
            started = True
            order = np.argsort(-np.where(valid, sc, -np.inf))[:int(valid.sum())]
            rank = np.full(N, 10 ** 9)
            rank[order] = np.arange(1, len(order) + 1)
            if len(idxs):
                ex = rank[idxs] > buffer
                if ex.any():
                    proceeds = vals[ex] * (1 - COST)
                    tx = 0.0
                    if tax:
                        days = dord[d] - dord[ent[ex]]
                        rate = np.where(days > 365, 0.125, 0.20)
                        tx = (rate * np.maximum(proceeds - basis[ex], 0)).sum()
                    cash += proceeds.sum() - tx
                    turnover += vals[ex].sum()
                    n_exits += int(ex.sum())
                    k = ~ex
                    idxs, vals, basis, ent = idxs[k], vals[k], basis[k], ent[k]
            vac = size - len(idxs)
            if vac > 0 and cash > 1e-9:
                held = set(idxs.tolist())
                cand = [j for j in order if j not in held][:vac]
                if cand:
                    alloc = cash / len(cand)
                    idxs = np.concatenate([idxs, np.array(cand)])
                    vals = np.concatenate([vals, np.full(len(cand), alloc * (1 - COST))])
                    basis = np.concatenate([basis, np.full(len(cand), alloc)])
                    ent = np.concatenate([ent, np.full(len(cand), d)])
                    turnover += alloc * len(cand)
                    cash = 0.0
        if started:
            eq[d] = cash + vals.sum()
    if started and tax and len(idxs):  # liquidate at the end so unrealised tax is counted
        proceeds = vals * (1 - COST)
        days = dord[n - 1] - dord[ent]
        rate = np.where(days > 365, 0.125, 0.20)
        tx = (rate * np.maximum(proceeds - basis, 0)).sum()
        eq[n - 1] = cash + proceeds.sum() - tx
    return eq, turnover, n_exits


# ------------------------------------------------------------------ metrics
def cagr(eq, dates):
    e = pd.Series(eq, index=dates).dropna()
    if len(e) < 30:
        return np.nan
    yrs = (e.index[-1] - e.index[0]).days / 365.25
    return (e.iloc[-1] / e.iloc[0]) ** (1 / yrs) - 1


def seg_cagr(eq, dates, a, b):
    e = pd.Series(eq, index=dates).dropna()
    e = e[(e.index >= a) & (e.index <= b)]
    if len(e) < 60 or (e.index[-1] - e.index[0]).days < 300:
        return np.nan
    yrs = (e.index[-1] - e.index[0]).days / 365.25
    return (e.iloc[-1] / e.iloc[0]) ** (1 / yrs) - 1


def stats(eq, dates, turnover):
    e = pd.Series(eq, index=dates).dropna()
    r = e.pct_change().dropna()
    yrs = (e.index[-1] - e.index[0]).days / 365.25
    vol = r.std() * np.sqrt(252)
    c = (e.iloc[-1] / e.iloc[0]) ** (1 / yrs) - 1
    dd = (e / e.cummax() - 1).min()
    return {"cagr": c, "vol": vol, "maxdd": dd,
            "sharpe": (r.mean() * 252 - 0.06) / vol if vol > 0 else np.nan,
            "turnover_pa": turnover / 2 / e.mean() / yrs}


# ------------------------------------------------------------------ variants
def variants(cfg):
    size, sched = cfg["size"], cfg["schedule"]
    buf = cfg["buffer_size"]
    base = dict(wins=(252, 126), skip=0, raw=False, trend=False, size=size, buffer=buf, sched=sched)

    def v(**kw):
        d = dict(base)
        d.update(kw)
        return d
    return {
        "BASE (current rules)": v(),
        "Monthly rebalance": v(sched="monthly"),
        "Skip last month (12-1)": v(skip=21),
        "Trend filter (above 200d avg)": v(trend=True),
        "Skip month + trend": v(skip=21, trend=True),
        "1Y only (drop 6M)": v(wins=(252,)),
        "6M only (drop 1Y)": v(wins=(126,)),
        "Raw return (no std-dev adjust)": v(raw=True),
        "Wider hold buffer (1.5x size)": v(buffer=int(round(size * 1.5))),
        "10 stocks": v(size=10, buffer=10 if buf == size else 15),
        "30 stocks": v(size=30, buffer=30 if buf == size else 38),
        "Monthly + skip month": v(sched="monthly", skip=21),
        "Monthly + skip + trend": v(sched="monthly", skip=21, trend=True),
    }


def fmt(x, pct=True):
    if x is None or (isinstance(x, float) and not np.isfinite(x)):
        return "n/a"
    return f"{x * 100:.1f}%" if pct else f"{x:.2f}"


def backtest(closes, name, cfg, log=print, n_random=N_RANDOM):
    closes = closes.sort_index()
    closes = closes.loc[:, closes.notna().sum() > 300]
    dates = closes.index
    P = closes.values.astype(float)
    sc = Scorer(P)
    dord = np.array([d.toordinal() for d in dates])
    N = P.shape[1]
    min_valid = max(30, int(0.25 * N))
    log(f"\n=== {name}: {N} stocks with data, {dates[0].date()} to {dates[-1].date()} ===")
    for yr in (2016, 2018, 2020, 2022):
        i = dates.searchsorted(pd.Timestamp(f"{yr}-01-01"))
        if i < len(dates):
            log(f"  stocks with a price on 1 Jan {yr}: {int(np.isfinite(P[i]).sum())} of {N}")

    # equal-weight basket of stocks with >=252 days of history (same bias as the strategies)
    hist = np.cumsum(np.isfinite(P), axis=0) >= 252
    ew_r = np.where(hist, sc.R, np.nan)
    with np.errstate(all="ignore"):
        import warnings
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            ew = np.nanmean(ew_r, axis=1)
    ew = np.nan_to_num(ew)
    ew_eq = np.cumprod(1 + ew) * INIT

    rows, res = [], {}
    for vname, v in variants(cfg).items():
        reb = rebalance_idx(dates, v["sched"])

        def fn(s, v=v):
            return sc.score(s, v["wins"], v["skip"], v["raw"], v["trend"])
        eq0, to, nex = run_engine(sc.R, dord, reb, fn, v["size"], v["buffer"], False, min_valid)
        eqt, _, _ = run_engine(sc.R, dord, reb, fn, v["size"], v["buffer"], True, min_valid)
        res[vname] = (eq0, eqt, to, nex)
    start_idx = int(np.argmax(np.isfinite(res["BASE (current rules)"][0])))
    ew_start = np.full(len(dates), np.nan)
    ew_start[start_idx:] = ew_eq[start_idx:] / ew_eq[start_idx] * INIT
    ew_c = cagr(ew_start, dates)
    ew_era = [seg_cagr(ew_start, dates, a, b) for _, a, b in ERAS]
    ew_st = stats(ew_start, dates, 0.0)
    log(f"  Strategy start date: {dates[start_idx].date()}")

    for vname, (eq0, eqt, to, nex) in res.items():
        st = stats(eq0, dates, to)
        c_tax = cagr(eqt, dates)
        era_ex = []
        for (_, a, b), ec in zip(ERAS, ew_era):
            sc_ = seg_cagr(eq0, dates, a, b)
            era_ex.append(sc_ - ec if np.isfinite(sc_) and np.isfinite(ec) else np.nan)
        rows.append({"variant": vname, **st, "cagr_after_tax": c_tax,
                     "excess_vs_equalweight": st["cagr"] - ew_c,
                     "era1": era_ex[0], "era2": era_ex[1], "era3": era_ex[2]})
    df = pd.DataFrame(rows)

    # random-pick baseline using the BASE schedule / size / buffer
    bv = variants(cfg)["BASE (current rules)"]
    reb = rebalance_idx(dates, bv["sched"])
    rng = np.random.default_rng(7)
    rand = []
    for _ in range(n_random):
        def rfn(s, rng=rng):
            b = sc.score(s, bv["wins"])
            return np.where(np.isfinite(b), rng.random(N), np.nan)
        eq, _, _ = run_engine(sc.R, dord, reb, rfn, bv["size"], bv["buffer"], False, min_valid)
        rand.append(cagr(eq, dates))
    rand = np.array([x for x in rand if np.isfinite(x)])
    base_c = df.loc[df.variant == "BASE (current rules)", "cagr"].iloc[0]
    pct = float((rand < base_c).mean() * 100) if len(rand) else np.nan
    return {"df": df, "ew_cagr": ew_c, "ew_stats": ew_st, "ew_era": ew_era,
            "rand": rand, "rand_pct": pct, "start": dates[start_idx].date()}


def report(name, out):
    df = out["df"].copy()
    L = [f"## {name}", "",
         f"Strategy starts {out['start']}. Equal-weight basket of the same stocks: "
         f"{fmt(out['ew_cagr'])} a year, max drawdown {fmt(out['ew_stats']['maxdd'])}.",
         "", "| Rule set | CAGR pre-tax | CAGR after tax | Excess vs basket | "
         + " | ".join(f"Excess {e[0]}" for e in ERAS) + " | Max drawdown | Sharpe | Turnover/yr |",
         "|" + "---|" * (7 + len(ERAS))]
    for _, r in df.iterrows():
        L.append(f"| {r.variant} | {fmt(r.cagr)} | {fmt(r.cagr_after_tax)} | {fmt(r.excess_vs_equalweight)} | "
                 f"{fmt(r.era1)} | {fmt(r.era2)} | {fmt(r.era3)} | {fmt(r.maxdd)} | {fmt(r.sharpe, False)} | "
                 f"{r.turnover_pa:.1f}x |")
    rd = out["rand"]
    if len(rd):
        L += ["", f"Random picks (same size and schedule, {len(rd)} runs): median {fmt(float(np.median(rd)))} a year, "
              f"5th to 95th percentile {fmt(float(np.percentile(rd, 5)))} to {fmt(float(np.percentile(rd, 95)))}. "
              f"The BASE rules beat {out['rand_pct']:.0f}% of random runs."]
    base = df[df.variant == "BASE (current rules)"].iloc[0]
    L += ["", "Rule changes versus BASE (excess over basket, pre-tax): improved in how many of 3 eras"]
    for _, r in df.iterrows():
        if r.variant.startswith("BASE"):
            continue
        wins = sum(1 for k in ("era1", "era2", "era3")
                   if np.isfinite(r[k]) and np.isfinite(base[k]) and r[k] > base[k])
        d_ex = r.excess_vs_equalweight - base.excess_vs_equalweight
        L.append(f"- {r.variant}: {wins}/3 eras better, average {d_ex * 100:+.1f} points a year, "
                 f"after-tax {(r.cagr_after_tax - base.cagr_after_tax) * 100:+.1f} points")
    return "\n".join(L)


CAVEATS = """# Momentum backtest

**Read this first**
- The stock list is today's index members. Stocks that dropped out or were delisted are missing, so absolute returns are too high. Trust the comparison between rule sets and against the equal-weight basket and random picks more than the headline CAGR.
- A change that helps in only one era is probably luck. Only act on a rule that helps in at least 2 of 3 eras AND after tax.
- Past results do not predict a bull run or anything else. This is not investment advice.
- Costs 0.3% per side. Tax 20% (held up to 1 year) / 12.5% (over 1 year), losses not set off, so after-tax numbers are conservative.
"""


def main():
    os.makedirs(OUT, exist_ok=True)
    parts = [CAVEATS]
    for name, cfg in m.UNIVERSES.items():
        print(f"\n{name}: fetching constituents")
        cons = m.fetch_constituents(cfg)
        closes = load_prices(list(cons["symbol"]), os.path.join(OUT, f"bt_prices_{name}.csv"))
        out = backtest(closes, name, cfg)
        out["df"].to_csv(os.path.join(OUT, f"backtest_{name}.csv"), index=False)
        parts.append(report(name, out))
    text = "\n\n".join(parts)
    with open(os.path.join(OUT, "backtest_report.md"), "w", encoding="utf-8") as f:
        f.write(text)
    print("\n" + text)


if __name__ == "__main__":
    main()
