#!/usr/bin/env python3
"""Forecast every stock in neuron-watchlist/<uid>.json (data repo), one process per stock."""
import base64, json, os, subprocess, sys, urllib.error

from run_forecast import _gh, log

HERE = os.path.dirname(os.path.abspath(__file__))
MAX_WATCH = 10


def main():
    try:
        files = _gh("neuron-watchlist")
    except urllib.error.HTTPError as e:
        if e.code != 404:
            raise
        log("no watchlist yet — add stocks on the Neuron Forecast page")
        return
    failed = []
    for f in files:
        if not f["name"].endswith(".json"):
            continue
        uid = f["name"][:-5]
        doc = json.loads(base64.b64decode(_gh(f["path"])["content"]).decode())
        for st in doc.get("stocks", [])[:MAX_WATCH]:
            log(f"=== {st['s']} ({uid}) ===")
            cmd = [sys.executable, os.path.join(HERE, "run_forecast.py"), "--symbol", st["s"],
                   "--key", st["key"], "--name", st.get("n", ""), "--user", uid]
            try:
                subprocess.run(cmd, check=True, timeout=45 * 60)
            except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as e:
                log(f"{st['s']} failed: {type(e).__name__}")
                failed.append(st["s"])
    if failed:
        raise SystemExit("Failed: " + ", ".join(failed))


if __name__ == "__main__":
    main()
