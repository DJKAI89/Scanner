// Draws order-block / fair-value-gap rectangles behind the candles (lightweight-charts series primitive).
export class ZonesPrimitive {
  constructor() { this.zones = []; this._req = null; this._chart = null; this._series = null; }
  // zone: { t (chart time), lo, hi, fill, stroke, label }
  setZones(z) { this.zones = z || []; if (this._req) this._req(); }
  attached({ chart, series, requestUpdate }) { this._chart = chart; this._series = series; this._req = requestUpdate; }
  detached() { this._req = null; this._chart = null; this._series = null; }
  updateAllViews() {}
  paneViews() {
    const self = this;
    return [{
      zOrder: () => 'bottom',
      renderer: () => ({
        draw(target) {
          if (!self._chart || !self._series) return;
          target.useBitmapCoordinateSpace(({ context: ctx, horizontalPixelRatio: hr, verticalPixelRatio: vr, bitmapSize }) => {
            const ts = self._chart.timeScale();
            for (const z of self.zones) {
              const y1 = self._series.priceToCoordinate(z.hi), y2 = self._series.priceToCoordinate(z.lo);
              if (y1 == null || y2 == null) continue;
              let x1 = ts.timeToCoordinate(z.t);
              if (x1 == null) x1 = 0;
              const X = Math.max(0, x1 * hr), Y = Math.min(y1, y2) * vr, W = bitmapSize.width - X, H = Math.max(1, Math.abs(y2 - y1) * vr);
              if (W <= 0) continue;
              ctx.fillStyle = z.fill; ctx.fillRect(X, Y, W, H);
              ctx.strokeStyle = z.stroke; ctx.lineWidth = Math.max(1, hr); ctx.strokeRect(X, Y, W, H);
              if (z.label) { ctx.fillStyle = z.stroke; ctx.font = `${Math.round(10 * hr)}px system-ui,sans-serif`; ctx.fillText(z.label, X + 4 * hr, Y + 11 * vr); }
            }
          });
        },
      }),
    }];
  }
}
