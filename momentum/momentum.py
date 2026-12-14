#!/usr/bin/env python3
"""Weekly momentum ranking for Nifty Midcap 150 and Nifty Smallcap 250.

Rules (visuarchie's ValuePickr strategies):
  score = avg( Z(ret_1y / std_1y), Z(ret_6m / std_6m) ), Z-scored across the universe.
  Midcap 150  : 15 stocks, rebalance 1st & 16th, NO buffer.
  Smallcap 250: 20 stocks, rebalance weekly (Monday), hold until rank 25,
                new entrants only fill vacancies (best rank first).
The constituent list is re-downloaded on every run so index changes flow through.
"""
import os
import sys
import time
import json
import datetime as dt
from io import StringIO
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd
import requests

LOOKBACK_1Y = 252
LOOKBACK_6M = 126
BIG_MOVE = 0.35
LOW_LIQ_CR = 1.0       # median daily traded value below this (Rs crore) -> LOW_LIQ note
VERY_LOW_LIQ_CR = 0.25  # below this -> VLOW_LIQ note
LIQ_DAYS = 60
CIRCUIT_BAND = (0.0485, 0.0515)  # a +/-5% day looks like a 5% circuit band
CIRCUIT_MIN_DAYS = 3             # at least this many such days in the last 30
HERE = os.path.dirname(os.path.abspath(__file__))

UNIVERSES = {
    "midcap150": dict(
        portfolio_size=15, buffer_size=22, schedule="monthly", count_range=(140, 160),
        extra_dates=(dt.date(2026, 12, 14),),   # one-off start on Monday 14 Dec, then the 1st of each month
        orig=dict(buffer_size=15, schedule="fortnightly"),   # the original method, tracked for comparison
        urls=[
            "https://niftyindices.com/IndexConstituent/ind_niftymidcap150list.csv",
            "https://nsearchives.nseindia.com/content/indices/ind_niftymidcap150list.csv",
            "https://archives.nseindia.com/content/indices/ind_niftymidcap150list.csv",
        ],
        local_file=os.path.join(HERE, "constituents", "midcap150.csv"),
    ),
    "smallcap250": dict(
        portfolio_size=20, buffer_size=30, schedule="weekly", count_range=(235, 265),
        orig=dict(buffer_size=25, schedule="weekly"),
        urls=[
            "https://niftyindices.com/IndexConstituent/ind_niftysmallcap250list.csv",
            "https://nsearchives.nseindia.com/content/indices/ind_niftysmallcap250list.csv",
            "https://archives.nseindia.com/content/indices/ind_niftysmallcap250list.csv",
        ],
        local_file=os.path.join(HERE, "constituents", "smallcap250.csv"),
    ),
    # PAPER TEST ONLY (decided 14 Dec 2026): tracked for ~6 months before deciding whether to invest.
    # optional: if its data fails, the run is not marked failed; min_ranked_frac: microcaps have more
    # recent listings / thin data, so a lower share of the index has to be rankable.
    "microcap250": dict(
        portfolio_size=25, buffer_size=30, schedule="weekly", count_range=(230, 270),
        paper=True, optional=True, min_ranked_frac=0.6, orig=None,
        urls=[
            "https://niftyindices.com/IndexConstituent/ind_niftymicrocap250_list.csv",
            "https://niftyindices.com/IndexConstituent/ind_niftymicrocap250list.csv",
            "https://nsearchives.nseindia.com/content/indices/ind_niftymicrocap250_list.csv",
            "https://archives.nseindia.com/content/indices/ind_niftymicrocap250_list.csv",
        ],
        local_file=os.path.join(HERE, "constituents", "microcap250.csv"),
    ),
}

HEADERS = {"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36"}


