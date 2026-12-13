#!/usr/bin/env python3
"""Runs NSE-Neuron's 4 models (LSTM, BiLSTM, GRU, CNN-LSTM) on Upstox daily candles
and saves the result into neuron-forecasts/<uid>/<YYYY-MM-DD>.json in the Scanner data repo.

The NSE-Neuron model code (models/, utils/, config.py, src/) is copied next to this script.
Only its data source is replaced: NSE (blocked on GitHub runners) -> Upstox historical candles.
"""
import argparse, base64, json, math, os, re, sys, time, types, urllib.error, urllib.parse, urllib.request
from collections import Counter
from datetime import datetime, timedelta, timezone

import pandas as pd

SRC = os.path.dirname(os.path.abspath(__file__))  # NSE-Neuron model code lives alongside this script
sys.path.insert(0, SRC)

import config  # NSE-Neuron's config — tune BEFORE the model modules import it

# Runner budget: early stopping still applies, these are only the ceilings.
config.EPOCHS = int(os.environ.get("NEURON_EPOCHS", config.EPOCHS))
config.CNN_EPOCHS = int(os.environ.get("NEURON_CNN_EPOCHS", config.CNN_EPOCHS))
config.CLASSIFIER_EPOCHS = int(os.environ.get("NEURON_CLASSIFIER_EPOCHS", config.CLASSIFIER_EPOCHS))

from utils.preprocessor import preprocess_nse_df  # noqa: E402
from src.backend.services import nse_service as svc  # noqa: E402

IST = timezone(timedelta(hours=5, minutes=30))
ALGOS = ["lstm", "bilstm", "gru", "cnn_lstm"]
HISTORY_YEARS = 9  # Upstox allows up to 10 years of daily candles per request


def log(msg):
    print(f"[neuron] {msg}", flush=True)


