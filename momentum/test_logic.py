import datetime as dt
import numpy as np
import pandas as pd
import momentum as m


def make_closes(n=300, k=40, seed=1):
    rng = np.random.default_rng(seed)
    idx = pd.bdate_range(end=dt.date.today(), periods=n)
    drift = np.linspace(-0.001, 0.003, k)
    data = {f"S{i}": 100 * np.cumprod(1 + rng.normal(drift[i], 0.015, n)) for i in range(k)}
    return pd.DataFrame(data, index=idx)


def test_zscore():
    z = m.zscore([1, 2, 3, 4, 5])
    assert abs(z.mean()) < 1e-9 and abs(z.std(ddof=0) - 1) < 1e-9


def test_ranking_and_exclusion():
    c = make_closes()
    c["SHORT"] = np.where(np.arange(len(c)) < 100, np.nan, 50.0 + np.arange(len(c)) * 0.01)
    met, exc = m.compute_metrics(c, dt.date.today())
    assert "SHORT" not in set(met["symbol"]) and any(s == "SHORT" for s, _ in exc)
    cons = pd.DataFrame({"symbol": met["symbol"], "name": met["symbol"], "industry": "x"})
    r = m.rank_universe(met, cons)
    assert r["rank"].tolist() == list(range(1, len(r) + 1))
    assert r["z_avg"].is_monotonic_decreasing
    assert r.iloc[0]["symbol"] in ("S39", "S38", "S37", "S36", "S35")


def _ranked(order):
    return pd.DataFrame({"symbol": order, "rank": range(1, len(order) + 1)})


def test_first_run_seeds_top_n():
    new, act, gone = m.update_portfolio(_ranked(list("ABCDEFGH")), [], 3, 5)
    assert new == list("ABC") and gone == []


def test_smallcap_buffer_and_vacancy():
    order = list("ABCDEFGHIJ")
    prev = ["A", "B", "G"]          # size 3, buffer 5; G is rank 7 -> sold
    new, act, gone = m.update_portfolio(_ranked(order), prev, 3, 5)
    assert gone == ["G"] and act["G"] == "SELL"
    assert set(new) == {"A", "B", "C"} and act["C"] == "BUY"


def test_buffer_hold():
    order = list("ABCDEFGH")
    prev = ["A", "B", "E"]          # E rank 5 within buffer 5, outside size 3 -> hold
    new, act, gone = m.update_portfolio(_ranked(order), prev, 3, 5)
    assert gone == [] and act["E"] == "HOLD (buffer)" and set(new) == set(prev)


def test_midcap_no_buffer():
    order = list("ABCDEFGH")
    prev = ["A", "B", "E"]          # size=buffer=3 -> E sold, C bought
    new, act, gone = m.update_portfolio(_ranked(order), prev, 3, 3)
    assert gone == ["E"] and "C" in new


def test_rebalance_window():
    d = dt.date
    assert m.rebalance_window("weekly", d(2026, 12, 6)) == d(2026, 12, 7)
    assert m.rebalance_window("fortnightly", d(2026, 11, 29)) == d(2026, 12, 1)
    assert m.rebalance_window("fortnightly", d(2026, 12, 6)) is None
    assert m.rebalance_window("fortnightly", d(2026, 12, 13)) == d(2026, 12, 16)
    assert m.rebalance_window("monthly", d(2026, 12, 13)) is None
    assert m.rebalance_window("monthly", d(2026, 12, 27)) == d(2027, 1, 1)
    assert m.rebalance_window("monthly", d(2027, 1, 31)) == d(2027, 2, 1)


def test_warning_flags_do_not_change_rank():
    c = make_closes()
    vol_hi = pd.DataFrame(5_000_000, index=c.index, columns=c.columns)
    vol_lo = vol_hi.copy()
    vol_lo["S39"] = 100  # tiny volume on the best stock
    base, _ = m.compute_metrics(c, dt.date.today())
    withv, _ = m.compute_metrics(c, dt.date.today(), vol_lo)
    cons = pd.DataFrame({"symbol": base["symbol"], "name": base["symbol"], "industry": "x"})
    r1 = m.rank_universe(base, cons)["symbol"].tolist()
    r2 = m.rank_universe(withv, cons)["symbol"].tolist()
    assert r1 == r2  # ranking identical with or without liquidity data
    f = withv.set_index("symbol")["flag"]
    assert "VLOW_LIQ" in str(f["S39"]) and "LOW_LIQ" not in str(f["S0"])


def test_circuit_flag():
    c = make_closes()
    p = c["S5"].copy()
    for k in (-3, -6, -9):  # three exactly +5% days recently
        p.iloc[k:] = p.iloc[k:] * 1.0
        p.iloc[k] = p.iloc[k - 1] * 1.05
    c["S5"] = p
    met, _ = m.compute_metrics(c, dt.date.today())
    assert "CIRCUIT" in str(met.set_index("symbol").loc["S5", "flag"])


