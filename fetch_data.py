"""
Natural Gas Shock Monitor: data pipeline
========================================
Builds natgas_data.json from Yahoo Finance daily closes (NG=F, ^GSPC):
    pip install -r requirements.txt && python fetch_data.py

The hypothesis: in the days and weeks before the S&P 500 starts a major decline
(a fall of 15% or more), natural gas spikes: a sharp burst up, wherever it lands
in that window, not the net change over it. A spike is the largest 5-day gas
gain inside the window. Tested two ways:
  1. Backward: date every major decline since 2001 and look for spikes in the
     week to two months before each peak, against all days.
  2. Forward: on every day, bucket the biggest spike of the past month and see
     how often a 15%+ S&P fall followed within 6 months. Only this view is
     usable in real time, because peaks are only known in hindsight.

Design rules
  * Roll-adjusted. NG=F is an unadjusted front-month series, so the day it
    switches contract shows the curve spread as a fake price move. Those daily
    returns are dropped.
  * Fixed thresholds (a spike is +10% in 5 days; buckets 5/10/15/20%), set as
    round numbers, so no full-sample quantiles leak into the forward test.
  * Always against a baseline: every number sits next to the same number for
    all days.
  * p-values from circular shifts of the event dates, which keep clustering and
    the overlap of forward windows intact; correlations use permutation tests.
"""

import json
from datetime import datetime, timezone

import numpy as np
import pandas as pd

BURST = 5                     # trading days in a spike
SPIKE = 10.0                  # % gain in BURST days that counts as a spike
LOOKBACKS = {"1w": 5, "2w": 10, "1m": 21, "2m": 42}
RUNUP = 21                    # headline window before a peak (one month)
FWD = 126                     # forward window for the real-time test (six months)
CORRECTION = -15.0            # % S&P fall from a closing high that counts as a major decline
REBOUND = 25.0                # % rally off a correction low that starts a new cycle
BUCKETS = [5, 10, 15, 20]     # biggest spike of the past month, % edges
START = 126                   # trading days of history before the sample starts
WINDOW = (-63, 21)            # per-crash chart: days before peak, days after trough
NGVIX_WIN = 21                # lookback window (trading days) for NG-VIX & co-movement
CORR_WIN = 63                 # rolling correlation window (quarter)
NG_SCALE = 15.0               # fixed 21-day NG1 normalization scale (%)
SPY_SCALE = 5.0               # fixed 21-day SPY normalization scale (%)
W_VOL = 0.35                  # NG1 annualized 21d volatility weight onto VIX scale
W_DIV = 3.5                   # stagflation divergence weight: max(0, z_NG - z_SPY)
W_FLUSH = 4.5                 # synchronized capitulation weight: max(0, -z_NG) * max(0, -z_SPY)
STRONG_SPY = 3.0              # |SPY 21d return| threshold (%) for strong-move quadrants
STRONG_NG = 10.0              # |NG1 21d return| threshold (%) for strong-move quadrants
VIX_BUCKETS = [15, 20, 25, 30]
HIGH_NGVIX = 25.0
OUT = "natgas_data.json"


# ── Fetch ────────────────────────────────────────────────────────────────────

def closes(ticker, auto_adjust=False):
    import yfinance as yf
    df = yf.download(ticker, period="max", auto_adjust=auto_adjust, progress=False)
    s = df["Close"]
    if isinstance(s, pd.DataFrame):
        s = s.iloc[:, 0]
    s = s.dropna()
    if len(s) < 1000:
        raise SystemExit(f"{ticker}: only {len(s)} rows from Yahoo, refusing to overwrite {OUT}")
    s.index = pd.to_datetime(s.index).tz_localize(None).normalize()
    return s


# ── Helpers ──────────────────────────────────────────────────────────────────


def roll_days(index):
    """Days whose return mixes two contracts: the second-to-last trading day of
    each month, the first day NG=F quotes the next contract (the old one expires
    on the third-to-last business day)."""
    s = pd.Series(index, index=index)
    days = set(s.groupby([index.year, index.month]).nth(-2))
    # shortcut: the current month is identified from the trading days seen so far,
    # so its roll day can be mislabelled until the month ends; the next run fixes it.
    last = index[-1]
    days -= {d for d in days if (d.year, d.month) == (last.year, last.month)}
    month = pd.bdate_range(last.replace(day=1), last + pd.offsets.MonthEnd(0))
    if len(month) >= 2 and month[-2] <= last:
        days.add(month[-2])
    return index.isin(list(days))