def upstox_daily(key, token):
    to = datetime.now(IST).date()
    frm = to - timedelta(days=365 * HISTORY_YEARS)
    url = f"https://api.upstox.com/v3/historical-candle/{urllib.parse.quote(key, safe='')}/days/1/{to}/{frm}"
    # Upstox sits behind a firewall that can reject Python's default "Python-urllib" agent with 403,
    # so send a normal agent string (the Node scripts get one automatically).
    req = urllib.request.Request(url, headers={
        "Authorization": f"Bearer {token}", "Accept": "application/json",
        "User-Agent": "Mozilla/5.0 (compatible; ScannerNeuron/1.0)"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            body = json.load(r)
    except urllib.error.HTTPError as e:
        detail = ""
        try:
            detail = e.read().decode("utf-8", "replace")[:300]
        except Exception:
            pass
        hint = " — Upstox token expired, log in to the Scanner once to re-sync it" if e.code == 401 else ""
        raise SystemExit(f"Upstox candles HTTP {e.code}{hint} {detail}".strip())
    candles = (body.get("data") or {}).get("candles") or []
    if len(candles) < 400:
        raise SystemExit(f"Only {len(candles)} daily candles for {key} — not enough history to train")
    return candles


def to_nse_frame(candles):
    # Upstox candle: [timestamp, open, high, low, close, volume, oi], newest first
    rows = sorted(candles, key=lambda c: c[0])
    df = pd.DataFrame(
        [[str(c[0])[:10], c[1], c[2], c[3], c[4], c[5]] for c in rows],
        columns=["Date", "OpenPrice", "HighPrice", "LowPrice", "ClosePrice", "TotalTradedQuantity"],
    )
    df["PrevClose"] = df["ClosePrice"].shift(1)
    return df.dropna(subset=["PrevClose"]).reset_index(drop=True)


def clean(o):
    if isinstance(o, float):
        return None if (math.isnan(o) or math.isinf(o)) else o
    if isinstance(o, dict):
        return {k: clean(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [clean(v) for v in o]
    return o


def _gh(path, method="GET", body=None):
    user, repo, tok = os.environ["GH_USER"], os.environ["GH_REPO"], os.environ["GH_TOKEN"]
    req = urllib.request.Request(
        f"https://api.github.com/repos/{user}/{repo}/contents/{path}",
        data=json.dumps(body).encode() if body is not None else None, method=method,
        headers={"Authorization": f"Bearer {tok}", "Accept": "application/vnd.github+json",
                 "X-GitHub-Api-Version": "2022-11-28", "Content-Type": "application/json"})
    return json.load(urllib.request.urlopen(req, timeout=60))


def _rmw(path, mutate, message):
    """Read-merge-write one JSON file in the data repo, retrying on a lost race (409/422) like ghWriteDay.
    Pretty-printed with 2 spaces, exactly as the app's _ghPut does."""
    for attempt in range(5):
        sha, doc = None, {}
        try:
            cur = _gh(path)
            sha = cur.get("sha")
            doc = json.loads(base64.b64decode(cur["content"]).decode() or "{}") or {}
        except urllib.error.HTTPError as e:
            if e.code != 404:
                raise
        text = json.dumps(mutate(doc), indent=2, ensure_ascii=False)
        body = {"message": message, "content": base64.b64encode(text.encode()).decode()}
        if sha:
            body["sha"] = sha
        try:
            _gh(path, "PUT", body)
            return
        except urllib.error.HTTPError as e:
            if e.code not in (409, 422) or attempt == 4:
                raise
            time.sleep(1 + attempt)


def save_day(uid, date, symbol, forecast):
    """Same layout as signal-logs: neuron-forecasts/<uid>/<YYYY-MM-DD>.json (one file per day, every
    symbol of that day inside) plus neuron-forecasts/<uid>/index.json = {dates, updatedAt}."""
    folder = f"neuron-forecasts/{uid}"
    now = datetime.now(IST).isoformat(timespec="seconds")

    def add_symbol(doc):
        doc.setdefault("forecasts", {})[symbol] = forecast
        doc.update({"lastUpdated": now, "upstoxId": uid, "date": date})
        return doc

    def add_date(doc):
        doc["dates"] = sorted(set(doc.get("dates", [])) | {date})
        doc["updatedAt"] = now
        return doc

    _rmw(f"{folder}/{date}.json", add_symbol, f"SCANNER neuron forecast · {uid} · {date}")
    try:  # like ghUpdateIndex: a missed index refresh must never lose the forecast itself
        _rmw(f"{folder}/index.json", add_date, f"SCANNER neuron index · {uid}")
    except Exception as e:
        log(f"index update skipped: {e}")
    return f"{folder}/{date}.json"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--symbol", required=True)
    ap.add_argument("--key", required=True, help="Upstox instrument key, e.g. NSE_EQ|INE002A01018")
    ap.add_argument("--name", default="")
    ap.add_argument("--user", default="default", help="Scanner user id (same value as signal-logs/<uid>)")
    ap.add_argument("--out", default="", help="write JSON here instead of the GitHub data repo (testing)")
    a = ap.parse_args()
    symbol = a.symbol.strip().upper()
    uid = re.sub(r"[^a-zA-Z0-9_-]", "_", a.user or "default")  # identical to the app's _uid()

    log(f"fetching Upstox candles for {symbol}")
    if os.environ.get("NEURON_FAKE_CANDLES"):  # offline test hook
        candles = json.load(open(os.environ["NEURON_FAKE_CANDLES"]))
    else:
        candles = upstox_daily(a.key, os.environ["UPSTOX_ACCESS_TOKEN"])
    raw = to_nse_frame(candles)

    # Replace NSE-Neuron's NSE fetch with the Upstox frame (copies, as the originals re-fetch each call).
    df0 = preprocess_nse_df(raw)
    hist0 = config.HISTORIC_DATA.copy()
    details = {"scheme_name": a.name or symbol, "scheme_code": symbol}
    svc.fetch_data = lambda _s: (df0.copy(), details, hist0.copy())

    job = types.SimpleNamespace(progress="")
    results, errors = {}, {}
    for algo in ALGOS:
        log(f"{algo}: training + classifier")
        try:
            results[algo] = svc.run_single_forecast(job, symbol, algo, False)
        except Exception as e:  # one failing model must not lose the other three
            errors[algo] = f"{type(e).__name__}: {e}"
            log(f"{algo}: FAILED {errors[algo]}")
    if not results:
        raise SystemExit("All 4 models failed: " + json.dumps(errors))

    log("regime + candlestick patterns")
    analysis = svc.run_regime_analysis(symbol)

    last_close = float(hist0["close"].iloc[-1])
    algos = {}
    for algo, r in results.items():
        fc = r["forecast"]
        algos[algo] = {
            "name": r["display_name"],
            "rmse": r["rmse"],
            "forecast": fc,
            "exp_change_pct": round((fc[-1]["close"] - last_close) / last_close * 100, 2),
            "cache_status": r["cache_status"],
        }
    best = min(algos, key=lambda k: algos[k]["rmse"])
    up = sum(1 for v in algos.values() if v["exp_change_pct"] > 0)
    n = len(algos)
    votes = Counter(
        (v["forecast"][0].get("signal") or {}).get("label") for v in algos.values()
        if v["forecast"] and v["forecast"][0].get("signal")
    )
    out = clean({
        "symbol": symbol,
        "name": a.name or symbol,
        "generated_at": datetime.now(IST).isoformat(timespec="seconds"),
        "data_source": "Upstox daily candles",
        "last_close": round(last_close, 2),
        "last_date": str(hist0["date"].iloc[-1]),
        "best_algo": best,
        "algos": algos,
        "errors": errors,
        "consensus": {"up": up, "down": n - up, "total": n,
                      "label": "UP" if up * 2 > n else "DOWN" if up * 2 < n else "MIXED",
                      "signal_votes": dict(votes)},
        "regime": analysis["regime"],
        "patterns": analysis["patterns"],
        "insight": analysis["insight"],
        "historical": analysis["historical"],
    })
    payload = json.dumps(out, separators=(",", ":")).encode()
    if a.out:
        open(a.out, "wb").write(payload)
        log(f"wrote {a.out} ({len(payload)} bytes)")
    else:
        date = out["generated_at"][:10]
        path = save_day(uid, date, symbol, out)
        log(f"saved {symbol} into {path} ({len(payload)} bytes)")


if __name__ == "__main__":
    main()
