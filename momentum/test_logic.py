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


if __name__ == "__main__":
    for n, f in list(globals().items()):
        if n.startswith("test_"):
            f()
            print("ok", n)
