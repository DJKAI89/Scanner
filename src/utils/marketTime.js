// ── Market time helpers (IST) ──

export function getIST() {
  return (
    new Date().toLocaleTimeString('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: true,
    }) + ' IST'
  );
}

export function getISTDate() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

// IST calendar date (YYYY-MM-DD) for any timestamp / "n days ago" — never UTC
export function istYmd(ms = Date.now()) {
  return new Date(ms).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}
export function istDaysAgo(n) {
  return istYmd(Date.now() - n * 86400000);
}

// formatToParts, not string splitting: separators differ between JS engines.
export function localIsOpen(at = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Kolkata', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(at).map((p) => [p.type, p.value]));
  if (parts.weekday === 'Sat' || parts.weekday === 'Sun') return false;
  const t = (Number(parts.hour) % 24) * 60 + Number(parts.minute);
  return t >= 9 * 60 + 15 && t <= 15 * 60 + 30;
}

export function getMarketStatusLocal() {
  const open = localIsOpen();
  const now = new Date();
  const h = +now.toLocaleString('en-US', { timeZone: 'Asia/Kolkata', hour: 'numeric', hour12: false });
  const m = +now.toLocaleString('en-US', { timeZone: 'Asia/Kolkata', minute: 'numeric' });
  const day = now.toLocaleString('en-US', { timeZone: 'Asia/Kolkata', weekday: 'short' });
  let msg = '';
  if (!open) {
    if (day === 'Sat' || day === 'Sun') msg = `📅 ${day} — NSE Closed`;
    else if (h < 9 || (h === 9 && m < 15)) msg = '⏰ Pre-market · NSE opens at 9:15 AM IST';
    else msg = '🔔 NSE Market Closed';
  }
  return { open, msg };
}

export function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
