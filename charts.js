(() => {
  "use strict";

  // ------------------------------------------------------------
  // Dribbble-inspired Theme-Aware Inline SVG Visuals
  // Zero external dependencies; instant paint (<2.5s LCP).
  // ------------------------------------------------------------

  function polarToCartesian(cx, cy, r, angleDeg) {
    const rad = ((angleDeg - 90) * Math.PI) / 180.0;
    return {
      x: cx + r * Math.cos(rad),
      y: cy + r * Math.sin(rad)
    };
  }

  function describeArc(cx, cy, r, startAngle, endAngle) {
    const start = polarToCartesian(cx, cy, r, endAngle);
    const end = polarToCartesian(cx, cy, r, startAngle);
    const largeArcFlag = endAngle - startAngle <= 180 ? "0" : "1";
    return ["M", start.x.toFixed(2), start.y.toFixed(2), "A", r, r, 0, largeArcFlag, 0, end.x.toFixed(2), end.y.toFixed(2)].join(" ");
  }

  /**
   * 220-degree Radial Buffer Gauge for Active Loan Dashboard (A11)
   */
  function renderBufferArcGauge(status) {
    const pct = Math.min(100, Math.max(0, status.bufferUsedPct));
    const startDeg = -110;
    const endDeg = 110;
    const span = endDeg - startDeg;
    const fillDeg = startDeg + (Math.max(2, pct) / 100) * span;

    const amberTick = polarToCartesian(130, 122, 92, startDeg + 0.5 * span);
    const redTick = polarToCartesian(130, 122, 92, startDeg + 0.8 * span);
    const knob = polarToCartesian(130, 122, 92, fillDeg);

    const strokeVar =
      status.severity === "red"
        ? "var(--red)"
        : status.severity === "amber"
          ? "var(--amber)"
          : "var(--accent)";

    return `
      <div class="gauge-wrap">
        <svg class="gauge-svg" viewBox="0 0 260 175" role="img" aria-label="Margin call buffer gauge: ${pct}% buffer used, ${status.statusWord}">
          <path d="${describeArc(130, 122, 92, startDeg, endDeg)}"
                fill="none" stroke="var(--gauge-track)" stroke-width="16" stroke-linecap="round" />
          <path d="${describeArc(130, 122, 92, startDeg, fillDeg)}"
                fill="none" stroke="${strokeVar}" stroke-width="16" stroke-linecap="round" />

          <!-- Threshold Markers (50% Amber, 80% Red) -->
          <circle cx="${amberTick.x.toFixed(1)}" cy="${amberTick.y.toFixed(1)}" r="3.8" fill="var(--amber)" />
          <circle cx="${redTick.x.toFixed(1)}" cy="${redTick.y.toFixed(1)}" r="3.8" fill="var(--red)" />

          <!-- Live Indicator Knob -->
          <circle cx="${knob.x.toFixed(1)}" cy="${knob.y.toFixed(1)}" r="7" fill="var(--surface)" stroke="${strokeVar}" stroke-width="3.5" />

          <!-- Center Readout -->
          <text x="130" y="96" text-anchor="middle" fill="var(--ink-muted)" font-size="11" font-weight="700">BUFFER USED</text>
          <text x="130" y="130" text-anchor="middle" fill="var(--ink)" font-size="32" font-weight="800" class="num">${pct}%</text>
          <text x="130" y="152" text-anchor="middle" fill="${strokeVar}" font-size="12" font-weight="800">
            Drop Room: ${status.dropBeforeCallPct.toFixed(1)}%
          </text>
        </svg>
        <div class="buffer-ticks" style="width:100%; max-width:250px; margin-top:-6px;">
          <span>0% Safe</span>
          <span>50% Amber</span>
          <span>80% Red</span>
          <span>100% Call</span>
        </div>
      </div>
    `;
  }

  /**
   * Comfort Draw vs 1-Year Margin Call Odds Curve (A5)
   */
  function renderDrawRiskCurve(drawPctOfCap, sharesWeight = 0.25) {
    const pts = [];
    for (let p = 40; p <= 100; p += 5) {
      const odds = window.SVData.getSimulatedOdds(p, sharesWeight).callOdds;
      const x = 18 + ((p - 40) / 60) * 284;
      const y = 94 - (odds / 100) * 76;
      pts.push({ p, odds, x, y });
    }
    const pathD = pts.map((pt, i) => `${i === 0 ? "M" : "L"}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(" ");
    const areaD = `${pathD} L302,94 L18,94 Z`;

    const curOdds = window.SVData.getSimulatedOdds(drawPctOfCap, sharesWeight).callOdds;
    const cx = 18 + ((drawPctOfCap - 40) / 60) * 284;
    const cy = 94 - (curOdds / 100) * 76;

    const bandX1 = 18 + ((60 - 40) / 60) * 284;
    const bandX2 = 18 + ((70 - 40) / 60) * 284;

    return `
      <div class="chart-box" style="margin-bottom:10px;">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
          <span class="small" style="font-weight:800; color:var(--ink);">Simulated 1-Year Margin Call Risk</span>
          <span class="small num" style="font-weight:800; color:${drawPctOfCap > 80 ? "var(--red)" : "var(--accent-soft-ink)"};">${curOdds}% odds @ ${drawPctOfCap}% cap</span>
        </div>
        <svg class="chart-svg" viewBox="0 0 320 112" role="img" aria-label="Call probability curve from 40% to 100% draw">
          <defs>
            <linearGradient id="riskFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="var(--accent)" stop-opacity="0.28" />
              <stop offset="100%" stop-color="var(--accent)" stop-opacity="0.02" />
            </linearGradient>
          </defs>
          <!-- Comfort Zone Band -->
          <rect x="${bandX1.toFixed(1)}" y="12" width="${(bandX2 - bandX1).toFixed(1)}" height="82" rx="4" fill="var(--green-bg)" opacity="0.68" />
          <text x="${((bandX1 + bandX2) / 2).toFixed(1)}" y="24" text-anchor="middle" font-size="8.5" font-weight="800" fill="var(--green)">COMFORT</text>

          <!-- Baseline Grid -->
          <line x1="18" y1="94" x2="302" y2="94" stroke="var(--chart-grid)" stroke-width="1" />
          <line x1="18" y1="56" x2="302" y2="56" stroke="var(--chart-grid)" stroke-dasharray="3 3" stroke-width="1" />

          <!-- Curve & Fill -->
          <path d="${areaD}" fill="url(#riskFill)" />
          <path d="${pathD}" fill="none" stroke="var(--accent)" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" />

          <!-- Current Slider Dot -->
          <line x1="${cx.toFixed(1)}" y1="${cy.toFixed(1)}" x2="${cx.toFixed(1)}" y2="94" stroke="${drawPctOfCap > 80 ? "var(--red)" : "var(--accent)"}" stroke-dasharray="2 2" stroke-width="1.5" />
          <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="5.5" fill="var(--surface)" stroke="${drawPctOfCap > 80 ? "var(--red)" : "var(--accent)"}" stroke-width="3" />

          <!-- X Labels -->
          <text x="18" y="108" font-size="9" font-weight="700" fill="var(--ink-subtle)">40%</text>
          <text x="${bandX1.toFixed(1)}" y="108" text-anchor="middle" font-size="9" font-weight="700" fill="var(--ink-subtle)">60%</text>
          <text x="${(18 + ((80 - 40) / 60) * 284).toFixed(1)}" y="108" text-anchor="middle" font-size="9" font-weight="700" fill="var(--amber)">80%</text>
          <text x="302" y="108" text-anchor="end" font-size="9" font-weight="700" fill="var(--red)">100%</text>
        </svg>
      </div>
    `;
  }

  /**
   * Collateral Breakdown Mini Stacked Bar (MF/ETF vs Group-1 Shares)
   */
  function renderCollateralMixBar(pm) {
    const mfTotal = pm.holdings
      .filter((h) => h.selected && h.category === "mf_etf")
      .reduce((s, h) => s + h.currentVal, 0);
    const shTotal = pm.holdings
      .filter((h) => h.selected && h.category === "shares")
      .reduce((s, h) => s + h.currentVal, 0);
    const total = Math.max(1, mfTotal + shTotal);
    const mfPct = Math.round((mfTotal / total) * 100);
    const shPct = 100 - mfPct;

    return `
      <div class="card-soft" style="margin-top:10px;">
        <div style="display:flex; justify-content:space-between; font-size:12px; font-weight:700; margin-bottom:6px;">
          <span>Collateral Mix</span>
          <span class="num">${mfPct}% MF/ETF · ${shPct}% Shares</span>
        </div>
        <div class="buffer-bar-track" style="display:flex; height:9px; margin:0;">
          <div style="width:${mfPct}%; background:var(--accent); height:100%;"></div>
          <div style="width:${shPct}%; background:var(--accent-2); height:100%;"></div>
        </div>
      </div>
    `;
  }

  window.SVCharts = {
    renderBufferArcGauge,
    renderDrawRiskCurve,
    renderCollateralMixBar
  };
})();