def shift_test(x, events, lo, hi):
    """Mean of x on event days minus mean of x on all days in [lo, hi), with a
    two-sided p-value from every circular shift of the event dates (exact via FFT)."""
    events = np.asarray(events, dtype=int)
    events = events[(events >= lo) & (events < hi)]
    seg = np.asarray(x[lo:hi], dtype=float)
    n = len(seg)
    if len(events) == 0 or n < 2:
        return None, None, 0
    # Drop NaN values from both segment mean and event indicators safely
    valid = np.isfinite(seg)
    if not valid.all():
        seg_clean = np.where(valid, seg, 0.0)
        ind = np.zeros(n, dtype=float)
        ind[events - lo] = 1.0
        # FFT circular cross-correlation: sums[s] = sum_j seg_clean[(j + s) % n] * ind[j]
        sums = np.fft.irfft(np.fft.rfft(seg_clean) * np.conj(np.fft.rfft(ind)), n=n)
        cnts = np.fft.irfft(np.fft.rfft(valid.astype(float)) * np.conj(np.fft.rfft(ind)), n=n)
        ok = cnts > 0.5
        null = sums[ok] / cnts[ok]
        mu = float(seg[valid].mean())
        obs_cnt = cnts[0]
        if obs_cnt < 0.5:
            return None, None, 0
        obs = sums[0] / obs_cnt
        diff = obs - mu
        p = float((np.abs(null - mu) >= abs(diff) - 1e-10).mean())
        return float(diff), p, int(round(obs_cnt))
    ind = np.zeros(n, dtype=float)
    ind[events - lo] = 1.0
    null = np.fft.irfft(np.fft.rfft(seg) * np.conj(np.fft.rfft(ind)), n=n) / len(events)
    mu = float(seg.mean())
    diff = null[0] - mu
    p = float((np.abs(null - mu) >= abs(diff) - 1e-10).mean())
    return float(diff), p, len(events)


