import { useEffect, useState } from 'react';
import { loadBars } from './smartData';
import * as SW from './swingEngine.js';

const NIFTY = 'NSE_INDEX|Nifty 50';
const toRows = (bars) => bars.map((b) => ({ date: new Date((b.t + 19800) * 1000).toISOString().slice(0, 10), o: b.o, h: b.h, l: b.l, c: b.c, v: b.v }));

// Runs the Swing Lab engine in the browser on ONE stock (about 5 years of daily candles; a fraction of a second of maths).
export function useSwing(sel, token, onExp, enabled) {
  const [st, setSt] = useState({ status: 'idle' });
  useEffect(() => {
    if (!enabled || !sel || !token) { setSt({ status: 'idle' }); return undefined; }
    if (sel.index) { setSt({ status: 'index' }); return undefined; }
    let off = false;
    setSt({ status: 'loading' });
    (async () => {
      try {
        const [b, n] = await Promise.all([loadBars(sel.key, 'D', token, onExp, { days: 1850 }), loadBars(NIFTY, 'D', token, onExp, { days: 1850 })]);
        const frame = SW.cleanFrame(toRows(b)), nf = SW.cleanFrame(toRows(n), false);
        if (frame.c.length < 400 || nf.c.length < 300) { if (!off) setSt({ status: 'short', bars: frame.c.length }); return; }
        const nifty = SW.niftyTable(nf);
        const trades = SW.runSymbol(sel.s, frame, nifty);
        const setup = SW.vcpState(SW.features(frame, nifty));
        if (!off) setSt({ status: 'ready', trades, setup, asOf: frame.date[frame.date.length - 1] });
      } catch (e) { if (!off) setSt({ status: 'error', msg: e.message }); }
    })();
    return () => { off = true; };
  }, [sel?.key, token, enabled]); // eslint-disable-line
  return st;
}