def test_real_settings():
    assert m.UNIVERSES["midcap150"]["buffer_size"] == 22 and m.UNIVERSES["midcap150"]["schedule"] == "monthly"
    assert m.UNIVERSES["smallcap250"]["buffer_size"] == 30 and m.UNIVERSES["smallcap250"]["portfolio_size"] == 20


def test_waits_for_vacancy_inside_buffer():
    """Hold a stock until it falls below the buffer; a better new stock waits until a slot frees up."""
    order = [f"S{i}" for i in range(1, 41)]
    prev = [f"S{i}" for i in range(1, 20)] + ["S28"]       # S28 is rank 28, inside a buffer of 30
    new, act, gone = m.update_portfolio(_ranked(order), prev, 20, 30)
    assert gone == [] and "S28" in new and act["S20"].startswith("WAIT")
    prev2 = [f"S{i}" for i in range(1, 20)] + ["S31"]      # S31 is below the buffer -> sold, S20 bought
    new2, act2, gone2 = m.update_portfolio(_ranked(order), prev2, 20, 30)
    assert gone2 == ["S31"] and "S20" in new2 and act2["S20"] == "BUY"


def test_full_run_with_fakes():
    """Runs run_universe end to end with fake downloads and a fake database."""
    import io, contextlib
    c = make_closes(n=300, k=60)
    vol = pd.DataFrame(5_000_000, index=c.index, columns=c.columns)
    cons = pd.DataFrame({"symbol": list(c.columns), "name": list(c.columns), "industry": "x"})

    class FakeDB:
        def __init__(self): self.tables = {}
        def get_holdings(self, u): return []
        def upsert(self, table, rows, conflict): self.tables.setdefault(table, []).extend(rows)

    orig = (m.fetch_constituents, m.download_prices, m.fetch_benchmark)
    m.fetch_constituents = lambda cfg: cons
    m.download_prices = lambda syms: (c, vol)
    m.fetch_benchmark = lambda name: {"ticker": "X", "price": 123.0}
    try:
        db = FakeDB()
        cfg = dict(m.UNIVERSES["smallcap250"], count_range=(1, 999))
        with contextlib.redirect_stdout(io.StringIO()):
            m.run_universe("smallcap250", cfg, dt.date.today(), db)
    finally:
        m.fetch_constituents, m.download_prices, m.fetch_benchmark = orig
    assert len(db.tables["momentum_ranks"]) == 60
    assert db.tables["momentum_runs"][0]["notes"]["benchmark"]["price"] == 123.0
    assert len(db.tables["momentum_state"][0]["holdings"]) == 20
    assert "traded_value_cr" in db.tables["momentum_ranks"][0]


def test_same_day_rerun_keeps_trades():
    """Running the job twice on one date must not erase that day's BUY/SELL records."""
    import io, contextlib
    c = make_closes(n=300, k=60)
    vol = pd.DataFrame(5_000_000, index=c.index, columns=c.columns)
    cons = pd.DataFrame({"symbol": list(c.columns), "name": list(c.columns), "industry": "x"})

    class DB:
        def __init__(self): self.ranks = {}; self.runs = {}; self.state = {}
        def get_holdings(self, u): return self.state.get(u, [])
        def select(self, table, p):
            if table == "momentum_ranks":
                return [dict(symbol=k[2], action=v["action"]) for k, v in self.ranks.items()
                        if k[1] == p["universe"][3:] and k[0] == p["run_date"][3:] and v["action"] in ("BUY", "SELL")]
            if table == "momentum_runs":
                return [v for k, v in self.runs.items() if k == (p["run_date"][3:], p["universe"][3:])]
            return []
        def upsert(self, table, rows, conflict):
            for r in rows:
                if table == "momentum_ranks": self.ranks[(r["run_date"], r["universe"], r["symbol"])] = r
                elif table == "momentum_runs": self.runs[(r["run_date"], r["universe"])] = r
                elif table == "momentum_state": self.state[r["universe"]] = r["holdings"]

    orig = (m.fetch_constituents, m.download_prices, m.fetch_benchmark)
    m.fetch_constituents = lambda cfg: cons
    m.download_prices = lambda syms: (c, vol)
    m.fetch_benchmark = lambda name: {"ticker": "X", "price": 1.0}
    try:
        db = DB()
        cfg = dict(m.UNIVERSES["smallcap250"], count_range=(1, 999), orig=None)
        day = dt.date(2026, 12, 13)
        with contextlib.redirect_stdout(io.StringIO()):
            m.run_universe("smallcap250", cfg, day, db)           # first run: seeds 20 BUYs
            first = {k[2] for k, v in db.ranks.items() if v["action"] == "BUY"}
            assert len(first) == 20
            m.run_universe("smallcap250", cfg, day, db)           # same-day rerun: holdings already set
    finally:
        m.fetch_constituents, m.download_prices, m.fetch_benchmark = orig
    after = {k[2] for k, v in db.ranks.items() if v["action"] == "BUY"}
    assert after == first, "rerun erased the day's BUY records"
    assert db.runs[("2026-12-13", "smallcap250")]["rebalance_applied"] is True