# ---------------------------------------------------------------- constituents
def parse_constituents(text):
    df = pd.read_csv(StringIO(text))
    df.columns = [c.strip() for c in df.columns]
    if "Symbol" not in df.columns or "Company Name" not in df.columns:
        raise ValueError("CSV missing Symbol / Company Name columns")
    out = pd.DataFrame({
        "symbol": df["Symbol"].astype(str).str.strip(),
        "name": df["Company Name"].astype(str).str.strip(),
        "industry": df["Industry"].astype(str).str.strip() if "Industry" in df.columns else None,
    })
    return out.drop_duplicates("symbol").reset_index(drop=True)


def fetch_constituents(cfg):
    lo, hi = cfg["count_range"]
    for url in cfg["urls"]:
        try:
            r = requests.get(url, headers=HEADERS, timeout=30)
            r.raise_for_status()
            df = parse_constituents(r.text)
            if lo <= len(df) <= hi:
                print(f"  constituents: {len(df)} from {url}")
                return df
            print(f"  {url}: unexpected count {len(df)}")
        except Exception as e:
            print(f"  {url}: {e}")
    lf = cfg["local_file"]
    if os.path.exists(lf):
        with open(lf, encoding="utf-8") as f:
            df = parse_constituents(f.read())
        if lo <= len(df) <= hi:
            print(f"  constituents: {len(df)} from LOCAL FALLBACK {lf} (may be stale)")
            return df
    raise RuntimeError("No valid constituent list available")


# ---------------------------------------------------------------- prices
def download_prices(symbols, chunk=80):
    import yfinance as yf
    cframes, vframes = [], []
    for i in range(0, len(symbols), chunk):
        part = symbols[i:i + chunk]
        tickers = [s + ".NS" for s in part]
        for attempt in range(3):
            try:
                d = yf.download(tickers, period="2y", interval="1d", auto_adjust=True,
                                progress=False, threads=True)
                close = d["Close"]
                vol = d["Volume"] if "Volume" in d else pd.DataFrame(index=close.index)
                for f in (close, vol):
                    if isinstance(f, pd.Series):
                        f = f.to_frame(tickers[0])
                close = close.to_frame(tickers[0]) if isinstance(close, pd.Series) else close
                vol = vol.to_frame(tickers[0]) if isinstance(vol, pd.Series) else vol
                close.columns = [c.replace(".NS", "") for c in close.columns]
                vol.columns = [c.replace(".NS", "") for c in vol.columns]
                cframes.append(close)
                vframes.append(vol)
                break
            except Exception as e:
                print(f"  chunk {i} attempt {attempt + 1}: {e}")
                time.sleep(5 * (attempt + 1))
        time.sleep(2)
    if not cframes:
        raise RuntimeError("No price data downloaded")
    closes = pd.concat(cframes, axis=1)
    closes = closes.loc[:, ~closes.columns.duplicated()].sort_index()
    volumes = pd.concat(vframes, axis=1)
    volumes = volumes.loc[:, ~volumes.columns.duplicated()].sort_index()
    return closes, volumes


def fetch_benchmark(name):
    """Latest index level, stored so the app can compare you with the index. Best-effort."""
    import yfinance as yf
    tickers = {"midcap150": ["NIFTYMIDCAP150.NS", "^NSEMDCP50"],
               "smallcap250": ["NIFTYSMLCAP250.NS", "^CNXSC"],
               "microcap250": ["NIFTYMICROCAP250.NS", "NIFTY_MICROCAP250.NS"]}.get(name, [])
    for t in tickers:
        try:
            h = yf.Ticker(t).history(period="10d")["Close"].dropna()
            if len(h):
                print(f"  benchmark {t}: {h.iloc[-1]:.2f}")
                return {"ticker": t, "price": float(h.iloc[-1])}
        except Exception as e:
            print(f"  benchmark {t}: {e}")
    print("  benchmark: not available")
    return None


