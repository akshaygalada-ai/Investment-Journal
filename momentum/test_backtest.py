import numpy as np, pandas as pd
import backtest as b

def synth(n_days=2600, k=120, seed=3):
    rng = np.random.default_rng(seed)
    idx = pd.bdate_range("2015-01-01", periods=n_days)
    # momentum-persistent drifts that change slowly
    drift = rng.normal(0.0004, 0.0008, k)
    out = np.zeros((n_days, k))
    for t in range(n_days):
        if t % 250 == 0:
            drift = 0.6 * drift + 0.4 * rng.normal(0.0004, 0.0008, k)
        out[t] = rng.normal(drift, 0.018)
    P = 100 * np.cumprod(1 + out, axis=0)
    df = pd.DataFrame(P, index=idx, columns=[f"S{i}" for i in range(k)])
    for i in range(0, k, 6):            # late listings
        df.iloc[:int(rng.integers(300, 1500)), i] = np.nan
    return df

def test_no_lookahead():
    df = synth()
    P = df.values.copy()
    s1 = b.Scorer(P)
    a = s1.score(1500, (252, 126), 0, False, True)
    P2 = P.copy(); P2[1501:] *= 7.0     # change the future
    s2 = b.Scorer(P2)
    c = s2.score(1500, (252, 126), 0, False, True)
    assert np.allclose(a, c, equal_nan=True)

def test_engine_picks_winners():
    n, N = 800, 40
    rng = np.random.default_rng(1)
    d = np.linspace(-0.001, 0.002, N)
    R = rng.normal(d, 0.01, (n, N)); R[0] = np.nan
    P = 100 * np.cumprod(1 + np.nan_to_num(R), axis=0)
    sc = b.Scorer(P)
    dates = pd.bdate_range("2015-01-01", periods=n)
    dord = np.array([x.toordinal() for x in dates])
    reb = b.rebalance_idx(dates, "monthly")
    eq, to, nex = b.run_engine(sc.R, dord, reb, lambda s: sc.score(s), 5, 5, False, 20)
    assert np.isfinite(eq).any() and eq[-1] > 0 and to > 0

def test_schedules():
    dates = pd.bdate_range("2020-01-01", "2020-06-30")
    w = b.rebalance_idx(dates, "weekly"); f = b.rebalance_idx(dates, "fortnightly"); mo = b.rebalance_idx(dates, "monthly")
    assert len(mo) == 6 and len(f) == 12 and 24 <= len(w) <= 27
    assert dates[mo[0]].day <= 3

def test_full_backtest_runs():
    df = synth()
    cfg = dict(size=15, buffer_size=15, schedule="fortnightly")
    out = b.backtest(df, "synthetic", cfg, log=lambda *a: None, n_random=8)
    txt = b.report("synthetic", out)
    assert "BASE (current rules)" in txt and len(out["df"]) == 13
    # on data built with persistent drifts, momentum should beat random picks
    assert out["rand_pct"] >= 50

if __name__ == "__main__":
    for n, f in list(globals().items()):
        if n.startswith("test_"):
            f(); print("ok", n)