def compute_ng_vix_section(df, g, dates):
    """Deep dive on NG1 vs SPY & ^VIX: 4-quadrant co-movement regimes, causal NG-VIX
    fear gauge, VIX-bucket comparison, polarity split, and rolling correlation regimes."""
    T = len(df)
    spy = df["spy"].to_numpy()
    vix = df["vix"].to_numpy()
    ng_ret = df["ret"].fillna(0.0).to_numpy()
    spy_ret = np.log(df["spy"]).diff().fillna(0.0).to_numpy()
    ds = lambda i: dates[i].strftime("%Y-%m-%d")

    # 21d roll-adjusted NG1 & total-return SPY trailing moves (%)
    r_ng21 = np.full(T, np.nan)
    r_ng21[NGVIX_WIN:] = (np.exp(g[NGVIX_WIN:] - g[:-NGVIX_WIN]) - 1) * 100
    r_spy21 = np.full(T, np.nan)
    r_spy21[NGVIX_WIN:] = (spy[NGVIX_WIN:] / spy[:-NGVIX_WIN] - 1) * 100

    # Realized 21d annualized volatility (%) and 63d rolling correlation
    rv_ng21 = (pd.Series(ng_ret).rolling(NGVIX_WIN).std() * np.sqrt(252) * 100).to_numpy()
    rcorr63 = pd.Series(ng_ret).rolling(CORR_WIN).corr(pd.Series(spy_ret)).to_numpy()

    # Causal fixed-scale NG-VIX (zero look-ahead):
    #   NG-VIX = 0.35 * NG_RV21 + 3.5 * max(0, z_NG - z_SPY) + 4.5 * max(0, -z_NG) * max(0, -z_SPY)
    ng_z = np.clip(r_ng21 / NG_SCALE, -3.5, 3.5)
    spy_z = np.clip(r_spy21 / SPY_SCALE, -3.5, 3.5)
    comp_vol = W_VOL * rv_ng21
    comp_div = W_DIV * np.maximum(0.0, ng_z - spy_z)
    comp_flush = W_FLUSH * np.maximum(0.0, -ng_z) * np.maximum(0.0, -spy_z)
    ng_vix = np.clip(comp_vol + comp_div + comp_flush, 8.0, 85.0)

    # Forward SPY outcomes
    def fwd_ret(w):
        out = np.full(T, np.nan)
        out[:-w] = (spy[w:] / spy[:-w] - 1) * 100
        return out

    f5, f21, f63, f126 = fwd_ret(5), fwd_ret(21), fwd_ret(63), fwd_ret(126)
    frv21 = (pd.Series(spy_ret).rolling(21).std().shift(-21) * np.sqrt(252) * 100).to_numpy()
    mdd63 = np.minimum((pd.Series(spy).rolling(63).min().shift(-63).to_numpy() / spy - 1) * 100, 0.0)
    mdd126 = np.minimum((pd.Series(spy).rolling(126).min().shift(-126).to_numpy() / spy - 1) * 100, 0.0)
    dd10_6m = np.where(np.isfinite(mdd126), (mdd126 <= -10.0) * 100.0, np.nan)

    lo = 252
    hi21, hi63, hi126 = T - 21, T - 63, T - 126
    idx_all = np.arange(T)

    # Correlations across horizons
    corr_horizons = []
    for w in [1, 5, 10, 21, 63, 126]:
        rn = pd.Series(ng_ret).rolling(w).sum().to_numpy()
        rs = pd.Series(spy_ret).rolling(w).sum().to_numpy()
        dv = pd.Series(vix).diff(w).to_numpy()
        ok = np.isfinite(rn) & np.isfinite(rs) & np.isfinite(dv) & (idx_all >= lo)
        rv_w = (pd.Series(ng_ret).rolling(w).std() * np.sqrt(252) * 100).to_numpy() if w >= 5 else np.full(T, np.nan)
        ok_v = np.isfinite(rv_w) & np.isfinite(vix) & (idx_all >= lo)
        corr_horizons.append({
            "w": w,
            "corr_spy": rnd(np.corrcoef(rn[ok], rs[ok])[0, 1], 3),
            "corr_dvix": rnd(np.corrcoef(rn[ok], dv[ok])[0, 1], 3),
            "corr_ngrv_vix": rnd(np.corrcoef(rv_w[ok_v], vix[ok_v])[0, 1], 3) if w >= 5 else None,
        })

    # Partial correlation of NG-VIX with real VIX controlling for SPY 21d move & downside
    m_full = np.isfinite(ng_vix) & np.isfinite(vix) & np.isfinite(spy_z) & (idx_all >= lo)
    X_spy = np.column_stack([np.ones(m_full.sum()), spy_z[m_full], np.maximum(0.0, -spy_z[m_full])])
    res_vix = vix[m_full] - X_spy @ np.linalg.lstsq(X_spy, vix[m_full], rcond=None)[0]
    res_nv = ng_vix[m_full] - X_spy @ np.linalg.lstsq(X_spy, ng_vix[m_full], rcond=None)[0]
    partial_r = float(np.corrcoef(res_nv, res_vix)[0, 1])

    m_frv = m_full & np.isfinite(frv21)
    r_vix = float(np.corrcoef(ng_vix[m_full], vix[m_full])[0, 1])
    r_vix_ng_only = float(np.corrcoef(rv_ng21[m_full], vix[m_full])[0, 1])
    r_fwd_rv21 = float(np.corrcoef(ng_vix[m_frv], frv21[m_frv])[0, 1])

    # Lead/lag correlation: positive lag => NG-VIX[t] vs VIX[t + lag] (NG-VIX leads)
    lead_lag = []
    for lag in [-21, -10, -5, 0, 5, 10, 21, 42]:
        if lag >= 0:
            a = ng_vix[lo : T - lag if lag > 0 else T]
            v = vix[lo + lag : T]
        else:
            a = ng_vix[lo - lag : T]
            v = vix[lo : T + lag]
        ok = np.isfinite(a) & np.isfinite(v)
        lead_lag.append({"lag": lag, "r": rnd(np.corrcoef(a[ok], v[ok])[0, 1], 3)})

    def stat_block(mask):
        ev = np.flatnonzero(mask)
        e21 = ev[(ev >= lo) & (ev < hi21)]
        e63 = ev[(ev >= lo) & (ev < hi63)]
        e126 = ev[(ev >= lo) & (ev < hi126)]
        _, pvix, _ = shift_test(vix, ev, lo, hi21)
        _, p21, _ = shift_test(f21, ev, lo, hi21)
        _, p63, _ = shift_test(f63, ev, lo, hi63)
        _, p126, _ = shift_test(f126, ev, lo, hi126)
        _, pmdd, _ = shift_test(mdd63, ev, lo, hi63)
        _, pdd10, _ = shift_test(dd10_6m, ev, lo, hi126)
        return {
            "n": int(len(e21)),
            "share": rnd(len(e21) / (hi21 - lo) * 100, 1),
            "vix": rnd(np.nanmean(vix[e21]), 1) if len(e21) else None,
            "vix_p": rnd(pvix, 3),
            "f5": rnd(np.nanmean(f5[e21]), 2) if len(e21) else None,
            "f21": rnd(np.nanmean(f21[e21]), 2) if len(e21) else None,
            "f21_p": rnd(p21, 3),
            "f63": rnd(np.nanmean(f63[e63]), 2) if len(e63) else None,
            "f63_p": rnd(p63, 3),
            "f126": rnd(np.nanmean(f126[e126]), 2) if len(e126) else None,
            "f126_p": rnd(p126, 3),
            "mdd63": rnd(np.nanmean(mdd63[e63]), 2) if len(e63) else None,
            "mdd63_p": rnd(pmdd, 3),
            "dd10_6m": rnd(np.nanmean(dd10_6m[e126]), 1) if len(e126) else None,
            "dd10_6m_p": rnd(pdd10, 3),
            "frv21": rnd(np.nanmean(frv21[e21]), 1) if len(e21) else None,
        }

    # Baseline across all days in [lo, hi)
    baseline = {
        "n": int(hi21 - lo),
        "vix": rnd(np.nanmean(vix[lo:hi21]), 1),
        "f5": rnd(np.nanmean(f5[lo:hi21]), 2),
        "f21": rnd(np.nanmean(f21[lo:hi21]), 2),
        "f63": rnd(np.nanmean(f63[lo:hi63]), 2),
        "f126": rnd(np.nanmean(f126[lo:hi126]), 2),
        "mdd63": rnd(np.nanmean(mdd63[lo:hi63]), 2),
        "dd10_6m": rnd(np.nanmean(dd10_6m[lo:hi126]), 1),
        "frv21": rnd(np.nanmean(frv21[lo:hi21]), 1),
    }

    # 4-Quadrant co-movement regimes (all moves & strong moves)
    quad_meta = [
        ("follows_pump", "Follows the pump", "Overheating / margin brake", "up", "up"),
        ("against_pump", "Against the pump", "Disinflationary tailwind", "up", "down"),
        ("against_dump", "Against the dump", "Stagflation / toxic fear", "down", "up"),
        ("follows_dump", "Follows the dump", "Capitulation flush", "down", "down"),
    ]
    quad_masks_all = {
        "follows_pump": (r_spy21 > 0) & (r_ng21 > 0),
        "against_pump": (r_spy21 > 0) & (r_ng21 <= 0),
        "against_dump": (r_spy21 <= 0) & (r_ng21 > 0),
        "follows_dump": (r_spy21 <= 0) & (r_ng21 <= 0),
    }
    quad_masks_strong = {
        "follows_pump": (r_spy21 >= STRONG_SPY) & (r_ng21 >= STRONG_NG),
        "against_pump": (r_spy21 >= STRONG_SPY) & (r_ng21 <= -STRONG_NG),
        "against_dump": (r_spy21 <= -STRONG_SPY) & (r_ng21 >= STRONG_NG),
        "follows_dump": (r_spy21 <= -STRONG_SPY) & (r_ng21 <= -STRONG_NG),
    }
    quads_all = []
    quads_strong = []
    for qid, label, role, sd, nd in quad_meta:
        meta = {"id": qid, "label": label, "role": role, "spy_dir": sd, "ng_dir": nd}
        quads_all.append({**meta, **stat_block(quad_masks_all[qid])})
        quads_strong.append({**meta, **stat_block(quad_masks_strong[qid])})

    # Split-half & exclusion robustness check
    years = dates.year.to_numpy()
    splits = []
    for sp_label, smask in [
        ("2001–2013", (years >= 2001) & (years <= 2013)),
        ("2014–2026", (years >= 2014) & (years <= 2026)),
        ("Excl. 2008 & 2022", (years >= 2001) & (years != 2008) & (years != 2022)),
    ]:
        base_m21 = smask & (idx_all >= lo) & (idx_all < hi21)
        base_m63 = smask & (idx_all >= lo) & (idx_all < hi63)
        base_m126 = smask & (idx_all >= lo) & (idx_all < hi126)
        row_all, row_strong = {}, {}
        for qid, _, _, _, _ in quad_meta:
            for dest, qm in ((row_all, quad_masks_all[qid]), (row_strong, quad_masks_strong[qid])):
                m21, m63, m126 = base_m21 & qm, base_m63 & qm, base_m126 & qm
                dest[qid] = {
                    "n": int(m21.sum()),
                    "f21": rnd(np.nanmean(f21[m21]), 2) if m21.sum() else None,
                    "f63": rnd(np.nanmean(f63[m63]), 2) if m63.sum() else None,
                    "f126": rnd(np.nanmean(f126[m126]), 2) if m126.sum() else None,
                }
        splits.append({
            "label": sp_label,
            "baseline": {
                "n": int(base_m21.sum()),
                "f21": rnd(np.nanmean(f21[base_m21]), 2),
                "f63": rnd(np.nanmean(f63[base_m63]), 2),
                "f126": rnd(np.nanmean(f126[base_m126]), 2),
            },
            "all": row_all,
            "strong": row_strong,
        })

    # NG-VIX & Real VIX bucketed outcomes
    edges = [None] + VIX_BUCKETS + [None]
    b_labels = ["<15", "15–20", "20–25", "25–30", "30+"]

    def make_buckets(arr):
        b = np.digitize(arr, VIX_BUCKETS)
        out_b = []
        for i, bl in enumerate(b_labels):
            m = np.isfinite(arr) & (b == i)
            out_b.append({"lo": edges[i], "hi": edges[i + 1], "label": bl, **stat_block(m)})
        return out_b

    buckets = make_buckets(ng_vix)
    vix_buckets = make_buckets(vix)

    # Polarity split when NG-VIX >= 25
    hi_mask = np.isfinite(ng_vix) & (ng_vix >= HIGH_NGVIX)
    polarity_split = {
        "threshold": HIGH_NGVIX,
        "ng_up": {"label": "NG-VIX ≥ 25 · Gas rising (Stagflation)", **stat_block(hi_mask & (r_ng21 > 0))},
        "ng_down": {"label": "NG-VIX ≥ 25 · Gas falling (Capitulation)", **stat_block(hi_mask & (r_ng21 <= 0))},
    }

    # Rolling 63d correlation regimes
    corr_regimes = []
    for clbl, cm in [
        ("Strong inverse (≤ −0.20)", rcorr63 <= -0.20),
        ("Mild inverse (−0.20 to 0)", (rcorr63 > -0.20) & (rcorr63 < 0.0)),
        ("Mild positive (0 to +0.20)", (rcorr63 >= 0.0) & (rcorr63 < 0.20)),
        ("Strong positive (≥ +0.20)", rcorr63 >= 0.20),
    ]:
        corr_regimes.append({"label": clbl, **stat_block(np.isfinite(rcorr63) & cm)})

    # Unconditional NG1 21d direction
    ng_direction = [
        {"label": "NG1 up (> 0%)", **stat_block(r_ng21 > 0)},
        {"label": "NG1 down (≤ 0%)", **stat_block(r_ng21 <= 0)},
        {"label": "NG1 surge (≥ +10%)", **stat_block(r_ng21 >= STRONG_NG)},
        {"label": "NG1 slump (≤ −10%)", **stat_block(r_ng21 <= -STRONG_NG)},
    ]

    # Latest reading
    last = T - 1
    l_spy21 = float(r_spy21[last])
    l_ng21 = float(r_ng21[last])
    if l_spy21 > 0 and l_ng21 > 0:
        l_quad = "follows_pump"
    elif l_spy21 > 0 and l_ng21 <= 0:
        l_quad = "against_pump"
    elif l_spy21 <= 0 and l_ng21 > 0:
        l_quad = "against_dump"
    else:
        l_quad = "follows_dump"

    l_nv = float(ng_vix[last])
    nv_hist = ng_vix[m_full]
    l_pctile = float((nv_hist < l_nv).mean() * 100)

    ng_vix_obj = {
        "params": {
            "win": NGVIX_WIN, "corr_win": CORR_WIN,
            "ng_scale": NG_SCALE, "spy_scale": SPY_SCALE,
            "w_vol": W_VOL, "w_div": W_DIV, "w_flush": W_FLUSH,
            "strong_spy": STRONG_SPY, "strong_ng": STRONG_NG,
            "buckets": VIX_BUCKETS, "high_threshold": HIGH_NGVIX,
        },
        "latest": {
            "date": ds(last),
            "ng": rnd(df["ng"].iloc[last], 3),
            "spy": rnd(spy[last], 2),
            "vix": rnd(vix[last], 1),
            "ng_vix": rnd(l_nv, 1),
            "pctile": rnd(l_pctile, 0),
            "ng_rv21": rnd(rv_ng21[last], 1),
            "ng_ret21": rnd(l_ng21, 1),
            "spy_ret21": rnd(l_spy21, 1),
            "rcorr63": rnd(rcorr63[last], 2),
            "quadrant": l_quad,
            "strong": bool(abs(l_spy21) >= STRONG_SPY and abs(l_ng21) >= STRONG_NG),
            "bucket": int(np.digitize(l_nv, VIX_BUCKETS)),
            "polarity": "stagflation" if l_ng21 > 0 else "capitulation",
            "components": {
                "vol": rnd(comp_vol[last], 1),
                "div": rnd(comp_div[last], 1),
                "flush": rnd(comp_flush[last], 1),
            },
        },
        "summary": {
            "start_date": ds(0),
            "sample_start": ds(lo),
            "end_date": ds(last),
            "days": int(T),
            "ng_vix_median": rnd(np.median(nv_hist), 1),
            "ng_vix_mean": rnd(np.mean(nv_hist), 1),
            "ng_vix_p90": rnd(np.percentile(nv_hist, 90), 1),
            "ng_vix_max": rnd(np.max(nv_hist), 1),
            "vix_median": rnd(np.median(vix[m_full]), 1),
            "vix_mean": rnd(np.mean(vix[m_full]), 1),
            "vix_p90": rnd(np.percentile(vix[m_full], 90), 1),
            "vix_max": rnd(np.max(vix[m_full]), 1),
            "r_vix": rnd(r_vix, 3),
            "r_vix_ng_only": rnd(r_vix_ng_only, 3),
            "partial_r_vix_given_spy": rnd(partial_r, 3),
            "r_fwd_rv21": rnd(r_fwd_rv21, 3),
            "corr_horizons": corr_horizons,
            "lead_lag": lead_lag,
        },
        "baseline": baseline,
        "quadrants": {"all": quads_all, "strong": quads_strong, "splits": splits},
        "buckets": buckets,
        "vix_buckets": vix_buckets,
        "polarity_split": polarity_split,
        "corr_regimes": corr_regimes,
        "ng_direction": ng_direction,
    }

    series_extra = {
        "spy": [rnd(v, 2) for v in spy],
        "vix": [rnd(v, 1) for v in vix],
        "ng_vix": [rnd(v, 1) for v in ng_vix],
        "rcorr63": [rnd(v, 2) for v in rcorr63],
        "ng_dir": [1 if (np.isfinite(v) and v > 0) else 0 for v in r_ng21],
    }
    return ng_vix_obj, series_extra