def nifty_rows(close):
    """Daily Nifty 50 closes as database rows (pure function, easy to test)."""
    rows = []
    for ts, v in close.dropna().items():
        rows.append(dict(symbol="NIFTY50", price_date=ts.strftime("%Y-%m-%d"), close=float(v)))
    return rows


def fetch_nifty_history():
    """About 2 years of daily Nifty 50 closes, so the app can compare your buys with the index."""
    import yfinance as yf
    h = yf.Ticker("^NSEI").history(period="2y")["Close"].dropna()
    return nifty_rows(h)


# ---------------------------------------------------------------- metrics
def compute_metrics(closes, today=None, volumes=None):
    today = pd.Timestamp(today or dt.date.today())
    rows, excluded = [], []
    for sym in closes.columns:
        s = closes[sym].dropna()
        if len(s) < LOOKBACK_1Y + 1:
            excluded.append((sym, f"only {len(s)} days of history"))
            continue
        if (today - s.index[-1]).days > 7:
            excluded.append((sym, f"stale, last price {s.index[-1].date()}"))
            continue
        r = s.pct_change().dropna()
        r1, r6 = r.iloc[-LOOKBACK_1Y:], r.iloc[-LOOKBACK_6M:]
        sd1, sd6 = r1.std(), r6.std()
        if not sd1 or not sd6 or np.isnan(sd1) or np.isnan(sd6):
            excluded.append((sym, "zero/NaN volatility"))
            continue
        ret1 = s.iloc[-1] / s.iloc[-1 - LOOKBACK_1Y] - 1
        ret6 = s.iloc[-1] / s.iloc[-1 - LOOKBACK_6M] - 1
        traded = None
        if volumes is not None and sym in volumes.columns:
            tv = (s * volumes[sym].reindex(s.index)).iloc[-LIQ_DAYS:].median() / 1e7
            if tv == tv:
                traded = float(tv)
        flags = []
        if (r1.abs() > BIG_MOVE).any():
            flags.append("BIG_MOVE")
        if traded is not None:
            if traded < VERY_LOW_LIQ_CR:
                flags.append("VLOW_LIQ")
            elif traded < LOW_LIQ_CR:
                flags.append("LOW_LIQ")
        ar = r.iloc[-30:].abs()
        if ((ar >= CIRCUIT_BAND[0]) & (ar <= CIRCUIT_BAND[1])).sum() >= CIRCUIT_MIN_DAYS:
            flags.append("CIRCUIT")
        flag = ",".join(flags) or None
        rows.append(dict(symbol=sym, ret_1y=ret1, ret_6m=ret6, ratio_1y=ret1 / sd1,
                         ratio_6m=ret6 / sd6, last_price=float(s.iloc[-1]),
                         last_date=str(s.index[-1].date()), flag=flag, traded_value_cr=traded))
    return pd.DataFrame(rows), excluded


def zscore(x):
    x = pd.Series(x, dtype=float)
    sd = x.std(ddof=0)
    return (x - x.mean()) / sd if sd else x * 0.0


def rank_universe(metrics, constituents):
    m = metrics.merge(constituents, on="symbol", how="left").copy()
    m["z_1y"] = zscore(m["ratio_1y"]).values
    m["z_6m"] = zscore(m["ratio_6m"]).values
    m["z_avg"] = (m["z_1y"] + m["z_6m"]) / 2
    m = m.sort_values("z_avg", ascending=False).reset_index(drop=True)
    m["rank"] = np.arange(1, len(m) + 1)
    return m


# ---------------------------------------------------------------- schedule
def rebalance_window(schedule, run_date, extra=()):
    """Return the rebalance date this run is meant to prepare (run on Sunday for Monday),
    or None. weekly: always. fortnightly: only if the 1st/16th falls in run_date+1..+7.
    monthly: only if the 1st falls in run_date+1..+7. extra: one-off dates (e.g. a start date)."""
    if schedule == "weekly":
        return run_date + dt.timedelta(days=1)
    days = (1, 16) if schedule == "fortnightly" else (1,)
    for k in range(1, 8):
        d = run_date + dt.timedelta(days=k)
        if d.day in days or d in tuple(extra):
            return d
    return None


