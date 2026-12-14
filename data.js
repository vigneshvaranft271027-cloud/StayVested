(() => {
  "use strict";

  // ------------------------------------------------------------
  // 1. Lender Configuration (Config-driven, RBI/SEBI compliant)
  // ------------------------------------------------------------
  const LENDERS = {
    narmada_bank: {
      id: "narmada_bank",
      name: "Narmada Bank Ltd. (Demo)",
      shortName: "Narmada Bank",
      type: "Scheduled Commercial Bank",
      licence: "RBI Demo Reg. No. SCB-2026-041",
      caps: { mf_etf: 0.75, shares: 0.60 },
      interestRatePa: 10.25,
      processingFee: 1500, // + 18% GST
      coolingOffDays: 3,
      cureWindowWorkingDays: 7,
      upiHandle: "narmadabank.las@okdemo",
      grievanceOfficer: {
        name: "Priya Nair",
        email: "grievance@narmadabank-demo.in",
        phone: "+91 22 4000 0199",
        ombudsman: "RBI Integrated Ombudsman (cms.rbi.org.in)"
      }
    },
    sahyadri_nbfc: {
      id: "sahyadri_nbfc",
      name: "Sahyadri Finvest Ltd. (Demo)",
      shortName: "Sahyadri NBFC",
      type: "NBFC (Middle Layer)",
      licence: "RBI Demo Reg. No. N-13.02918",
      caps: { mf_etf: 0.50, shares: 0.50 },
      interestRatePa: 11.75,
      processingFee: 1800,
      coolingOffDays: 3,
      cureWindowWorkingDays: 7,
      upiHandle: "sahyadrifinvest.las@okdemo",
      grievanceOfficer: {
        name: "Rohan Deshmukh",
        email: "nodal@sahyadri-demo.in",
        phone: "+91 22 4880 7700",
        ombudsman: "RBI Integrated Ombudsman (cms.rbi.org.in)"
      }
    }
  };

  // ------------------------------------------------------------
  // 2. Sample Holdings (Demat Shares, Mutual Funds, ETFs + Ineligible)
  // ------------------------------------------------------------
  const SAMPLE_HOLDINGS = [
    {
      id: "h1",
      name: "Parag Parikh Flexi Cap Fund (Direct)",
      category: "mf_etf",
      categoryLabel: "Equity Mutual Fund",
      source: "MFCentral / CAMS",
      baseValue: 550000,
      eligible: true,
      pledgeRef: "CAMS-LIEN-99401"
    },
    {
      id: "h2",
      name: "Nippon India ETF Nifty 50 BeES",
      category: "mf_etf",
      categoryLabel: "Equity ETF",
      source: "CDSL Demat",
      baseValue: 250000,
      eligible: true,
      pledgeRef: "CDSL-PLG-55182"
    },
    {
      id: "h3",
      name: "HDFC Bank Ltd. (Group-1)",
      category: "shares",
      categoryLabel: "Listed Equity Shares",
      source: "CDSL Demat",
      baseValue: 150000,
      eligible: true,
      pledgeRef: "CDSL-PLG-55183"
    },
    {
      id: "h4",
      name: "Infosys Ltd. (Group-1)",
      category: "shares",
      categoryLabel: "Listed Equity Shares",
      source: "CDSL Demat",
      baseValue: 100000,
      eligible: true,
      pledgeRef: "CDSL-PLG-55184"
    },
    {
      id: "h5",
      name: "Axis Long Term Equity ELSS (Lock-in)",
      category: "mf_etf",
      categoryLabel: "Locked-in ELSS",
      source: "MFCentral / CAMS",
      baseValue: 150000,
      eligible: false,
      ineligibleReason: "Under 3-year statutory lock-in; cannot be pledged."
    },
    {
      id: "h6",
      name: "ABC Infra Partly-Paid Rights Shares",
      category: "shares",
      categoryLabel: "Partly-Paid Shares",
      source: "CDSL Demat",
      baseValue: 50000,
      eligible: false,
      ineligibleReason: "Partly-paid shares are barred as collateral under RBI rules."
    }
  ];

  // Spare unpledged holding available for one-tap cure & pre-authorised defence
  const SPARE_CURE_HOLDING = {
    id: "h_spare",
    name: "ICICI Prudential Nifty Next 50 Index Fund",
    category: "mf_etf",
    categoryLabel: "Equity Mutual Fund",
    baseValue: 300000
  };

  // ------------------------------------------------------------
  // 3. Formatting & Portfolio Valuation Engine
  // ------------------------------------------------------------
  const inrFormatter = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });

  function fmtINR(n) {
    const val = Math.round(Number(n) || 0);
    const sign = val < 0 ? "-" : "";
    return `${sign}₹${inrFormatter.format(Math.abs(val))}`;
  }

  function fmtLakh(n) {
    const abs = Math.abs(n);
    if (abs >= 10000000) return `₹${(n / 10000000).toFixed(2)} Cr`;
    if (abs >= 100000) return `₹${(n / 100000).toFixed(2)} L`;
    return fmtINR(n);
  }

  function fmtTime(d) {
    return new Date(d).toLocaleTimeString("en-IN", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit"
    });
  }

  function getPortfolioMetrics(state, deltaPct = state.marketDeltaPct) {
    const lender = LENDERS[state.lenderId];
    const factor = Math.max(0.05, 1 + deltaPct / 100);
    const selectedIds = Array.isArray(state.selectedHoldingIds)
      ? state.selectedHoldingIds
      : SAMPLE_HOLDINGS.filter((h) => h.eligible).map((h) => h.id);

    let baseEligible = 0;
    let baseCap = 0;
    const holdings = SAMPLE_HOLDINGS.map((h) => {
      const capRate = h.eligible ? lender.caps[h.category] : 0;
      const selected = h.eligible && selectedIds.includes(h.id);
      const currentVal = h.baseValue * factor;
      const maxLoan = currentVal * capRate;
      if (selected) {
        baseEligible += h.baseValue;
        baseCap += h.baseValue * capRate;
      }
      return { ...h, selected, capRate, currentVal, maxLoan };
    });

    if (state.extraPledgedBaseValue > 0) {
      const capRate = lender.caps[SPARE_CURE_HOLDING.category];
      baseEligible += state.extraPledgedBaseValue;
      baseCap += state.extraPledgedBaseValue * capRate;
    }

    const currentEligible = baseEligible * factor;
    const currentMaxCap = baseCap * factor;
    const blendedCapRatio = baseEligible > 0 ? baseCap / baseEligible : 0.7;

    // Share of selected portfolio value that is equity shares (for blended call-odds curve)
    const selectedSharesVal = holdings
      .filter((h) => h.selected && h.category === "shares")
      .reduce((s, h) => s + h.baseValue, 0);
    const sharesWeight = baseEligible > 0 ? selectedSharesVal / baseEligible : 0.25;

    return {
      holdings,
      baseEligible,
      baseCap,
      currentEligible,
      currentMaxCap,
      blendedCapRatio,
      sharesWeight
    };
  }

  // Linear interpolation over [x, y] anchor points
  function interpCurve(curve, x) {
    if (x <= curve[0][0]) return curve[0][1];
    const last = curve[curve.length - 1];
    if (x >= last[0]) return last[1];
    for (let i = 0; i < curve.length - 1; i++) {
      const [x0, y0] = curve[i];
      const [x1, y1] = curve[i + 1];
      if (x >= x0 && x <= x1) {
        return y0 + ((x - x0) / (x1 - x0)) * (y1 - y0);
      }
    }
    return last[1];
  }

  // Simulated 1-year call & forced-sale odds interpolated from Business Plan Section 4 Monte Carlo table
  // Shares curve hits ~8% at 60% of cap, ~41% at 80% of cap
  // Diversified funds curve hits ~2% at 60% of cap, ~5% at 73% of cap, ~13% at 80% of cap
  const SHARES_CALL_CURVE = [[40, 2], [60, 8], [70, 21], [80, 41], [90, 66], [100, 96]];
  const FUNDS_CALL_CURVE = [[40, 1], [60, 2], [73, 5], [80, 13], [87, 27], [93, 52], [100, 94]];

  function getSimulatedOdds(drawPctOfCap, sharesWeight = 0.25) {
    const p = Math.max(40, Math.min(100, drawPctOfCap));
    const w = Math.max(0, Math.min(1, sharesWeight));
    const sharesOdds = interpCurve(SHARES_CALL_CURVE, p);
    const fundsOdds = interpCurve(FUNDS_CALL_CURVE, p);
    const callOdds = w * sharesOdds + (1 - w) * fundsOdds;
    const forcedSaleOdds = Math.max(1, Math.round(callOdds * 0.5));
    return {
      callOdds: Math.round(callOdds),
      forcedSaleOdds
    };
  }

  // Effective annualised APR via 12-month IRR on net disbursal (loan minus fee + 18% GST)
  function getAPR(lender, loanAmount) {
    const P = Math.max(10000, loanAmount);
    const gstFee = lender.processingFee * 1.18;
    const netDisbursal = Math.max(1000, P - gstFee);
    const monthlyPmt = P * (lender.interestRatePa / 100 / 12);

    const pvAtRate = (r) => {
      let pv = 0;
      for (let m = 1; m <= 12; m++) {
        const cf = m === 12 ? monthlyPmt + P : monthlyPmt;
        pv += cf / Math.pow(1 + r, m);
      }
      return pv;
    };

    let lo = 0.0001;
    let hi = 0.1;
    for (let iter = 0; iter < 50; iter++) {
      const mid = (lo + hi) / 2;
      if (pvAtRate(mid) > netDisbursal) lo = mid;
      else hi = mid;
    }
    const monthlyIrr = (lo + hi) / 2;
    const annualAprPct = (Math.pow(1 + monthlyIrr, 12) - 1) * 100;
    return annualAprPct.toFixed(2);
  }

  function getLiveLoanStatus(state, deltaPct = state.marketDeltaPct) {
    const pm = getPortfolioMetrics(state, deltaPct);
    const lender = LENDERS[state.lenderId];
    const loan = state.loanBalance;

    if (loan <= 0 || state.loanRepaidClosed) {
      return {
        ...pm,
        lender,
        loan: 0,
        currentLTV: 0,
        bufferUsedPct: 0,
        dropBeforeCallPct: 100,
        cushionRs: pm.currentEligible,
        shortfallRs: 0,
        severity: "green",
        statusWord: "Loan Repaid",
        statusIcon: "✓"
      };
    }

    const currentLTV = loan / pm.currentEligible;
    const baselineLTV = Math.min(pm.blendedCapRatio * 0.95, state.initialLoan / pm.baseEligible);
    const headroomSpan = Math.max(0.01, pm.blendedCapRatio - baselineLTV);
    const rawUsed = ((currentLTV - baselineLTV) / headroomSpan) * 100;
    const bufferUsedPct = Math.max(0, Math.round(rawUsed));

    const callPortfolioThreshold = loan / pm.blendedCapRatio;
    const cushionRs = Math.max(0, pm.currentEligible - callPortfolioThreshold);
    const dropBeforeCallPct = Math.max(0, (1 - loan / pm.currentMaxCap) * 100);
    const shortfallRs = loan > pm.currentMaxCap ? Math.ceil(loan - pm.currentMaxCap) : 0;

    let severity = "green";
    let statusWord = "Healthy Buffer";
    let statusIcon = "✓";

    if (bufferUsedPct >= 100 || currentLTV >= pm.blendedCapRatio) {
      severity = "red";
      statusWord = "Margin Call";
      statusIcon = "!";
    } else if (bufferUsedPct >= 80) {
      severity = "red";
      statusWord = "Red Alert";
      statusIcon = "▲";
    } else if (bufferUsedPct >= 50) {
      severity = "amber";
      statusWord = "Amber Alert";
      statusIcon = "!";
    }

    return {
      ...pm,
      lender,
      loan,
      currentLTV,
      bufferUsedPct,
      dropBeforeCallPct,
      cushionRs,
      shortfallRs,
      severity,
      statusWord,
      statusIcon
    };
  }

  window.SVData = {
    LENDERS,
    SAMPLE_HOLDINGS,
    SPARE_CURE_HOLDING,
    fmtINR,
    fmtLakh,
    fmtTime,
    getPortfolioMetrics,
    getSimulatedOdds,
    getAPR,
    getLiveLoanStatus
  };
})();