def find_corrections(price, threshold):
    """(peak, trough, depth %) for every fall of at least `threshold` % from a closing
    high. An episode ends at a new high, or at a REBOUND rally off its low, so
    corrections inside a long bear (2010, 2011 under the 2007 high) count too."""
    out, peak, low, live = [], 0, 0, False
    for i, p in enumerate(price):
        if p > price[peak] or (live and p >= price[low] * (1 + REBOUND / 100)):
            if live:
                out.append((peak, low, (price[low] / price[peak] - 1) * 100))
            peak, low, live = i, i, False
        else:
            if p < price[low]:
                low = i
            live = live or (p / price[peak] - 1) * 100 <= threshold
    if live:
        out.append((peak, low, (price[low] / price[peak] - 1) * 100))
    return out


def rnd(x, n=2):
    return None if x is None or not np.isfinite(x) else round(float(x), n)


# ── Pipeline ─────────────────────────────────────────────────────────────────


def perm_corr(x, y, n=20000, seed=0):
    """Pearson r, Spearman rho and two-sided permutation p-values."""
    x, y = np.asarray(x, float), np.asarray(y, float)
    rank = lambda v: np.argsort(np.argsort(v)).astype(float)
    rng = np.random.default_rng(seed)
    perms = np.array([rng.permutation(len(y)) for _ in range(n)])
    out = []
    for a, b in ((x, y), (rank(x), rank(y))):
        r = np.corrcoef(a, b)[0, 1]
        null = np.array([np.corrcoef(a, b[p])[0, 1] for p in perms])
        out += [r, float((np.abs(null) >= abs(r) - 1e-12).mean())]
    return out   # r, p_r, rho, p_rho