def test_microcap_paper_universe():
    import io, contextlib
    cfg = m.UNIVERSES["microcap250"]
    assert cfg["portfolio_size"] == 25 and cfg["buffer_size"] == 30 and cfg["schedule"] == "weekly"
    assert cfg["paper"] and cfg["optional"] and cfg["orig"] is None
    assert m.rebalance_window(cfg["schedule"], dt.date(2026, 12, 13)) == dt.date(2026, 12, 14)
    # 100 index members but only 70 with usable prices: fine for microcap (needs 60%), aborts at the 85% default
    c = make_closes(n=300, k=70)
    vol = pd.DataFrame(5_000_000, index=c.index, columns=c.columns)
    names = list(c.columns) + [f"GONE{i}" for i in range(30)]
    cons = pd.DataFrame({"symbol": names, "name": names, "industry": "x"})
    orig = (m.fetch_constituents, m.download_prices, m.fetch_benchmark)
    m.fetch_constituents = lambda cf: cons
    m.download_prices = lambda syms: (c, vol)
    m.fetch_benchmark = lambda name: None
    try:
        with contextlib.redirect_stdout(io.StringIO()):
            m.run_universe("microcap250", dict(cfg), dt.date(2026, 12, 14), None)      # passes
            try:
                m.run_universe("smallcap250", dict(m.UNIVERSES["smallcap250"], count_range=(1, 999)),
                               dt.date(2026, 12, 14), None)
                raise AssertionError("default 85% rule should have aborted")
            except RuntimeError as e:
                assert "aborting" in str(e)
    finally:
        m.fetch_constituents, m.download_prices, m.fetch_benchmark = orig


def test_extra_start_date_and_orig_config():
    cfg = m.UNIVERSES["midcap150"]
    d = dt.date(2026, 12, 13)                                   # Sunday before Monday 14 Dec
    assert m.rebalance_window("monthly", d) is None
    assert m.rebalance_window("monthly", d, cfg["extra_dates"]) == dt.date(2026, 12, 14)
    assert m.rebalance_window("monthly", dt.date(2026, 12, 20), cfg["extra_dates"]) is None
    assert m.rebalance_window("monthly", dt.date(2026, 12, 27), cfg["extra_dates"]) == dt.date(2027, 1, 1)
    assert cfg["orig"] == dict(buffer_size=15, schedule="fortnightly")
    assert m.UNIVERSES["smallcap250"]["orig"] == dict(buffer_size=25, schedule="weekly")


def test_original_rules_shadow():
    """Shadow portfolio: seeded from the real holdings, then follows buffer 25 while the real one follows 30."""
    import io, contextlib
    order = [f"S{i}" for i in range(1, 41)]
    ranked = _ranked(order)
    ranked["name"] = ranked["symbol"]; ranked["last_price"] = 100.0
    held = [f"S{i}" for i in range(1, 20)] + ["S28"]            # S28: inside 30, outside 25

    class DB:
        def __init__(self): self.t = {}; self.state = {}
        def get_holdings(self, u): return self.state.get(u, [])
        def select(self, table, p):
            return [dict(run_date="2026-12-01", symbol=s, name=s, rank=i + 1, last_price=90.0)
                    for i, s in enumerate(held)]
        def upsert(self, table, rows, conf):
            if table == "momentum_state":
                for r in rows: self.state[r["universe"]] = r["holdings"]
            else:
                self.t.setdefault(table, []).extend(rows)

    db = DB()
    cfg = dict(m.UNIVERSES["smallcap250"])
    with contextlib.redirect_stdout(io.StringIO()):
        m.run_original_rules("smallcap250", cfg, ranked, dt.date(2026, 12, 13), db, held)
    tr = db.t["momentum_shadow_trades"]
    seed = [r for r in tr if r["run_date"] == "2026-12-01"]
    assert len(seed) == 20 and seed[0]["last_price"] == 90.0     # entries copied from the real portfolio
    sells = [r["symbol"] for r in tr if r["action"] == "SELL"]
    buys = [r["symbol"] for r in tr if r["action"] == "BUY" and r["run_date"] == "2026-12-13"]
    assert sells == ["S28"] and buys == ["S20"]                  # original rules sell S28 (rank 28 > 25)
    assert "S28" not in db.state["smallcap250_orig"] and "S20" in db.state["smallcap250_orig"]
    # a failure in the shadow must never break the real run
    class Bad(DB):
        def get_holdings(self, u): raise RuntimeError("boom")
    with contextlib.redirect_stdout(io.StringIO()):
        m.run_original_rules("smallcap250", cfg, ranked, dt.date(2026, 12, 13), Bad(), held)


def test_nifty_rows():
    s = pd.Series([100.0, np.nan, 102.5], index=pd.to_datetime(["2026-12-03", "2026-12-04", "2026-12-07"]))
    rows = m.nifty_rows(s)
    assert rows == [dict(symbol="NIFTY50", price_date="2026-12-03", close=100.0),
                    dict(symbol="NIFTY50", price_date="2026-12-07", close=102.5)]


if __name__ == "__main__":
    for n, f in list(globals().items()):
        if n.startswith("test_"):
            f()
            print("ok", n)