# ---------------------------------------------------------------- portfolio rules
def update_portfolio(ranked, prev_holdings, size, buffer):
    rank_of = dict(zip(ranked["symbol"], ranked["rank"]))
    actions = {}
    if not prev_holdings:
        new = list(ranked["symbol"].iloc[:size])
        for s in new:
            actions[s] = "BUY"
        return new, actions, []
    keep, gone = [], []
    for s in prev_holdings:
        r = rank_of.get(s)
        if r is not None and r <= buffer:
            keep.append(s)
            actions[s] = "HOLD" if r <= size else "HOLD (buffer)"
        else:
            gone.append(s)
            actions[s] = "SELL"
    vacancies = size - len(keep)
    new = list(keep)
    for s in ranked["symbol"]:
        if vacancies <= 0:
            break
        if s not in keep:
            new.append(s)
            actions[s] = "BUY"
            vacancies -= 1
    for s in ranked["symbol"]:
        if s not in actions and rank_of[s] <= size:
            actions[s] = "WAIT (no vacancy)"
    return new, actions, gone


# ---------------------------------------------------------------- supabase
class Supabase:
    def __init__(self, url, key):
        url = "".join(url.split()).rstrip("/")
        if url.endswith("/rest/v1"):
            url = url[: -len("/rest/v1")]
        key = "".join(key.split())
        self.base = url + "/rest/v1"
        self.h = {"apikey": key, "Content-Type": "application/json"}
        if not key.startswith("sb_"):  # legacy JWT keys also go in Authorization
            self.h["Authorization"] = f"Bearer {key}"

    def get_holdings(self, universe):
        r = requests.get(f"{self.base}/momentum_state", headers=self.h,
                         params={"universe": f"eq.{universe}", "select": "holdings"}, timeout=30)
        if not r.ok:
            raise RuntimeError(f"Supabase {r.status_code}: {r.text[:300]}")
        j = r.json()
        return j[0]["holdings"] if j else []

    def select(self, table, params):
        r = requests.get(f"{self.base}/{table}", headers=self.h, params=params, timeout=30)
        if not r.ok:
            raise RuntimeError(f"Supabase {r.status_code}: {r.text[:300]}")
        return r.json()

    def upsert(self, table, rows, conflict):
        if not rows:
            return
        h = dict(self.h, Prefer="resolution=merge-duplicates")
        for i in range(0, len(rows), 200):
            r = requests.post(f"{self.base}/{table}", headers=h, params={"on_conflict": conflict},
                              data=json.dumps(rows[i:i + 200]), timeout=60)
            if not r.ok:
                raise RuntimeError(f"{table} upsert failed: {r.status_code} {r.text[:300]}")


def clean(v):
    if isinstance(v, (np.floating, float)):
        return None if np.isnan(v) else float(v)
    if isinstance(v, np.integer):
        return int(v)
    if v is None or (isinstance(v, float) and np.isnan(v)):
        return None
    return v