# ── Pipeline ─────────────────────────────────────────────────────────────────

def main():
    ng_raw = closes("NG=F")
    df = pd.DataFrame({"ng": ng_raw, "roll": roll_days(ng_raw.index)})
    df["ret"] = np.log(df["ng"]).diff().where(~df["roll"], 0.0)   # drop contract-switch returns
    df = df.join(closes("^GSPC").rename("sp"), how="inner")
    df = df.join(closes("SPY", auto_adjust=True).rename("spy"), how="inner")
    df = df.join(closes("^VIX").rename("vix"), how="inner")
    T, dates = len(df), df.index
    ds = lambda i: dates[i].strftime("%Y-%m-%d")
    g = np.cumsum(df["ret"].fillna(0).to_numpy())     # roll-adjusted log gas level
    sp = df["sp"].to_numpy()
    ng_vix_obj, series_extra = compute_ng_vix_section(df, g, dates)

    # burst[t] = gas gain over the BURST days ending at t; maxb[W][t] = biggest burst ending in (t-W, t].
    burst = (np.exp(pd.Series(g).diff(BURST).to_numpy()) - 1) * 100
    maxb = {name: pd.Series(burst).rolling(W).max().to_numpy() for name, W in LOOKBACKS.items()}
    low = pd.Series(sp).rolling(FWD).min().shift(-FWD).to_numpy()   # min close over t+1..t+FWD
    mdd = np.minimum((low / sp - 1) * 100, 0)
    pctile = lambda x, name: float((maxb[name][START:] < x).mean() * 100)

    # 1. Backward: spikes in the windows before every major decline.
    corr = [c for c in find_corrections(sp, CORRECTION) if c[0] >= START]
    peaks = np.array([c[0] for c in corr], dtype=int)
    windows = []
    for name, W in LOOKBACKS.items():
        m = maxb[name]
        spiked = np.where(np.isnan(m), np.nan, (m >= SPIKE) * 100.0)
        _, p_spike, _ = shift_test(spiked, peaks, START, T)
        _, p_size, _ = shift_test(np.nan_to_num(m), peaks, START, T)
        windows.append({
            "window": name, "days": W, "n": len(peaks),
            "spiked": int((m[peaks] >= SPIKE).sum()),
            "spike_pct": rnd(spiked[peaks].mean(), 0), "spike_all": rnd(np.nanmean(spiked[START:]), 0), "spike_p": rnd(p_spike, 3),
            "max_median": rnd(np.median(m[peaks]), 1), "max_all_median": rnd(np.nanmedian(m[START:]), 1),
            "pctile_median": rnd(np.median([pctile(m[p], name) for p in peaks]), 0), "size_p": rnd(p_size, 3),
        })

    k0, k1 = WINDOW
    scenarios = []
    for pk, tr, depth in corr:
        end = min(tr + k1, T - 1)
        ks = list(range(k0, end - pk + 1))
        base = g[pk + k0]
        top = pk - RUNUP + 1 + int(np.nanargmax(burst[pk - RUNUP + 1:pk + 1]))   # end of the month's biggest burst
        row = {
            "peak": ds(pk), "trough": ds(tr), "depth": rnd(depth, 1), "days": int(tr - pk),
            "bear": bool(depth <= -20), "ng_peak": rnd(df["ng"].iloc[pk], 2),
            "spike_end": int(top - pk), "spike_date": ds(top),
            "pctile": rnd(pctile(maxb["1m"][pk], "1m"), 0),
            "k": ks,
            "gas": [rnd((np.exp(g[pk + k] - base) - 1) * 100, 1) for k in ks],   # % from day -63
            "sp": [rnd((sp[pk + k] / sp[pk] - 1) * 100, 1) for k in ks],         # % from the peak
        }
        for name in LOOKBACKS:
            row[f"spike_{name}"] = rnd(maxb[name][pk], 1)
        scenarios.append(row)
    # Hedge: gas over each decline, peak to low, against random windows of the same lengths.
    lens = np.array([c[1] - c[0] for c in corr])
    gas_dd = (np.exp(g[peaks + lens] - g[peaks]) - 1) * 100
    n_sh = T - START - lens.max()
    null = np.array([((np.exp(g[(peaks - START + k) % n_sh + START + lens] - g[(peaks - START + k) % n_sh + START]) - 1) * 100).mean()
                     for k in range(n_sh)])
    hedge_p = float((np.abs(null - null.mean()) >= abs(gas_dd.mean() - null.mean()) - 1e-12).mean())
    for row, v in zip(scenarios, gas_dd):
        row["gas_dd"] = rnd(v, 1)
    # Hedge, every month: gas over 21-day windows in which the S&P fell 5% or more.
    sp21 = np.full(T, np.nan)
    sp21[21:] = (sp[21:] / sp[:-21] - 1) * 100
    gas21 = np.full(T, np.nan)
    gas21[21:] = (np.exp(g[21:] - g[:-21]) - 1) * 100
    bad = np.flatnonzero(sp21 <= -5)
    bad = bad[bad >= START]
    _, bad_p, _ = shift_test(np.nan_to_num(gas21), bad, START, T)
    up = np.where(np.isnan(gas21), np.nan, (gas21 > 0) * 100.0)
    _, bad_up_p, _ = shift_test(up, bad, START, T)
    ok = np.isfinite(sp21) & np.isfinite(gas21)
    hedge = {
        "crash_up": int((gas_dd > 0).sum()), "crash_mean": rnd(gas_dd.mean(), 1), "crash_median": rnd(np.median(gas_dd), 1),
        "crash_null": rnd(null.mean(), 1), "crash_p": rnd(hedge_p, 3),
        "bad_months": int(len(bad)), "bad_gas": rnd(np.nanmean(gas21[bad]), 1), "all_gas": rnd(np.nanmean(gas21[START:]), 1),
        "bad_p": rnd(bad_p, 3), "bad_up": rnd(up[bad].mean(), 0), "all_up": rnd(np.nanmean(up[START:]), 0), "bad_up_p": rnd(bad_up_p, 3),
        "corr_daily": rnd(np.corrcoef(np.diff(g)[START:], np.diff(np.log(sp))[START:])[0, 1]),
        "corr_monthly": rnd(np.corrcoef(gas21[ok][::21], sp21[ok][::21])[0, 1]),
    }

    x = [s["spike_1m"] for s in scenarios]
    r, p_r, rho, p_rho = perm_corr(x, [s["depth"] for s in scenarios])
    r_d, p_d, _, _ = perm_corr(x, [s["days"] for s in scenarios])
    backward = {
        "n": len(peaks), "depth_mean": rnd(np.mean([c[2] for c in corr]), 1),
        "days_median": int(np.median([c[1] - c[0] for c in corr])),
        "r_depth": rnd(r), "p_depth": rnd(p_r, 3), "rho_depth": rnd(rho), "p_rho_depth": rnd(p_rho, 3),
        "r_days": rnd(r_d), "p_days": rnd(p_d, 3),
    }

    # 2. Forward: after a spike of a given size in the past month, how often did a 15%+ fall follow?
    hi = T - FWD
    days = np.arange(START, hi)
    b = np.digitize(maxb["1m"], BUCKETS)
    hit = (mdd <= CORRECTION) * 100.0
    edges = [None] + BUCKETS + [None]
    forward = []
    for i in range(len(BUCKETS) + 1):
        idx = days[b[days] == i]
        _, p, _ = shift_test(hit, idx, START, hi)
        forward.append({
            "lo": edges[i], "hi": edges[i + 1], "days": int(len(idx)),
            "share": rnd(len(idx) / len(days) * 100, 0),
            "hit": rnd(hit[idx].mean(), 1), "hit_p": rnd(p, 3),
            "mdd": rnd(mdd[idx].mean(), 1),
        })
    forward_all = {"hit": rnd(hit[days].mean(), 1), "mdd": rnd(mdd[days].mean(), 1)}

    # Calendar: biggest 5-day spike in each month, with run-up and peak months flagged.
    s_b = pd.Series(burst, index=dates)
    m_max = s_b.groupby([dates.year, dates.month]).max()
    flag = {(dates[pk - RUNUP].year, dates[pk - RUNUP].month) for pk in peaks} | {(dates[pk].year, dates[pk].month) for pk in peaks}
    monthly = [{"y": int(y), "m": int(m), "r": rnd(v, 1), "pre": (y, m) in flag}
               for (y, m), v in m_max.items() if y >= dates[START].year]

    out = {
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "params": {"burst": BURST, "spike": SPIKE, "runup": RUNUP, "fwd": FWD, "correction": CORRECTION,
                   "rebound": REBOUND, "buckets": BUCKETS,
                   "spike_share": rnd(np.nanmean(burst[START:] >= SPIKE) * 100, 1)},
        "latest": {
            "date": ds(T - 1), "ng": rnd(df["ng"].iloc[-1], 3), "spike_1m": rnd(maxb["1m"][-1], 1),
            "bucket": int(b[-1]), "sp_off_high": rnd((sp[-1] / sp.max() - 1) * 100, 1),
        },
        "sample_start": ds(START),
        "backward": backward,
        "hedge": hedge,
        "windows": windows,
        "scenarios": scenarios,
        "forward": forward,
        "forward_all": forward_all,
        "monthly": monthly,
        "ng_vix": ng_vix_obj,
        "series": {
            "dates": [d.strftime("%Y-%m-%d") for d in dates],
            "ng": [rnd(v, 3) for v in df["ng"]],
            "sp": [rnd(v, 1) for v in sp],
            **series_extra,
        },
    }
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(out, f, separators=(",", ":"))

    nv = ng_vix_obj
    print(f"NG-VIX latest ({nv['latest']['date']}): {nv['latest']['ng_vix']} vs VIX {nv['latest']['vix']} | "
          f"r(VIX)={nv['summary']['r_vix']} (partial|SPY={nv['summary']['partial_r_vix_given_spy']}, NG-vol-only={nv['summary']['r_vix_ng_only']})")
    for q in nv["quadrants"]["strong"]:
        print(f"  strong {q['id']:14s}: n={q['n']:3d}, VIX={q['vix']}, f21={q['f21']}% (p={q['f21_p']}), f126={q['f126']}% (p={q['f126_p']}), DD10={q['dd10_6m']}% (p={q['dd10_6m_p']})")
    print(f"{len(peaks)} major declines")
    for w in windows:
        print(f"  {w['window']}: spike before {w['spiked']}/{w['n']} ({w['spike_pct']}% vs {w['spike_all']}% all days, p={w['spike_p']}); "
              f"median pctile {w['pctile_median']} (p={w['size_p']})")
    print("  hedge:", hedge, [r["gas_dd"] for r in scenarios])
    print(f"  spike size vs depth: r={backward['r_depth']} (p={backward['p_depth']})")
    for f_ in forward:
        print(f"  spike {f_['lo']}..{f_['hi']}: {f_['days']} days, hit {f_['hit']}% (p={f_['hit_p']})")


