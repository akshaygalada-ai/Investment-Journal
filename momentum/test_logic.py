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