# ---------------------------------------------------------------- run
def run_original_rules(name, cfg, ranked, run_date, db, main_prev):
    """Track the ORIGINAL rules as a shadow portfolio (never traded; only for comparison).
    Stored as momentum_state[<name>_orig] with its trades in momentum_shadow_trades.
    Best-effort: a failure here never fails the real run."""
    o = cfg.get("orig")
    if not o or not db:
        return
    key = f"{name}_orig"
    try:
        prev = db.get_holdings(key)
        info = dict(ranked.set_index("symbol")[["name", "rank", "last_price"]].to_dict("index"))
        if not prev and main_prev:
            # first time: both portfolios held the same stocks, so start the shadow from the real one
            buys = db.select("momentum_ranks", {"universe": f"eq.{name}", "action": "eq.BUY",
                                                "select": "run_date,symbol,name,rank,last_price",
                                                "order": "run_date.asc", "limit": "1000"})
            last = {}
            for b in buys:
                last[b["symbol"]] = b
            seed = [dict(universe=name, action="BUY", **{k: last[s].get(k) for k in
                    ("run_date", "symbol", "name", "rank", "last_price")}) for s in main_prev if s in last]
            db.upsert("momentum_shadow_trades", seed, "run_date,universe,symbol")
            db.upsert("momentum_state", [dict(universe=key, holdings=list(main_prev),
                      updated_at=dt.datetime.utcnow().isoformat())], "universe")
            prev = list(main_prev)
            print(f"  [original rules] started from the current {len(prev)} holdings")
        due = rebalance_window(o["schedule"], run_date)
        if due is None:
            print("  [original rules] no rebalance this run")
            return
        new, actions, gone = update_portfolio(ranked, prev, cfg["portfolio_size"], o["buffer_size"])
        trades = []
        for s, a in actions.items():
            if a == "BUY":
                trades.append(dict(run_date=str(run_date), universe=name, symbol=s, action="BUY",
                                   name=clean(info[s]["name"]), rank=clean(info[s]["rank"]),
                                   last_price=clean(info[s]["last_price"])))
        for s in gone:
            i = info.get(s)
            trades.append(dict(run_date=str(run_date), universe=name, symbol=s, action="SELL",
                               name=clean(i["name"]) if i else "", rank=clean(i["rank"]) if i else None,
                               last_price=clean(i["last_price"]) if i else None))
        db.upsert("momentum_shadow_trades", trades, "run_date,universe,symbol")
        db.upsert("momentum_state", [dict(universe=key, holdings=new,
                  updated_at=dt.datetime.utcnow().isoformat())], "universe")
        print(f"  [original rules] BUY {[t['symbol'] for t in trades if t['action']=='BUY']} "
              f"SELL {gone}")
    except Exception as e:  # noqa: BLE001
        print(f"  [original rules] skipped: {e}")