def self_check():
    px = np.array([100, 110, 95, 99, 112, 100, 120, 105, 100])
    assert [(a, b, round(c, 1)) for a, b, c in find_corrections(px, -10)] == [(1, 2, -13.6), (4, 5, -10.7), (6, 8, -16.7)]
    # rebound: 100 -> 70 -> 90 (+29%) -> 78 is a second episode below the old high
    assert [(a, b) for a, b, _ in find_corrections(np.array([100, 70, 90, 78]), -10)] == [(0, 1), (2, 3)]
    rng = np.random.default_rng(0)
    x = rng.normal(size=3000)
    d, p, n = shift_test(x, np.sort(np.argsort(x)[:40]), 0, len(x))
    assert n == 40 and d < -1 and p < 0.01
    _, p, _ = shift_test(x, np.sort(rng.choice(3000, 40, replace=False)), 0, len(x))
    assert p > 0.01
    r, p, _, _ = perm_corr(np.arange(10), np.arange(10) * 2 + 1, n=2000)
    assert r > 0.99 and p < 0.01
    idx = pd.bdate_range("2024-01-01", "2024-03-15")
    assert [d.strftime("%Y-%m-%d") for d in idx[roll_days(idx)]] == ["2024-01-30", "2024-02-28"]
    # Verify FFT circular shift matches brute-force exactly on a random array with NaNs
    arr = rng.normal(size=120)
    arr[[5, 42, 99]] = np.nan
    ev = np.array([10, 11, 25, 60, 88])
    d_fft, p_fft, n_fft = shift_test(arr, ev, 0, len(arr))
    mu = np.nanmean(arr)
    bf = np.array([np.nanmean(arr[(ev + s) % len(arr)]) for s in range(len(arr))])
    assert n_fft == 5 and abs(d_fft - (bf[0] - mu)) < 1e-9
    assert abs(p_fft - float((np.abs(bf - mu) >= abs(bf[0] - mu) - 1e-10).mean())) < 1e-9


if __name__ == "__main__":
    self_check()
    main()