def run_universe(name, cfg, run_date, db):
    print(f"\n=== {name} ===")
    cons = fetch_constituents(cfg)
    closes, volumes = download_prices(list(cons["symbol"]))
    metrics, excluded = compute_metrics(closes, run_date, volumes)
    if len(metrics) < cfg.get("min_ranked_frac", 0.85) * len(cons):
        raise RuntimeError(f"Only {len(metrics)}/{len(cons)} ranked - aborting (data problem)")
    ranked = rank_universe(metrics, cons)
    print(f"  ranked {len(ranked)}/{len(cons)}; excluded {len(excluded)}")
    for s, why in excluded[:15]:
        print(f"    excluded {s}: {why}")

    bench = fetch_benchmark(name)
    due = rebalance_window(cfg["schedule"], run_date, cfg.get("extra_dates", ()))
    prev = db.get_holdings(name) if db else []
    new, actions, gone = update_portfolio(ranked, prev, cfg["portfolio_size"], cfg["buffer_size"])
    ranked["action"] = ranked["symbol"].map(actions)

    outdir = os.path.join(HERE, "output")
    os.makedirs(outdir, exist_ok=True)
    ranked.to_csv(os.path.join(outdir, f"{name}_{run_date}.csv"), index=False)

    print("  Top 25:")
    print(ranked.head(25)[["rank", "symbol", "z_avg", "ret_1y", "ret_6m", "action", "flag"]]
          .to_string(index=False, float_format=lambda x: f"{x:.3f}"))
    print("  BUY :", [s for s, a in actions.items() if a == "BUY"])
    print("  SELL:", gone)
    fl = ranked[ranked["flag"].notna()]
    print(f"  Warnings on {len(fl)} stocks (notes only, ranking unchanged). Within top {cfg['buffer_size'] + 5}:")
    for r in fl[fl["rank"] <= cfg["buffer_size"] + 5].itertuples():
        print(f"    #{r.rank} {r.symbol}: {r.flag}  (traded ~Rs {r.traded_value_cr or 0:.2f} cr/day)")
    print(f"  rebalance due: {due}")

    if db:
        apply = due is not None
        # A second run on the same date must not wipe that day's trades: the rerun sees the already
        # updated holdings, so it would overwrite BUY/SELL with HOLD. Keep what was recorded earlier.
        kept, kept_sells, was_applied = {}, [], False
        try:
            for r in db.select("momentum_ranks", {"universe": f"eq.{name}", "run_date": f"eq.{run_date}",
                                                  "action": "in.(BUY,SELL)", "select": "symbol,action"}):
                kept[r["symbol"]] = r["action"]
            for r in db.select("momentum_runs", {"universe": f"eq.{name}", "run_date": f"eq.{run_date}",
                                                 "select": "notes,rebalance_applied"}):
                kept_sells = list((r.get("notes") or {}).get("sells") or [])
                was_applied = bool(r.get("rebalance_applied"))
        except Exception as e:  # noqa: BLE001
            print(f"  (could not read earlier run of the day: {e})")
        if kept:
            print(f"  re-run on the same date: keeping earlier trades {sorted(kept.items())}")
        rows = [{k: clean(v) for k, v in dict(
            run_date=str(run_date), universe=name, symbol=r.symbol, name=r.name, industry=r.industry,
            rank=r.rank, ret_1y=r.ret_1y, ret_6m=r.ret_6m, ratio_1y=r.ratio_1y, ratio_6m=r.ratio_6m,
            z_1y=r.z_1y, z_6m=r.z_6m, z_avg=r.z_avg, last_price=r.last_price,
            traded_value_cr=r.traded_value_cr,
            action=kept.get(r.symbol) or (r.action if apply else None), flag=r.flag).items()}
            for r in ranked.itertuples()]
        db.upsert("momentum_ranks", rows, "run_date,universe,symbol")
        db.upsert("momentum_runs", [dict(
            run_date=str(run_date), universe=name, as_of=str(ranked["last_date"].max()),
            n_constituents=len(cons), n_ranked=len(ranked), rebalance_applied=apply or was_applied,
            notes=dict(excluded=[f"{s}: {w}" for s, w in excluded], sells=sorted(set(gone) | set(kept_sells)),
                       benchmark=bench))], "run_date,universe")
        if apply:
            db.upsert("momentum_state", [dict(universe=name, holdings=new,
                      updated_at=dt.datetime.utcnow().isoformat())], "universe")
        # the original-rules comparison portfolio sees the SAME ranking, with its own buffer and schedule;
        # on its first run it is seeded from the holdings the real portfolio held BEFORE this run
        run_original_rules(name, cfg, ranked, run_date, db, prev if prev else [])


def main():
    run_date = dt.datetime.now(ZoneInfo("Asia/Kolkata")).date()
    url, key = os.environ.get("SUPABASE_URL"), os.environ.get("SUPABASE_SERVICE_KEY")
    db = Supabase(url, key) if url and key else None
    print(f"Run date {run_date} | {'LIVE (Supabase)' if db else 'DRY RUN (no Supabase)'}")
    failed = False
    for name, cfg in UNIVERSES.items():
        try:
            run_universe(name, cfg, run_date, db)
        except Exception as e:
            if cfg.get("optional"):
                print(f"!! {name} (paper test) failed, run continues: {e}")
            else:
                failed = True
                print(f"!! {name} failed: {e}")
    if db:  # best effort: never fails the run
        try:
            rows = fetch_nifty_history()
            db.upsert("index_prices", rows, "symbol,price_date")
            print(f"Nifty 50 history saved: {len(rows)} days")
        except Exception as e:
            print(f"Nifty 50 history skipped: {e}")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
