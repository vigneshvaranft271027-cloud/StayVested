(() => {
  "use strict";

  const {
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
  } = window.SVData;

  const {
    renderBufferArcGauge,
    renderDrawRiskCurve,
    renderCollateralMixBar
  } = window.SVCharts;

  // ------------------------------------------------------------
  // 1. Application State
  // ------------------------------------------------------------
  const savedTheme = (() => {
    try {
      return localStorage.getItem("sv_theme") === "dark" ? "dark" : "light";
    } catch {
      return "light";
    }
  })();

  const state = {
    theme: savedTheme,
    screen: "A1", // A1..A10, DASHBOARD
    dashTab: "overview", // overview | cure | stress | docs
    lenderId: "narmada_bank",
    mobile: "+91 98765 43210",
    otpSent: false,
    otpInput: "",
    otpAttempts: 0,
    otpLocked: false,
    resendCountdown: 0,
    consentTerms: false,
    linkDemat: true,
    linkMF: true,
    consentDataShare: false,
    selectedHoldingIds: SAMPLE_HOLDINGS.filter((h) => h.eligible).map((h) => h.id),
    drawPctOfCap: 60, // default 60% of lender cap (60-70% comfort band)
    kycMethod: "aadhaar_otp",
    kycOtpInput: "",
    kycDone: false,
    userUpi: "vignesh.demo@okicici",
    eStamped: false,
    eSigned: false,
    pledgeConfirmed: false,
    disbursed: false,
    disbursalTime: null,
    utrNumber: "UPI41214980421",
    // Active loan state
    loanBalance: 0,
    initialLoan: 0,
    marketDeltaPct: 0, // 0 down to -70
    extraPledgedBaseValue: 0,
    collateralSwapped: false,
    preAuthDefence: false,
    consentWithdrawn: false,
    lastAlertLevel: "ok",
    notifSms: true,
    notifWhatsapp: true,
    languagePref: "en",
    lastUpdated: new Date(),
    alertsLog: [],
    eventLog: [],
    lastCureReceipt: null,
    loanRepaidClosed: false
  };

  let resendTimerId = null;

  const esc = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;"
    }[c]));

  function resetJourneyState() {
    clearInterval(resendTimerId);
    state.otpSent = false;
    state.otpInput = "";
    state.otpAttempts = 0;
    state.otpLocked = false;
    state.resendCountdown = 0;
    state.consentTerms = false;
    state.linkDemat = true;
    state.linkMF = true;
    state.consentDataShare = false;
    state.selectedHoldingIds = SAMPLE_HOLDINGS.filter((h) => h.eligible).map((h) => h.id);
    state.drawPctOfCap = 60;
    state.kycMethod = "aadhaar_otp";
    state.kycOtpInput = "";
    state.kycDone = false;
    state.eStamped = false;
    state.eSigned = false;
    state.pledgeConfirmed = false;
    state.disbursed = false;
    state.disbursalTime = null;
    state.loanBalance = 0;
    state.initialLoan = 0;
    state.marketDeltaPct = 0;
    state.extraPledgedBaseValue = 0;
    state.collateralSwapped = false;
    state.preAuthDefence = false;
    state.consentWithdrawn = false;
    state.lastAlertLevel = "ok";
    state.lastUpdated = new Date();
    state.alertsLog = [];
    state.lastCureReceipt = null;
    state.loanRepaidClosed = false;
  }

  // ------------------------------------------------------------
  // 2. Theme, Logging & Alert Helpers
  // ------------------------------------------------------------
  function applyTheme(theme) {
    state.theme = theme;
    document.documentElement.setAttribute("data-theme", theme);
    try {
      localStorage.setItem("sv_theme", theme);
    } catch {
      // ignore storage failure
    }
    const iconEl = document.getElementById("themeIcon");
    const labelEl = document.getElementById("themeLabel");
    if (iconEl && labelEl) {
      if (theme === "dark") {
        iconEl.textContent = "☀️";
        labelEl.textContent = "Light";
      } else {
        iconEl.textContent = "🌙";
        labelEl.textContent = "Dark Pro";
      }
    }
  }

  function getLender() {
    return LENDERS[state.lenderId];
  }

  function logEvent(name, props = {}) {
    state.eventLog.unshift({
      event: name,
      time: fmtTime(new Date()),
      props
    });
    if (state.eventLog.length > 25) state.eventLog.pop();
  }

  function maybePushAlert(title, message, severity) {
    const latest = state.alertsLog[0];
    if (latest && latest.title === title && latest.message === message) return;
    state.alertsLog.unshift({
      title,
      message,
      severity,
      sentAt: fmtTime(new Date()),
      openedAt: null
    });
  }

  const ALERT_RANK = { ok: 0, amber: 1, red: 2, call: 3 };

  function recordAlertIfNeeded(status) {
    if (status.loan <= 0) {
      state.lastAlertLevel = "ok";
      return;
    }
    const level =
      status.bufferUsedPct >= 100
        ? "call"
        : status.bufferUsedPct >= 80
          ? "red"
          : status.bufferUsedPct >= 50
            ? "amber"
            : "ok";
    const prev = state.lastAlertLevel;
    state.lastAlertLevel = level;
    if (ALERT_RANK[level] <= ALERT_RANK[prev]) return;

    if (level === "call") {
      maybePushAlert(
        "MARGIN CALL NOTICE",
        `Portfolio fell ${Math.abs(state.marketDeltaPct)}%. Shortfall of ${fmtINR(status.shortfallRs)} must be cured within ${status.lender.cureWindowWorkingDays} working days.`,
        "red"
      );
    } else if (level === "red") {
      maybePushAlert(
        "Red Buffer Alert (80%+ used)",
        `Buffer reached 80%+ used. Only ${status.dropBeforeCallPct.toFixed(1)}% market drop room remains before a margin call.`,
        "red"
      );
    } else if (level === "amber") {
      maybePushAlert(
        "Amber Buffer Alert (50%+ used)",
        `Buffer crossed 50% used. Consider adding collateral or part-repaying.`,
        "amber"
      );
    }
  }

  // ------------------------------------------------------------
  // 3. DOM References, Modals & Toast
  // ------------------------------------------------------------
  const appMain = document.getElementById("appMain");
  const progressWrap = document.getElementById("progressWrap");
  const progressStepLabel = document.getElementById("progressStepLabel");
  const progressStepName = document.getElementById("progressStepName");
  const progressFill = document.getElementById("progressFill");
  const progressBar = document.getElementById("progressBar");
  const modalBackdrop = document.getElementById("modalBackdrop");
  const modalTitle = document.getElementById("modalTitle");
  const modalBody = document.getElementById("modalBody");
  const toastEl = document.getElementById("toastEl");
  const footerLenderName = document.getElementById("footerLenderName");

  let toastTimer = null;
  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.hidden = true;
    }, 3000);
  }

  const modalCloseBtn = document.getElementById("modalCloseBtn");
  let lastFocusedEl = null;

  function getModalFocusable() {
    return Array.from(
      modalBackdrop.querySelectorAll(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )
    );
  }

  function openModal(title, html) {
    lastFocusedEl = document.activeElement;
    modalTitle.textContent = title;
    modalBody.innerHTML = html;
    modalBackdrop.hidden = false;
    document.body.style.overflow = "hidden";
    modalCloseBtn.focus();
  }

  function closeModal() {
    modalBackdrop.hidden = true;
    document.body.style.overflow = "";
    if (lastFocusedEl && typeof lastFocusedEl.focus === "function") {
      lastFocusedEl.focus();
    }
    lastFocusedEl = null;
  }

  modalCloseBtn.addEventListener("click", closeModal);
  modalBackdrop.addEventListener("click", (e) => {
    if (e.target === modalBackdrop) closeModal();
  });
  document.addEventListener("keydown", (e) => {
    if (modalBackdrop.hidden) return;
    if (e.key === "Escape") {
      closeModal();
      return;
    }
    if (e.key === "Tab") {
      const focusable = getModalFocusable();
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  });

  document.getElementById("themeToggleBtn").addEventListener("click", () => {
    const next = state.theme === "light" ? "dark" : "light";
    applyTheme(next);
    showToast(next === "dark" ? "Switched to Dark FinTech Pro theme." : "Switched to Crisp Neobank Light theme.");
  });

  function showTrustModal() {
    const lender = getLender();
    openModal(
      "Trust, Compliance & Grievance",
      `
      <div class="callout callout-green" style="margin-bottom:12px;">
        <span class="callout-icon">✓</span>
        <div>
          <strong>Lender-Paid LSP Model</strong><br/>
          StayVested charges the borrower ₹0. The regulated lender pays StayVested a service fee, disburses directly to your bank/UPI, and collects repayments directly.
        </div>
      </div>

      <div class="kv-list" style="margin-bottom:14px;">
        <div class="kv-row"><span>Active Lender</span><strong>${lender.name}</strong></div>
        <div class="kv-row"><span>Lender Type</span><strong>${lender.type}</strong></div>
        <div class="kv-row"><span>Demo Licence</span><strong class="num">${lender.licence}</strong></div>
        <div class="kv-row"><span>RBI LTV Caps</span><strong class="num">${Math.round(lender.caps.shares * 100)}% Shares / ${Math.round(lender.caps.mf_etf * 100)}% MF</strong></div>
        <div class="kv-row"><span>Cooling-Off Exit</span><strong>${lender.coolingOffDays} days (zero penalty)</strong></div>
        <div class="kv-row"><span>Data Residency</span><strong>India (DPDP Consent Log)</strong></div>
      </div>

      <h3>Grievance Redressal Officer</h3>
      <p class="muted" style="margin-bottom:10px;">
        <strong>${lender.grievanceOfficer.name}</strong><br/>
        Email: ${lender.grievanceOfficer.email}<br/>
        Phone: ${lender.grievanceOfficer.phone}<br/>
        Escalation: ${lender.grievanceOfficer.ombudsman}
      </p>

      <div class="card-soft">
        <strong>About This Prototype</strong>
        <p class="small" style="margin:4px 0 0;">
          Built by <strong>Vigneshvaran</strong> for Great Lakes PGPM Fintech (Option 1: Fintech Lending App Prototype). All KYC, pledge, and UPI steps are simulated for evaluation.
        </p>
      </div>
      `
    );
  }

  function showPrivacyModal() {
    const lender = getLender();
    openModal(
      "Terms & DPDP Privacy Notice",
      `
      <div class="kv-list" style="margin-bottom:12px;">
        <div class="kv-row"><span>What is collected</span><strong>Mobile number, KYC status, and read-only holdings snapshot</strong></div>
        <div class="kv-row"><span>Why it is used</span><strong>Check lender LTV eligibility, issue KFS, and monitor margin buffer</strong></div>
        <div class="kv-row"><span>Where it is stored</span><strong>India-hosted servers (simulated demo; no real PII saved)</strong></div>
        <div class="kv-row"><span>How to withdraw</span><strong>Open Docs &amp; Consent anytime to submit a withdrawal request</strong></div>
      </div>
      <div class="callout callout-green" style="margin-bottom:10px;">
        <span class="callout-icon">✓</span>
        <div>
          <strong>Lender-Paid LSP &amp; Zero Advice</strong><br/>
          StayVested charges you ₹0 and never recommends buying, selling, or pledging specific securities.
        </div>
      </div>
      <p class="small" style="margin:0;">
        <strong>Grievance Officer:</strong> ${lender.grievanceOfficer.name} (${lender.grievanceOfficer.email}, ${lender.grievanceOfficer.phone}) · Escalation: ${lender.grievanceOfficer.ombudsman}
      </p>
      `
    );
  }

  function showReviewerGuideModal() {
    openModal(
      "Reviewer Guide (2-Minute Walkthrough)",
      `
      <p class="muted">Everything is simulated with sample holdings so you can evaluate the entire Loan Against Securities journey on any phone.</p>
      <div class="step-list" style="margin-bottom:12px;">
        <div class="step-item">
          <span class="step-num">1</span>
          <div><strong>Full 3-Min Onboarding:</strong> Tap <em>Start 3-Minute Mobile Loan Journey</em>, tick Terms, enter demo OTP <strong>1234</strong>, link holdings, toggle which holdings to pledge/skip on <strong>A4</strong>, test the Comfort-Draw slider on <strong>A5</strong>, review the IRR-based KFS on <strong>A6</strong>, and enforce e-Stamp before e-Sign.</div>
        </div>
        <div class="step-item">
          <span class="step-num">2</span>
          <div><strong>Margin-Call Shield &amp; 1-Tap Cure:</strong> Tap <em>Jump Straight to Margin-Call Shield Demo</em>, trigger Amber/Red/Margin Call, and test 1-tap UPI part-repay, pledging unpledged holdings, collateral swap, or full release.</div>
        </div>
        <div class="step-item">
          <span class="step-num">3</span>
          <div><strong>Themes, Stress &amp; DPDP:</strong> Switch <em>Dark Pro / Light</em> in the topbar (or via <code>?theme=dark</code>), inspect the <code>-10%/-20%/-30%</code> stress test, Pre-Authorised Defence, and DPDP consent withdrawal.</div>
        </div>
      </div>
      <button type="button" class="btn btn-primary btn-sm" id="guideJumpDemoBtn">Jump to Live Margin-Call Demo →</button>
      `
    );
    document.getElementById("guideJumpDemoBtn").addEventListener("click", () => {
      closeModal();
      jumpDirectlyToActiveDemo();
    });
  }

  function showMarginGuideModal() {
    openModal(
      "Margin Calls Explained Simply",
      `
      <p class="muted">When you borrow against shares or mutual funds, your holdings stay invested. If market prices fall, your loan-to-value (LTV) rises toward the lender's regulatory cap.</p>
      <div class="step-list" style="margin-bottom:12px;">
        <div class="step-item">
          <span class="step-num" style="background:var(--green-bg); color:var(--green);">✓</span>
          <div><strong>0%–49% Buffer Used (Safe):</strong> Plenty of room before any alert. Default comfort draw (60–70% of cap) keeps you here.</div>
        </div>
        <div class="step-item">
          <span class="step-num" style="background:var(--amber-bg); color:var(--amber);">!</span>
          <div><strong>50%–79% Buffer Used (Amber Alert):</strong> Early heads-up so you can optionally top up collateral or part-repay calmly.</div>
        </div>
        <div class="step-item">
          <span class="step-num" style="background:var(--red-bg); color:var(--red);">▲</span>
          <div><strong>80%–99% Buffer Used (Red Alert):</strong> High alert. Pre-authorised defence (if enabled) can auto-pledge a spare fund.</div>
        </div>
        <div class="step-item">
          <span class="step-num" style="background:var(--red-bg); color:var(--red);">!</span>
          <div><strong>100% Margin Call:</strong> Lender issues a formal notice with up to <strong>7 working days</strong> to cure via 1-tap UPI part-repay, extra pledge, or collateral swap.</div>
        </div>
      </div>
      <p class="small" style="margin:0;">StayVested never triggers a forced sale; only the regulated lender acts after the statutory written notice window expires.</p>
      `
    );
  }

  function showCalculatorModal() {
    openModal(
      "Quick Eligibility & Comfort Calculator (Illustrative)",
      `
      <p class="muted">Estimate how much you can safely draw based on RBI LTV ceilings. Illustrative only — final offer is shown in the Key Fact Statement.</p>
      <div class="field">
        <label for="calcPortVal">Portfolio Value (₹)</label>
        <input id="calcPortVal" class="input num" type="number" min="50000" step="50000" value="1200000" />
      </div>
      <div class="field">
        <label for="calcType">Collateral &amp; Lender Type</label>
        <select id="calcType" class="input">
          <option value="bank_mf">Equity Mutual Funds / ETFs · Bank (75% LTV)</option>
          <option value="bank_sh">Listed Group-1 Shares · Bank (60% LTV)</option>
          <option value="nbfc_sh">Listed Group-1 Shares · NBFC (50% LTV)</option>
        </select>
      </div>
      <div id="calcOutput" class="card-soft"></div>
      `
    );

    const valInput = document.getElementById("calcPortVal");
    const typeSelect = document.getElementById("calcType");
    const out = document.getElementById("calcOutput");

    const updateCalc = () => {
      const pv = Math.max(0, Number(valInput.value) || 0);
      const t = typeSelect.value;
      const cap = t === "bank_mf" ? 0.75 : t === "bank_sh" ? 0.60 : 0.50;
      const maxCredit = pv * cap;
      const comfortDraw = maxCredit * 0.65;
      const odds = getSimulatedOdds(65, t === "bank_mf" ? 0 : 1);
      out.innerHTML = `
        <div class="kv-list">
          <div class="kv-row"><span>Regulatory Cap (${Math.round(cap * 100)}%)</span><strong class="num">${fmtINR(maxCredit)}</strong></div>
          <div class="kv-row"><span>Recommended Comfort Draw (65% of cap)</span><strong class="num" style="color:var(--accent-soft-ink);">${fmtINR(comfortDraw)}</strong></div>
          <div class="kv-row"><span>Simulated 1-Yr Call / Forced-Sale Odds</span><strong class="num">${odds.callOdds}% / ${odds.forcedSaleOdds}%</strong></div>
        </div>
      `;
    };
    valInput.addEventListener("input", updateCalc);
    typeSelect.addEventListener("change", updateCalc);
    updateCalc();
  }

  document.getElementById("openTrustBtn").addEventListener("click", showTrustModal);
  document.getElementById("footerGrievanceBtn").addEventListener("click", showTrustModal);
  document.getElementById("brandHomeBtn").addEventListener("click", () => {
    goToScreen("A1");
  });

  // ------------------------------------------------------------
  // 4. Navigation & Progress Rail
  // ------------------------------------------------------------
  const STEP_META = {
    A2: { step: 1, name: "Sign up & Consent" },
    A3: { step: 2, name: "Link Holdings" },
    A4: { step: 3, name: "Eligible Credit" },
    A5: { step: 4, name: "Comfort Draw" },
    A6: { step: 5, name: "Offer & KFS" },
    A7: { step: 6, name: "e-KYC & UPI" },
    A8: { step: 7, name: "e-Stamp, e-Sign & Pledge" }
  };

  function goToScreen(screenName) {
    state.screen = screenName;
    window.scrollTo({ top: 0, behavior: "smooth" });
    render();
  }

  function jumpDirectlyToActiveDemo() {
    resetJourneyState();
    const pm = getPortfolioMetrics(state, 0);
    state.drawPctOfCap = 60;
    state.initialLoan = Math.round((pm.baseCap * 0.60) / 1000) * 1000;
    state.loanBalance = state.initialLoan;
    state.eStamped = true;
    state.eSigned = true;
    state.pledgeConfirmed = true;
    state.disbursed = true;
    state.disbursalTime = new Date();
    state.dashTab = "overview";
    state.lastUpdated = new Date();
    logEvent("demo_jump_dashboard", { loan: state.loanBalance });
    goToScreen("DASHBOARD");
  }

  // ------------------------------------------------------------
  // 5. Master Render Router
  // ------------------------------------------------------------
  function render() {
    document.body.classList.toggle("is-dashboard", state.screen === "DASHBOARD");
    footerLenderName.textContent = getLender().name;

    const meta = STEP_META[state.screen];
    if (meta) {
      progressWrap.hidden = false;
      progressStepLabel.textContent = `Step ${meta.step} of 7`;
      progressStepName.textContent = meta.name;
      progressBar.setAttribute("aria-valuenow", String(meta.step));
      progressFill.style.width = `${Math.round((meta.step / 7) * 100)}%`;
    } else {
      progressWrap.hidden = true;
    }

    switch (state.screen) {
      case "A1":
        renderA1();
        break;
      case "A2":
        renderA2();
        break;
      case "A3":
        renderA3();
        break;
      case "A4":
        renderA4();
        break;
      case "A5":
        renderA5();
        break;
      case "A6":
        renderA6();
        break;
      case "A7":
        renderA7();
        break;
      case "A8":
        renderA8_A9();
        break;
      case "A10":
        renderA10();
        break;
      case "DASHBOARD":
        renderDashboard();
        break;
      default:
        renderA1();
    }
  }

  // ------------------------------------------------------------
  // Screen A1: Welcome & About (First Screen Requirements)
  // ------------------------------------------------------------
  function renderA1() {
    const pm = getPortfolioMetrics(state, 0);
    const sampleComfort = Math.round((pm.baseCap * 0.60) / 1000) * 1000;
    const sampleOdds = getSimulatedOdds(60, pm.sharesWeight);
    const hasActiveLoan = state.disbursed && state.loanBalance > 0 && !state.loanRepaidClosed;

    appMain.innerHTML = `
      <section class="hero-card">
        <div class="hero-pills">
          <span class="hero-pill">Option 1: Fintech Lending App</span>
          <span class="hero-pill">Simulated Prototype</span>
        </div>
        <h1>StayVested — Borrow Without Selling Your Investments</h1>
        <p class="hero-sub">
          Unlock instant liquidity against Indian mutual funds, ETFs, and Group-1 shares from a regulated lender — backed by a live margin-call buffer shield and 1-tap cures.
        </p>
        <div class="hero-meta-strip">
          <span>Built by: <strong>Vigneshvaran</strong></span>
          <span>Target user: <strong>Indian retail investor</strong></span>
        </div>
      </section>

      ${
        hasActiveLoan
          ? `<div class="callout callout-green">
               <span class="callout-icon">✓</span>
               <div style="flex:1;">
                 <strong>Active Loan Preserved (${fmtINR(state.loanBalance)})</strong><br/>
                 Your live simulated loan with ${getLender().shortName} is still open.
                 <div style="margin-top:8px;">
                   <button type="button" class="btn btn-primary btn-sm" id="resumeActiveLoanBtn">Resume Live Loan Dashboard →</button>
                 </div>
               </div>
             </div>`
          : ""
      }

      <!-- Dribbble Quick Snapshot Bento -->
      <section class="card">
        <div class="metric-grid" style="margin-bottom:12px;">
          <div class="metric-box">
            <div class="metric-label">Sample Portfolio</div>
            <div class="metric-val num">${fmtLakh(pm.baseEligible)}</div>
            <div class="small">Eligible MFs, ETFs &amp; Shares</div>
          </div>
          <div class="metric-box">
            <div class="metric-label">Comfort Credit Line</div>
            <div class="metric-val num" style="color:var(--accent-soft-ink);">${fmtINR(sampleComfort)}</div>
            <div class="small">60% of cap · Only ${sampleOdds.callOdds}% call odds</div>
          </div>
        </div>

        <button type="button" class="btn btn-primary" id="startJourneyBtn" style="margin-bottom:9px;">
          ${hasActiveLoan ? "Start Fresh 3-Minute Loan Journey →" : "Start 3-Minute Mobile Loan Journey →"}
        </button>
        <button type="button" class="btn btn-secondary" id="jumpDemoBtn" style="margin-bottom:9px;">
          Jump Straight to Margin-Call Shield Demo
        </button>
        <div class="btn-row" style="margin-bottom:8px;">
          <button type="button" class="btn btn-indigo btn-sm" id="openCalcBtn">Credit Calculator</button>
          <button type="button" class="btn btn-secondary btn-sm" id="openGuideBtn">How Margin Calls Work</button>
        </div>
        <button type="button" class="btn btn-secondary btn-sm" id="openReviewerGuideBtn">
          Reviewer Guide (2-Min Walkthrough)
        </button>
      </section>

      <section class="card">
        <h2>How StayVested Works</h2>
        <div class="step-list">
          <div class="step-item">
            <span class="step-num">1</span>
            <div>
              <strong>Link holdings &amp; pick a comfort draw:</strong> Compare bank (75% MF / 60% shares) vs NBFC caps and stay inside the 60–70% low-call zone.
            </div>
          </div>
          <div class="step-item">
            <span class="step-num">2</span>
            <div>
              <strong>Review Key Fact Statement &amp; verify:</strong> Transparent all-in APR, 3-day cooling-off exit, simulated Aadhaar OTP e-KYC, e-stamp, and e-sign.
            </div>
          </div>
          <div class="step-item">
            <span class="step-num">3</span>
            <div>
              <strong>Receive UPI payout &amp; test market drops:</strong> Simulate market crashes on the live buffer gauge and cure margin calls in 1 tap.
            </div>
          </div>
        </div>
      </section>

      <div class="callout callout-green">
        <span class="callout-icon">✓</span>
        <div>
          <strong>Zero StayVested fee · Lender pays</strong><br/>
          All funds move straight between the regulated lender and your bank account.
        </div>
      </div>
    `;

    document.getElementById("startJourneyBtn").addEventListener("click", () => {
      resetJourneyState();
      logEvent("journey_started");
      goToScreen("A2");
    });

    const resumeBtn = document.getElementById("resumeActiveLoanBtn");
    if (resumeBtn) {
      resumeBtn.addEventListener("click", () => goToScreen("DASHBOARD"));
    }
    document.getElementById("jumpDemoBtn").addEventListener("click", jumpDirectlyToActiveDemo);
    document.getElementById("openCalcBtn").addEventListener("click", showCalculatorModal);
    document.getElementById("openGuideBtn").addEventListener("click", showMarginGuideModal);
    document.getElementById("openReviewerGuideBtn").addEventListener("click", showReviewerGuideModal);
  }

  // ------------------------------------------------------------
  // Screen A2: Sign-up (Mobile OTP + 5-Attempt Lock + Consent)
  // ------------------------------------------------------------
  function startResendTimer() {
    clearInterval(resendTimerId);
    state.resendCountdown = 30;
    resendTimerId = setInterval(() => {
      state.resendCountdown -= 1;
      const el = document.getElementById("resendBtn");
      if (el) {
        if (state.resendCountdown > 0) {
          el.textContent = `Resend OTP (${state.resendCountdown}s)`;
          el.disabled = true;
        } else {
          el.textContent = "Resend OTP";
          el.disabled = false;
          clearInterval(resendTimerId);
        }
      } else {
        clearInterval(resendTimerId);
      }
    }, 1000);
  }

  function renderA2() {
    appMain.innerHTML = `
      <section class="card">
        <h2>Sign Up with Mobile OTP</h2>
        <p class="muted">Simulated verification for your StayVested demo session. No real SMS is sent.</p>

        <div class="field">
          <label for="mobileInput">Mobile Number</label>
          <input id="mobileInput" class="input num" type="tel" value="${esc(state.mobile)}" placeholder="+91 98765 43210" />
        </div>

        <label class="check-row">
          <input type="checkbox" id="consentTermsChk" ${state.consentTerms ? "checked" : ""} />
          <span>
            I agree to StayVested's Terms and DPDP Privacy Notice (India data storage).
            <button type="button" class="link-btn" id="readPrivacyBtn">Read Terms and Privacy Notice</button>
          </span>
        </label>

        ${
          !state.otpSent
            ? `<button type="button" class="btn btn-primary" id="sendOtpBtn">Send Demo OTP (1234) →</button>`
            : `
            <div class="card-soft" style="margin-bottom:12px;">
              <div class="field" style="margin-bottom:8px;">
                <label for="otpInput">Enter 4-Digit Demo OTP (use <strong>1234</strong>)</label>
                <input id="otpInput" class="input num" type="text" maxlength="4" value="${esc(state.otpInput)}" placeholder="1234" ${state.otpLocked ? "disabled" : ""} />
              </div>
              <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
                <span class="small">Attempts: ${state.otpAttempts}/5</span>
                <button type="button" class="link-btn" id="resendBtn" ${state.resendCountdown > 0 || state.otpLocked ? "disabled" : ""}>
                  ${state.resendCountdown > 0 ? `Resend OTP (${state.resendCountdown}s)` : "Resend OTP"}
                </button>
              </div>
            </div>

            ${
              state.otpLocked
                ? `<div class="callout callout-red" style="margin-bottom:10px;">
                     <span class="callout-icon">!</span>
                     <div><strong>OTP locked after 5 failed attempts.</strong> Reset the demo OTP below to continue.</div>
                   </div>
                   <button type="button" class="btn btn-secondary" id="unlockOtpBtn">Reset Demo OTP Lock</button>`
                : `<button type="button" class="btn btn-primary" id="verifyOtpBtn">Verify &amp; Continue →</button>`
            }
          `
        }
      </section>
    `;

    document.getElementById("mobileInput").addEventListener("input", (e) => {
      state.mobile = e.target.value;
    });
    document.getElementById("consentTermsChk").addEventListener("change", (e) => {
      state.consentTerms = e.target.checked;
    });
    document.getElementById("readPrivacyBtn").addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      showPrivacyModal();
    });

    const sendBtn = document.getElementById("sendOtpBtn");
    if (sendBtn) {
      sendBtn.addEventListener("click", () => {
        if (!state.consentTerms) {
          showToast("Please accept Terms & Privacy Notice first.");
          return;
        }
        state.otpSent = true;
        state.otpInput = "1234";
        startResendTimer();
        showToast("Demo OTP 1234 ready.");
        render();
      });
    }

    const otpEl = document.getElementById("otpInput");
    if (otpEl) {
      otpEl.addEventListener("input", (e) => {
        state.otpInput = e.target.value;
      });
    }

    const resendBtn = document.getElementById("resendBtn");
    if (resendBtn) {
      resendBtn.addEventListener("click", () => {
        state.otpInput = "1234";
        startResendTimer();
        showToast("Demo OTP resent: 1234");
        render();
      });
    }

    const unlockBtn = document.getElementById("unlockOtpBtn");
    if (unlockBtn) {
      unlockBtn.addEventListener("click", () => {
        state.otpAttempts = 0;
        state.otpLocked = false;
        state.otpInput = "1234";
        render();
      });
    }

    const verifyBtn = document.getElementById("verifyOtpBtn");
    if (verifyBtn) {
      verifyBtn.addEventListener("click", () => {
        if (!state.consentTerms) {
          showToast("Please accept Terms & Privacy Notice.");
          return;
        }
        if (state.otpInput.trim() === "1234") {
          clearInterval(resendTimerId);
          logEvent("signup_verified");
          goToScreen("A3");
        } else {
          state.otpAttempts += 1;
          if (state.otpAttempts >= 5) state.otpLocked = true;
          showToast("Invalid demo OTP. Enter 1234.");
          render();
        }
      });
    }
  }

  // ------------------------------------------------------------
  // Screen A3: Link Holdings (DPDP Data Consent)
  // ------------------------------------------------------------
  function renderA3() {
    appMain.innerHTML = `
      <section class="card">
        <h2>Link Holdings (Read-Only View)</h2>
        <p class="muted">Select the investment accounts you want the lender to evaluate for instant credit eligibility.</p>

        <label class="check-row">
          <input type="checkbox" id="linkMFChk" ${state.linkMF ? "checked" : ""} />
          <div>
            <strong>MFCentral / CAMS Mutual Funds</strong><br/>
            <span class="small">Fetches folio balances and lien-eligibility flags.</span>
          </div>
        </label>

        <label class="check-row">
          <input type="checkbox" id="linkDematChk" ${state.linkDemat ? "checked" : ""} />
          <div>
            <strong>CDSL Demat Account (ETFs &amp; Shares)</strong><br/>
            <span class="small">Reads Group-1 shares &amp; ETF units; excludes locked-in/partly-paid stock.</span>
          </div>
        </label>

        <div class="card-soft" style="margin-bottom:12px;">
          <strong>DPDP Data-Use Summary</strong>
          <ul class="small" style="margin:6px 0 0; padding-left:18px;">
            <li><strong>What is shared:</strong> Read-only holdings snapshot &amp; ISIN valuation.</li>
            <li><strong>Why:</strong> Compute lender LTV cap and monitor margin buffer.</li>
            <li><strong>Control:</strong> Withdraw consent anytime after loan closure in Docs &amp; Consent.</li>
          </ul>
        </div>

        <label class="check-row">
          <input type="checkbox" id="consentDataChk" ${state.consentDataShare ? "checked" : ""} />
          <span>I give explicit consent to fetch my read-only holdings snapshot.</span>
        </label>

        <div class="btn-row">
          <button type="button" class="btn btn-secondary" id="a3BackBtn">← Back</button>
          <button type="button" class="btn btn-primary" id="a3NextBtn">Fetch Holdings →</button>
        </div>
      </section>
    `;

    document.getElementById("linkMFChk").addEventListener("change", (e) => (state.linkMF = e.target.checked));
    document.getElementById("linkDematChk").addEventListener("change", (e) => (state.linkDemat = e.target.checked));
    document.getElementById("consentDataChk").addEventListener("change", (e) => (state.consentDataShare = e.target.checked));
    document.getElementById("a3BackBtn").addEventListener("click", () => goToScreen("A2"));
    document.getElementById("a3NextBtn").addEventListener("click", () => {
      if (!state.consentDataShare || (!state.linkMF && !state.linkDemat)) {
        showToast("Select at least one account and confirm data consent.");
        return;
      }
      logEvent("holdings_linked", { mf: state.linkMF, demat: state.linkDemat });
      goToScreen("A4");
    });
  }

  // ------------------------------------------------------------
  // Screen A4: Eligible Credit, Lender Switcher & Pledge Selection
  // ------------------------------------------------------------
  function renderA4() {
    const lender = getLender();
    const pm = getPortfolioMetrics(state, 0);
    const eligibleHoldings = pm.holdings.filter((h) => h.eligible);
    const selectedCount = eligibleHoldings.filter((h) => h.selected).length;

    appMain.innerHTML = `
      <section class="card">
        <h2>Select Regulated Lender &amp; Collateral</h2>
        <p class="muted">StayVested is lender-neutral. Choose which eligible holdings to pledge — unchecked holdings stay completely free.</p>

        <div class="lender-grid">
          ${Object.values(LENDERS)
            .map(
              (l) => `
            <button type="button" class="lender-pill ${l.id === state.lenderId ? "selected" : ""}" data-lender="${l.id}">
              <div style="font-size:13px; font-weight:800;">${l.shortName}</div>
              <div class="small">${l.type}</div>
              <div class="small num" style="margin-top:4px; font-weight:800; color:var(--accent-soft-ink);">
                ${Math.round(l.caps.mf_etf * 100)}% MF · ${Math.round(l.caps.shares * 100)}% Shares · ${l.interestRatePa}% p.a.
              </div>
            </button>
          `
            )
            .join("")}
        </div>

        <div class="metric-grid">
          <div class="metric-box">
            <div class="metric-label">Selected to Pledge (${selectedCount}/${eligibleHoldings.length})</div>
            <div class="metric-val num">${fmtINR(pm.baseEligible)}</div>
          </div>
          <div class="metric-box">
            <div class="metric-label">Max Regulatory Cap</div>
            <div class="metric-val num" style="color:var(--accent-soft-ink);">${fmtINR(pm.baseCap)}</div>
          </div>
        </div>
        ${selectedCount > 0 ? renderCollateralMixBar(pm) : ""}
      </section>

      <section class="card">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:4px;">
          <h3 style="margin:0;">Choose Which Holdings to Pledge</h3>
          <div style="display:flex; gap:10px;">
            <button type="button" class="link-btn" id="selectAllHoldingsBtn">Select All</button>
            <button type="button" class="link-btn" id="clearAllHoldingsBtn">Clear</button>
          </div>
        </div>
        <p class="small" style="margin:0 0 10px;">Illustrative sample holdings (demo only — not live brokerage data).</p>

        ${pm.holdings
          .map((h) => {
            if (!h.eligible) {
              return `
                <div class="holding-item is-ineligible">
                  <div class="holding-top">
                    <div>
                      <div class="holding-name">${h.name}</div>
                      <div class="holding-sub">${h.categoryLabel} · ${h.source}</div>
                    </div>
                    <div style="text-align:right;">
                      <div class="num" style="font-weight:800; font-size:13.5px;">${fmtINR(h.baseValue)}</div>
                      <span class="status-badge status-red" style="padding:2px 8px; font-size:11px; margin-top:3px;">✕ Excluded</span>
                    </div>
                  </div>
                  <p class="small" style="margin:6px 0 0; color:var(--red);">${h.ineligibleReason}</p>
                </div>
              `;
            }
            return `
              <label class="holding-item is-selectable ${h.selected ? "is-selected" : "is-unselected"}">
                <div class="holding-check-wrap">
                  <input type="checkbox" class="holding-check" data-holding-id="${h.id}" ${h.selected ? "checked" : ""} />
                  <div style="flex:1; min-width:0;">
                    <div class="holding-top">
                      <div class="holding-name">${h.name}</div>
                      <div class="num" style="font-weight:800; font-size:13.5px; flex-shrink:0;">${fmtINR(h.baseValue)}</div>
                    </div>
                    <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; flex-wrap:wrap; margin-top:5px;">
                      <span class="holding-sub" style="margin-top:0;">${h.categoryLabel} · ${h.source}</span>
                      <span class="status-badge ${h.selected ? "status-green" : "status-amber"}" style="padding:2px 8px; font-size:11px;">
                        ${h.selected ? `✓ Pledge (${Math.round(h.capRate * 100)}% = ${fmtINR(h.maxLoan)})` : `Not Pledged (${Math.round(h.capRate * 100)}% Cap)`}
                      </span>
                    </div>
                  </div>
                </div>
              </label>
            `;
          })
          .join("")}

        ${
          selectedCount === 0
            ? `<div class="callout callout-amber" style="margin-bottom:10px;">
                 <span class="callout-icon">!</span>
                 <div>Select at least one eligible holding above to calculate your credit line and continue.</div>
               </div>`
            : ""
        }

        <div class="btn-row" style="margin-top:10px;">
          <button type="button" class="btn btn-secondary" id="a4BackBtn">← Back</button>
          <button type="button" class="btn btn-primary" id="a4NextBtn" ${selectedCount === 0 ? "disabled" : ""}>Choose Draw →</button>
        </div>
      </section>
    `;

    document.querySelectorAll(".lender-pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.lenderId = btn.getAttribute("data-lender");
        render();
      });
    });

    document.querySelectorAll(".holding-check").forEach((chk) => {
      chk.addEventListener("change", (e) => {
        const id = e.target.getAttribute("data-holding-id");
        if (e.target.checked) {
          if (!state.selectedHoldingIds.includes(id)) {
            state.selectedHoldingIds.push(id);
          }
        } else {
          state.selectedHoldingIds = state.selectedHoldingIds.filter((x) => x !== id);
        }
        render();
      });
    });

    document.getElementById("selectAllHoldingsBtn").addEventListener("click", () => {
      state.selectedHoldingIds = SAMPLE_HOLDINGS.filter((h) => h.eligible).map((h) => h.id);
      render();
    });

    document.getElementById("clearAllHoldingsBtn").addEventListener("click", () => {
      state.selectedHoldingIds = [];
      render();
    });

    document.getElementById("a4BackBtn").addEventListener("click", () => goToScreen("A3"));
    document.getElementById("a4NextBtn").addEventListener("click", () => {
      logEvent("collateral_selected", { count: selectedCount, ids: state.selectedHoldingIds });
      goToScreen("A5");
    });
  }

  // ------------------------------------------------------------
  // Screen A5: Comfort-Draw Advisor (In-place slider + Blended Odds)
  // ------------------------------------------------------------
  function renderA5() {
    const lender = getLender();
    const pm = getPortfolioMetrics(state, 0);

    const topHTML = () => {
      const chosenLoan = Math.round((pm.baseCap * (state.drawPctOfCap / 100)) / 1000) * 1000;
      const isHighRisk = state.drawPctOfCap > 80;
      const isComfort = state.drawPctOfCap >= 60 && state.drawPctOfCap <= 70;
      return `
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:6px;">
          <h2 style="margin:0;">Comfort-Draw Advisor</h2>
          <span class="status-badge ${isHighRisk ? "status-red" : isComfort ? "status-green" : "status-amber"}">
            ${isHighRisk ? "▲ High Call Risk" : isComfort ? "✓ Comfort Band" : "! Custom Draw"}
          </span>
        </div>
        <p class="muted">Borrowing 100% of the cap causes a 94%+ call rate within a year. Staying inside 60–70% protects your holdings.</p>

        <div class="card-soft" style="text-align:center; margin-bottom:10px;">
          <div class="small">Selected Loan Amount (${state.drawPctOfCap}% of ${lender.shortName} cap)</div>
          <div style="font-size:28px; font-weight:800; color:var(--accent-soft-ink);" class="num">${fmtINR(chosenLoan)}</div>
          <div class="small">Max allowed cap: <strong class="num">${fmtINR(pm.baseCap)}</strong></div>
        </div>
      `;
    };

    const bottomHTML = () => {
      const chosenLoan = Math.round((pm.baseCap * (state.drawPctOfCap / 100)) / 1000) * 1000;
      const dropRoomPct = ((1 - chosenLoan / Math.max(1, pm.baseCap)) * 100).toFixed(1);
      const odds = getSimulatedOdds(state.drawPctOfCap, pm.sharesWeight);
      const isHighRisk = state.drawPctOfCap > 80;
      return `
        ${renderDrawRiskCurve(state.drawPctOfCap, pm.sharesWeight)}

        <div class="metric-grid-3" style="margin-bottom:10px;">
          <div class="metric-box">
            <div class="metric-label">Drop Room</div>
            <div class="metric-val num">${dropRoomPct}%</div>
          </div>
          <div class="metric-box">
            <div class="metric-label">1-Yr Call Odds</div>
            <div class="metric-val num" style="color:${isHighRisk ? "var(--red)" : "var(--ink)"};">${odds.callOdds}%</div>
          </div>
          <div class="metric-box">
            <div class="metric-label">Forced Sale</div>
            <div class="metric-val num" style="color:${isHighRisk ? "var(--red)" : "var(--ink)"};">${odds.forcedSaleOdds}%</div>
          </div>
        </div>

        ${
          isHighRisk
            ? `<div class="callout callout-red" style="margin-bottom:10px;">
                 <span class="callout-icon">▲</span>
                 <div><strong>Warning: Drawing above 80% of cap</strong> leaves only ${dropRoomPct}% drop room before a margin call. Consider sliding back to 60–70%.</div>
               </div>`
            : `<div class="callout callout-green" style="margin-bottom:10px;">
                 <span class="callout-icon">✓</span>
                 <div><strong>Smart cushion:</strong> Your holdings can absorb a <strong>${dropRoomPct}%</strong> market fall before hitting ${lender.shortName}'s cap.</div>
               </div>`
        }
      `;
    };

    appMain.innerHTML = `
      <section class="card">
        <div id="a5Top">${topHTML()}</div>
        <div class="slider-wrap" style="margin-bottom:10px;">
          <input id="drawSlider" type="range" min="40" max="100" step="5" value="${state.drawPctOfCap}" aria-label="Draw percentage of lender cap" />
          <div class="slider-labels">
            <span>40% Ultra-Safe</span>
            <span>60–70% Comfort</span>
            <span>80%+ Caution</span>
            <span>100% Max</span>
          </div>
        </div>
        <div id="a5Bottom">${bottomHTML()}</div>
        <div class="btn-row">
          <button type="button" class="btn btn-secondary" id="a5BackBtn">← Back</button>
          <button type="button" class="btn btn-primary" id="a5NextBtn">Review Offer &amp; KFS →</button>
        </div>
      </section>
    `;

    const a5Top = document.getElementById("a5Top");
    const a5Bottom = document.getElementById("a5Bottom");
    document.getElementById("drawSlider").addEventListener("input", (e) => {
      state.drawPctOfCap = Number(e.target.value);
      a5Top.innerHTML = topHTML();
      a5Bottom.innerHTML = bottomHTML();
    });
    document.getElementById("a5BackBtn").addEventListener("click", () => goToScreen("A4"));
    document.getElementById("a5NextBtn").addEventListener("click", () => {
      const freshLoan = Math.round((pm.baseCap * (state.drawPctOfCap / 100)) / 1000) * 1000;
      state.initialLoan = freshLoan;
      state.loanBalance = freshLoan;
      logEvent("draw_selected", { drawPctOfCap: state.drawPctOfCap, amount: freshLoan });
      goToScreen("A6");
    });
  }

  // ------------------------------------------------------------
  // Screen A6: Mandatory Key Fact Statement (KFS)
  // ------------------------------------------------------------
  function renderA6() {
    const lender = getLender();
    const loan = state.initialLoan;
    const gstFee = Math.round(lender.processingFee * 1.18);
    const netDisbursal = loan - gstFee;
    const apr = getAPR(lender, loan);
    const estTotalInterest = Math.round(loan * (lender.interestRatePa / 100));
    const estTotalPayable = loan + estTotalInterest + gstFee;

    appMain.innerHTML = `
      <section class="card">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:6px;">
          <h2 style="margin:0;">Key Fact Statement (KFS)</h2>
          <span class="status-badge status-indigo">Mandatory RBI KFS</span>
        </div>
        <p class="muted">All figures are transparent before you sign. StayVested charges you ₹0.</p>

        <div class="card-soft" style="margin-bottom:12px;">
          <div class="kv-list">
            <div class="kv-row"><span>Regulated Lender</span><strong>${lender.name}</strong></div>
            <div class="kv-row"><span>Lender Licence</span><strong class="num">${lender.licence}</strong></div>
            <div class="kv-row"><span>Service Provider</span><strong>StayVested (paid by lender; ₹0 to borrower)</strong></div>
            <div class="kv-row"><span>Sanctioned Loan Amount</span><strong class="num">${fmtINR(loan)}</strong></div>
            <div class="kv-row"><span>Interest Rate (Reducing p.a.)</span><strong class="num">${lender.interestRatePa.toFixed(2)}% p.a.</strong></div>
            <div class="kv-row"><span>Processing Fee (incl. 18% GST)</span><strong class="num">${fmtINR(gstFee)}</strong></div>
            <div class="kv-row"><span>All-in APR (12M IRR Basis)</span><strong class="num" style="color:var(--accent-soft-ink);">${apr}% p.a.</strong></div>
            <div class="kv-row"><span>APR Method</span><span class="small" style="text-align:right;">Annualised monthly IRR on net disbursal after fee &amp; GST</span></div>
            <div class="kv-row"><span>Net Disbursal to Bank / UPI</span><strong class="num">${fmtINR(netDisbursal)}</strong></div>
            <div class="kv-row"><span>Est. 12M Interest / Total Payable</span><strong class="num">${fmtINR(estTotalInterest)} / ${fmtINR(estTotalPayable)}</strong></div>
            <div class="kv-row"><span>Tenure &amp; Repayment</span><strong>12M Revolving (Interest Monthly)</strong></div>
            <div class="kv-row"><span>Penal Charges</span><span class="small" style="text-align:right;">Reasonable flat fee on overdue dues only; no penal interest or compounding</span></div>
            <div class="kv-row"><span>Cooling-Off Exit Window</span><strong>${lender.coolingOffDays} days (Zero foreclosure fee)</strong></div>
            <div class="kv-row"><span>Margin-Call Cure Window</span><strong>Up to ${lender.cureWindowWorkingDays} working days</strong></div>
            <div class="kv-row"><span>Grievance Officer</span><strong>${lender.grievanceOfficer.name} (${lender.grievanceOfficer.phone})</strong></div>
          </div>
        </div>

        <button type="button" class="btn btn-secondary btn-sm" id="downloadKfsBtn" style="margin-bottom:10px;">
          ⬇ Download KFS Summary (.txt)
        </button>

        <div class="btn-row">
          <button type="button" class="btn btn-secondary" id="a6BackBtn">← Adjust Draw</button>
          <button type="button" class="btn btn-primary" id="a6NextBtn">Accept &amp; Verify KYC →</button>
        </div>
      </section>
    `;

    document.getElementById("downloadKfsBtn").addEventListener("click", () => {
      const text = [
        "STAYVESTED — KEY FACT STATEMENT (SIMULATED DEMO)",
        `Lender: ${lender.name} (${lender.licence})`,
        "Service Provider: StayVested (paid by lender; ₹0 to borrower)",
        `Sanctioned Amount: ${fmtINR(loan)}`,
        `Interest Rate: ${lender.interestRatePa.toFixed(2)}% p.a.`,
        `Processing Fee (incl. GST): ${fmtINR(gstFee)}`,
        `All-in APR (12M IRR Basis): ${apr}% p.a.`,
        `Est. 12M Interest: ${fmtINR(estTotalInterest)} | Est. Total Payable: ${fmtINR(estTotalPayable)}`,
        "Penal Charges: Reasonable flat fee on overdue dues only; no penal interest or compounding",
        `Cooling-off Exit: ${lender.coolingOffDays} days`,
        `Cure Window: ${lender.cureWindowWorkingDays} working days`,
        `Grievance Officer: ${lender.grievanceOfficer.name} | ${lender.grievanceOfficer.email}`
      ].join("\n");
      const blob = new Blob([text], { type: "text/plain" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "StayVested_KFS_Demo.txt";
      a.click();
      URL.revokeObjectURL(url);
      showToast("KFS summary downloaded.");
    });

    document.getElementById("a6BackBtn").addEventListener("click", () => goToScreen("A5"));
    document.getElementById("a6NextBtn").addEventListener("click", () => {
      logEvent("kfs_accepted", { apr, loan });
      goToScreen("A7");
    });
  }

  // ------------------------------------------------------------
  // Screen A7: Identity Verification (Aadhaar OTP / Video KYC)
  // ------------------------------------------------------------
  function renderA7() {
    const lender = getLender();
    appMain.innerHTML = `
      <section class="card">
        <h2>Identity &amp; Bank Verification</h2>
        <p class="muted">Completed under ${lender.shortName}'s RBI KYC policy. Simulated only — no real Aadhaar or bank data stored.</p>

        <label class="check-row">
          <input type="radio" name="kycMethod" value="aadhaar_otp" ${state.kycMethod === "aadhaar_otp" ? "checked" : ""} />
          <div>
            <strong>Aadhaar OTP e-KYC (Instant)</strong><br/>
            <span class="small">Simulated UIDAI OTP verification + penny-drop bank check.</span>
          </div>
        </label>

        <label class="check-row">
          <input type="radio" name="kycMethod" value="video_kyc" ${state.kycMethod === "video_kyc" ? "checked" : ""} />
          <div>
            <strong>Video KYC (Agent-assisted)</strong><br/>
            <span class="small">Simulated 2-minute live PAN &amp; liveness check.</span>
          </div>
        </label>

        <div class="field">
          <label for="upiInput">Disbursal UPI ID (Verified Penny-Drop)</label>
          <input id="upiInput" class="input" type="text" value="${esc(state.userUpi)}" />
        </div>

        ${
          state.kycDone
            ? `<div class="callout callout-green" style="margin-bottom:10px;">
                 <span class="callout-icon">✓</span>
                 <div><strong>KYC &amp; Bank Account Verified</strong><br/>Name matched: Vigneshvaran (Demo) · UPI active</div>
               </div>`
            : `<button type="button" class="btn btn-secondary" id="runKycBtn" style="margin-bottom:10px;">
                 ${state.kycMethod === "aadhaar_otp" ? "Verify Simulated Aadhaar OTP (654321)" : "Complete Simulated Video KYC"}
               </button>`
        }

        <div class="btn-row">
          <button type="button" class="btn btn-secondary" id="a7BackBtn">← Back</button>
          <button type="button" class="btn btn-primary" id="a7NextBtn" ${state.kycDone ? "" : "disabled"}>Proceed to e-Stamp →</button>
        </div>
      </section>
    `;

    document.querySelectorAll('input[name="kycMethod"]').forEach((r) => {
      r.addEventListener("change", (e) => {
        state.kycMethod = e.target.value;
        state.kycDone = false;
        render();
      });
    });
    document.getElementById("upiInput").addEventListener("input", (e) => {
      state.userUpi = e.target.value;
    });

    const runBtn = document.getElementById("runKycBtn");
    if (runBtn) {
      runBtn.addEventListener("click", () => {
        state.kycDone = true;
        showToast("Simulated KYC & UPI penny-drop verified!");
        render();
      });
    }

    document.getElementById("a7BackBtn").addEventListener("click", () => goToScreen("A6"));
    document.getElementById("a7NextBtn").addEventListener("click", () => goToScreen("A8"));
  }

  // ------------------------------------------------------------
  // Screen A8 & A9: E-Stamp -> E-Sign -> Depository Pledge
  // ------------------------------------------------------------
  function renderA8_A9() {
    const lender = getLender();
    const pm = getPortfolioMetrics(state, 0);
    const pledgedList = pm.holdings.filter((h) => h.selected);

    appMain.innerHTML = `
      <section class="card">
        <h2>Documents, e-Stamp &amp; Pledge</h2>
        <p class="muted">Compliance order enforced: e-Stamp must complete before e-Sign, followed by depository/registrar pledge.</p>

        <div class="step-list" style="margin-bottom:12px;">
          <div class="step-item">
            <span class="step-num">${state.eStamped ? "✓" : "1"}</span>
            <div style="flex:1;">
              <strong>Step 1: Digital e-Stamp (₹100 Non-Judicial)</strong>
              <div class="small">Stamped in favour of ${lender.name}.</div>
              ${
                state.eStamped
                  ? `<span class="status-badge status-green" style="margin-top:6px;">✓ e-Stamped (Ref EST-2026-8812)</span>`
                  : `<button type="button" class="btn btn-primary btn-sm" id="applyEstampBtn" style="margin-top:8px;">Apply e-Stamp</button>`
              }
            </div>
          </div>

          <div class="step-item">
            <span class="step-num">${state.eSigned ? "✓" : "2"}</span>
            <div style="flex:1;">
              <strong>Step 2: Aadhaar e-Sign Loan &amp; Pledge Agreement</strong>
              <div class="small">Enabled strictly after e-Stamp is completed.</div>
              ${
                state.eSigned
                  ? `<span class="status-badge status-green" style="margin-top:6px;">✓ e-Signed</span>`
                  : `<button type="button" class="btn btn-primary btn-sm" id="applyEsignBtn" style="margin-top:8px;" ${state.eStamped ? "" : "disabled"}>e-Sign Now</button>`
              }
            </div>
          </div>

          <div class="step-item">
            <span class="step-num">${state.pledgeConfirmed ? "✓" : "3"}</span>
            <div style="flex:1;">
              <strong>Step 3: Mark CDSL &amp; CAMS Pledge / Lien</strong>
              <div class="small">Holdings remain in your name; StayVested never holds securities.</div>
              <div style="margin-top:6px;">
                ${pledgedList
                  .map(
                    (h) => `
                  <div class="small" style="display:flex; justify-content:space-between; padding:2px 0;">
                    <span>${h.name}</span>
                    <strong class="num">${state.pledgeConfirmed ? `✓ ${h.pledgeRef}` : "Pending"}</strong>
                  </div>
                `
                  )
                  .join("")}
              </div>
              ${
                state.pledgeConfirmed
                  ? `<span class="status-badge status-green" style="margin-top:6px;">✓ All Pledges Confirmed</span>`
                  : `<button type="button" class="btn btn-primary btn-sm" id="confirmPledgeBtn" style="margin-top:8px;" ${state.eSigned ? "" : "disabled"}>Confirm Depository Pledge</button>`
              }
            </div>
          </div>
        </div>

        <div class="btn-row">
          <button type="button" class="btn btn-secondary" id="a8BackBtn">← Back</button>
          <button type="button" class="btn btn-primary" id="a8DisburseBtn" ${state.pledgeConfirmed ? "" : "disabled"}>
            Receive ${fmtINR(state.initialLoan)} via UPI →
          </button>
        </div>
      </section>
    `;

    const estBtn = document.getElementById("applyEstampBtn");
    if (estBtn) {
      estBtn.addEventListener("click", () => {
        state.eStamped = true;
        showToast("e-Stamp applied.");
        render();
      });
    }

    const esignBtn = document.getElementById("applyEsignBtn");
    if (esignBtn) {
      esignBtn.addEventListener("click", () => {
        state.eSigned = true;
        showToast("Loan agreement e-Signed.");
        render();
      });
    }

    const plgBtn = document.getElementById("confirmPledgeBtn");
    if (plgBtn) {
      plgBtn.addEventListener("click", () => {
        state.pledgeConfirmed = true;
        showToast("CDSL & CAMS pledges confirmed!");
        render();
      });
    }

    document.getElementById("a8BackBtn").addEventListener("click", () => goToScreen("A7"));
    document.getElementById("a8DisburseBtn").addEventListener("click", () => {
      state.disbursed = true;
      state.disbursalTime = new Date();
      state.loanBalance = state.initialLoan;
      state.loanRepaidClosed = false;
      state.marketDeltaPct = 0;
      state.lastUpdated = new Date();
      logEvent("loan_disbursed", { amount: state.initialLoan, utr: state.utrNumber });
      goToScreen("A10");
    });
  }

  // ------------------------------------------------------------
  // Screen A10: Money Received (Direct Lender Disbursal)
  // ------------------------------------------------------------
  function renderA10() {
    const lender = getLender();
    const gstFee = Math.round(lender.processingFee * 1.18);
    const netCredited = state.initialLoan - gstFee;

    appMain.innerHTML = `
      <section class="hero-card" style="text-align:center;">
        <div class="hero-pills" style="justify-content:center;">
          <span class="hero-pill">✓ Disbursed Directly by Lender</span>
        </div>
        <h1 class="num">${fmtINR(netCredited)} Received</h1>
        <p class="hero-sub">Credited directly from <strong>${lender.name}</strong> to <strong>${esc(state.userUpi)}</strong>. StayVested never touches customer funds.</p>
      </section>

      <section class="card">
        <div class="kv-list" style="margin-bottom:14px;">
          <div class="kv-row"><span>Sanctioned Line</span><strong class="num">${fmtINR(state.initialLoan)}</strong></div>
          <div class="kv-row"><span>Processing Fee (incl. GST)</span><strong class="num">-${fmtINR(gstFee)}</strong></div>
          <div class="kv-row"><span>UPI UTR Reference</span><strong class="num">${state.utrNumber}</strong></div>
          <div class="kv-row"><span>Timestamp</span><strong class="num">${fmtTime(state.disbursalTime || new Date())}</strong></div>
          <div class="kv-row"><span>Cooling-Off Exit</span><strong>Free exit until Day ${lender.coolingOffDays}</strong></div>
        </div>

        <button type="button" class="btn btn-primary" id="openDashboardBtn">
          Open Live Buffer &amp; Loan Dashboard →
        </button>
      </section>
    `;

    document.getElementById("openDashboardBtn").addEventListener("click", () => {
      state.dashTab = "overview";
      goToScreen("DASHBOARD");
    });
  }

  // ------------------------------------------------------------
  // Active Loan Bento Dashboard (A11 - A18)
  // ------------------------------------------------------------
  function renderDashboard() {
    let status = getLiveLoanStatus(state);

    // Pre-Authorised Defence (A18): triggers automatically when Red Alert (80%+) hits
    if (
      state.preAuthDefence &&
      status.loan > 0 &&
      status.bufferUsedPct >= 80 &&
      state.extraPledgedBaseValue === 0
    ) {
      state.extraPledgedBaseValue = SPARE_CURE_HOLDING.baseValue;
      status = getLiveLoanStatus(state);
      maybePushAlert(
        "Pre-Authorised Defence Triggered",
        `Red threshold reached. Automatically pledged ${SPARE_CURE_HOLDING.name} (${fmtINR(SPARE_CURE_HOLDING.baseValue)} base) to restore buffer.`,
        "green"
      );
      showToast("Pre-authorised defence pledged spare MF automatically!");
    }

    recordAlertIfNeeded(status);

    const barColor =
      status.severity === "red"
        ? "var(--red)"
        : status.severity === "amber"
          ? "var(--amber)"
          : "var(--green)";
    const barWidth = Math.min(100, Math.max(4, status.bufferUsedPct));

    appMain.innerHTML = `
      <div class="bento-grid">
        <!-- Left Bento Column: Hero Loan & Radial Buffer Gauge -->
        <section class="card">
          <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px; flex-wrap:wrap; margin-bottom:8px;">
            <div>
              <div class="small">Amount Owed (${getLender().name})</div>
              <div style="font-size:26px; font-weight:800; letter-spacing:-0.025em;" class="num">${fmtINR(status.loan)}</div>
            </div>
            <span class="status-badge status-${status.severity}">
              ${status.statusIcon} ${status.statusWord}
            </span>
          </div>

          ${
            status.loan > 0
              ? `
              ${renderBufferArcGauge(status)}

              <div class="buffer-bar-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.min(100, status.bufferUsedPct)}" aria-label="Margin call buffer linear meter">
                <div class="buffer-bar-fill" style="width:${barWidth}%; background:${barColor};"></div>
              </div>

              <div class="metric-grid" style="margin-top:10px;">
                <div class="metric-box">
                  <div class="metric-label">Pledged Value (${state.marketDeltaPct === 0 ? "Base" : `${state.marketDeltaPct}%`})</div>
                  <div class="metric-val num">${fmtINR(status.currentEligible)}</div>
                </div>
                <div class="metric-box">
                  <div class="metric-label">${status.shortfallRs > 0 ? "Margin Shortfall" : "Safety Cushion"}</div>
                  <div class="metric-val num" style="color:${status.shortfallRs > 0 ? "var(--red)" : "var(--green)"};">
                    ${status.shortfallRs > 0 ? fmtINR(status.shortfallRs) : fmtINR(status.cushionRs)}
                  </div>
                </div>
              </div>

              ${renderCollateralMixBar(status)}

              <p class="small" style="margin:10px 0 0;">
                Current LTV: <strong class="num">${(status.currentLTV * 100).toFixed(1)}%</strong> vs Cap <strong class="num">${(status.blendedCapRatio * 100).toFixed(1)}%</strong> · Updated ${fmtTime(state.lastUpdated)}
              </p>
            `
              : `
              <div class="callout callout-green" style="margin-top:8px;">
                <span class="callout-icon">✓</span>
                <div>
                  <strong>Loan fully repaid &amp; collateral released!</strong><br/>
                  CDSL/CAMS lien release instructions have been sent. You can restart the prototype anytime.
                </div>
              </div>
            `
          }
        </section>

        <!-- Right Bento Column: Segmented Tabs & Active Panel -->
        <div style="display:flex; flex-direction:column; gap:12px;">
          <div class="tab-bar" role="tablist" aria-label="Loan management sections">
            <button type="button" class="tab-btn" role="tab" aria-selected="${state.dashTab === "overview"}" data-tab="overview">Demo &amp; Alerts</button>
            <button type="button" class="tab-btn" role="tab" aria-selected="${state.dashTab === "cure"}" data-tab="cure">Cure / Repay</button>
            <button type="button" class="tab-btn" role="tab" aria-selected="${state.dashTab === "stress"}" data-tab="stress">Stress Test</button>
            <button type="button" class="tab-btn" role="tab" aria-selected="${state.dashTab === "docs"}" data-tab="docs">Docs &amp; Consent</button>
          </div>

          <div id="dashTabContent" style="display:flex; flex-direction:column; gap:12px;"></div>
        </div>
      </div>
    `;

    document.querySelectorAll(".tab-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.dashTab = btn.getAttribute("data-tab");
        render();
      });
    });

    const tabContainer = document.getElementById("dashTabContent");
    if (state.dashTab === "overview") renderDashOverview(tabContainer, status);
    if (state.dashTab === "cure") renderDashCure(tabContainer, status);
    if (state.dashTab === "stress") renderDashStress(tabContainer);
    if (state.dashTab === "docs") renderDashDocs(tabContainer, status);
  }

  function renderDashOverview(container, status) {
    const noticeHtml =
      status.loan > 0 && status.bufferUsedPct >= 50
        ? `
        <div class="callout callout-${status.severity}">
          <span class="callout-icon">${status.statusIcon}</span>
          <div>
            <strong>${status.bufferUsedPct >= 100 ? "Formal Margin Call Notice (7 Working Days to Cure)" : `${status.statusWord}: Early Warning`}</strong><br/>
            ${
              status.shortfallRs > 0
                ? `Shortfall is <strong>${fmtINR(status.shortfallRs)}</strong>. Cure via one-tap part-repay or extra pledge before forced sale.`
                : `Market fell ${Math.abs(state.marketDeltaPct)}%. Only ${status.dropBeforeCallPct.toFixed(1)}% drop room remains before a call.`
            }
            <div style="margin-top:8px;">
              <button type="button" class="btn btn-primary btn-sm" id="goToCureBtn">Open 1-Tap Cure Options →</button>
            </div>
          </div>
        </div>
      `
        : "";

    container.innerHTML = `
      ${noticeHtml}

      <section class="card">
        <h3>Reviewer Demo Controls: Simulate Market Drop</h3>
        <p class="muted">Move sample market prices down to watch the radial buffer gauge, alerts, and cure workflow respond live.</p>

        <div class="chip-grid" style="margin-bottom:10px;">
          <button type="button" class="btn btn-secondary btn-sm" id="simResetBtn" ${status.loan <= 0 ? "disabled" : ""}>Reset (0%)</button>
          <button type="button" class="btn btn-secondary btn-sm" id="simAmberBtn" ${status.loan <= 0 ? "disabled" : ""}>Trigger Amber (50%+)</button>
          <button type="button" class="btn btn-secondary btn-sm" id="simRedBtn" ${status.loan <= 0 ? "disabled" : ""}>Trigger Red (80%+)</button>
          <button type="button" class="btn btn-danger btn-sm" id="simCallBtn" ${status.loan <= 0 ? "disabled" : ""}>Trigger Margin Call</button>
        </div>

        <div class="slider-wrap">
          <label for="marketDropSlider" class="small" style="font-weight:800; color:var(--ink);">
            Custom Market Move: <strong id="marketDropLabel" class="num">${state.marketDeltaPct}%</strong>
          </label>
          <input id="marketDropSlider" type="range" min="-70" max="0" step="1" value="${state.marketDeltaPct}" ${status.loan <= 0 ? "disabled" : ""} />
          <div class="slider-labels">
            <span>-70% Crash</span>
            <span>-35% Correction</span>
            <span>0% Current</span>
          </div>
        </div>
      </section>

      <section class="card">
        <h3>Alert &amp; Notice Log (A12)</h3>
        ${
          state.alertsLog.length === 0
            ? `<p class="muted" style="margin:0;">No alerts yet. Your buffer is healthy. Use the simulator above to trigger an Amber or Red alert.</p>`
            : state.alertsLog
                .map((a) => {
                  if (!a.openedAt) a.openedAt = fmtTime(new Date());
                  return `
              <div class="callout callout-${a.severity}" style="margin-bottom:8px;">
                <span class="callout-icon">!</span>
                <div>
                  <strong>${a.title}</strong><br/>
                  ${a.message}
                  <div class="small" style="margin-top:3px;">Sent: ${a.sentAt} · Opened: ${a.openedAt}</div>
                </div>
              </div>
            `;
                })
                .join("")
        }
      </section>
    `;

    const goCure = document.getElementById("goToCureBtn");
    if (goCure) {
      goCure.addEventListener("click", () => {
        state.dashTab = "cure";
        render();
      });
    }

    if (status.loan > 0) {
      const pm0 = getPortfolioMetrics(state, 0);
      const curZeroDropLTV = status.loan / pm0.baseEligible;
      const baselineLTV = Math.min(pm0.blendedCapRatio * 0.95, state.initialLoan / pm0.baseEligible);
      const capLTV = pm0.blendedCapRatio;
      const dropForBuffer = (targetBufFrac) => {
        const targetLTV = baselineLTV + targetBufFrac * (capLTV - baselineLTV);
        const dropPct = Math.round((curZeroDropLTV / targetLTV - 1) * 100);
        return Math.min(-1, Math.max(-70, dropPct));
      };

      document.getElementById("simResetBtn").addEventListener("click", () => {
        state.marketDeltaPct = 0;
        state.lastUpdated = new Date();
        render();
      });
      document.getElementById("simAmberBtn").addEventListener("click", () => {
        state.marketDeltaPct = dropForBuffer(0.58);
        state.lastUpdated = new Date();
        logEvent("alert_sent", { level: "amber" });
        render();
      });
      document.getElementById("simRedBtn").addEventListener("click", () => {
        state.marketDeltaPct = dropForBuffer(0.85);
        state.lastUpdated = new Date();
        logEvent("alert_sent", { level: "red" });
        render();
      });
      document.getElementById("simCallBtn").addEventListener("click", () => {
        state.marketDeltaPct = dropForBuffer(1.06);
        state.lastUpdated = new Date();
        logEvent("alert_sent", { level: "margin_call" });
        render();
      });
      const m = document.getElementById("marketDropSlider");
      const marketDropLabel = document.getElementById("marketDropLabel");
      m.addEventListener("input", (e) => {
        marketDropLabel.textContent = `${e.target.value}%`;
      });
      m.addEventListener("change", (e) => {
        state.marketDeltaPct = Number(e.target.value);
        state.lastUpdated = new Date();
        render();
      });
    }
  }

  function renderDashCure(container, status) {
    const lender = getLender();
    const targetSafeLoan = Math.floor((status.currentMaxCap * 0.6) / 1000) * 1000;
    const recommendedRepay = Math.max(25000, status.loan - targetSafeLoan);
    const unpledgedEligible = status.holdings.filter((h) => h.eligible && !h.selected);

    container.innerHTML = `
      ${
        state.lastCureReceipt
          ? `<div class="callout callout-green">
               <span class="callout-icon">✓</span>
               <div><strong>Cure Confirmed:</strong> ${state.lastCureReceipt}</div>
             </div>`
          : ""
      }

      ${
        status.loan <= 0
          ? `<section class="card">
               <h3>Loan Closed</h3>
               <p class="muted">All collateral has been released. Start a new simulated loan flow to test again.</p>
               <button type="button" class="btn btn-primary" id="restartDemoBtn">Restart Full Prototype</button>
             </section>`
          : `
          <section class="card">
            <h3>1-Tap Margin-Call Cure Options (A13)</h3>
            <p class="muted">All payments go straight to <strong>${lender.name}</strong> (${lender.upiHandle}).</p>

            <div class="card-soft" style="margin-bottom:10px;">
              <strong>Option A: Part-Repay via Simulated UPI</strong>
              <p class="small" style="margin:4px 0 8px;">
                ${
                  status.shortfallRs > 0
                    ? `Shortfall is ${fmtINR(status.shortfallRs)}. Repaying ${fmtINR(recommendedRepay)} restores your comfort buffer.`
                    : `Optional repayment of ${fmtINR(Math.min(status.loan, recommendedRepay))} lowers LTV and increases buffer.`
                }
              </p>
              <button type="button" class="btn btn-primary btn-sm" id="curePartRepayBtn">
                Pay ${fmtINR(Math.min(status.loan, recommendedRepay))} to Lender (Demo UPI)
              </button>
            </div>

            <div class="card-soft" style="margin-bottom:10px;">
              <strong>Option B: Pledge Extra Unpledged Holding</strong>
              <p class="small" style="margin:4px 0 8px;">
                ${
                  unpledgedEligible.length > 0
                    ? `You kept <strong>${unpledgedEligible.map((u) => `${u.name} (${fmtINR(u.baseValue)})`).join(", ")}</strong> unpledged earlier, plus ${SPARE_CURE_HOLDING.name} (${fmtINR(SPARE_CURE_HOLDING.baseValue)}) in CAMS.`
                    : `${SPARE_CURE_HOLDING.name} (${fmtINR(SPARE_CURE_HOLDING.baseValue)} base value) is eligible in your CAMS account.`
                }
              </p>
              ${
                unpledgedEligible.length > 0
                  ? `<div style="display:flex; flex-direction:column; gap:6px; margin-bottom:6px;">
                       ${unpledgedEligible
                         .map(
                           (u) => `
                         <button type="button" class="btn btn-secondary btn-sm cure-unpledged-btn" data-id="${u.id}">
                           Pledge ${u.name} (${fmtINR(u.baseValue)})
                         </button>
                       `
                         )
                         .join("")}
                     </div>`
                  : ""
              }
              <button type="button" class="btn btn-secondary btn-sm" id="curePledgeMoreBtn" ${state.extraPledgedBaseValue > 0 ? "disabled" : ""}>
                ${state.extraPledgedBaseValue > 0 ? "✓ Extra Holding Already Pledged" : "Pledge Extra ₹3,00,000 MF"}
              </button>
            </div>

            <div class="card-soft">
              <strong>Option C: Swap Volatile Shares for Liquid/MF</strong>
              <p class="small" style="margin:4px 0 8px;">Replace higher-volatility stock collateral with lower-volatility diversified units.</p>
              <button type="button" class="btn btn-secondary btn-sm" id="cureSwapBtn" ${state.collateralSwapped ? "disabled" : ""}>
                ${state.collateralSwapped ? "✓ Collateral Swapped" : "Simulate Collateral Swap"}
              </button>
            </div>
          </section>

          <section class="card">
            <h3>Full Repayment &amp; Collateral Release (A15)</h3>
            <p class="muted">Repaying ${fmtINR(status.loan)} triggers immediate CDSL &amp; CAMS pledge release.</p>
            <button type="button" class="btn btn-primary" id="fullRepayBtn">
              Repay Full ${fmtINR(status.loan)} &amp; Release Collateral
            </button>
          </section>
        `
      }
    `;

    const restartBtn = document.getElementById("restartDemoBtn");
    if (restartBtn) {
      restartBtn.addEventListener("click", () => {
        resetJourneyState();
        goToScreen("A1");
      });
    }

    if (status.loan > 0) {
      document.getElementById("curePartRepayBtn").addEventListener("click", () => {
        const payAmt = Math.min(status.loan, recommendedRepay);
        state.loanBalance = Math.max(0, state.loanBalance - payAmt);
        state.lastCureReceipt = `Paid ${fmtINR(payAmt)} directly to ${lender.name} (Simulated UTR UPI412199012). Buffer restored.`;
        if (state.loanBalance === 0) state.loanRepaidClosed = true;
        logEvent("cure_completed", { option: "part_repay", amount: payAmt });
        showToast("Part-repayment confirmed by lender.");
        render();
      });

      document.querySelectorAll(".cure-unpledged-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          const id = btn.getAttribute("data-id");
          const item = SAMPLE_HOLDINGS.find((h) => h.id === id);
          if (item && !state.selectedHoldingIds.includes(id)) {
            state.selectedHoldingIds.push(id);
            state.lastCureReceipt = `Lien marked on ${item.name} (Ref ${item.pledgeRef}). Portfolio cap increased.`;
            logEvent("cure_completed", { option: "pledge_skipped_holding", id });
            showToast(`Pledged ${item.name}!`);
            render();
          }
        });
      });

      document.getElementById("curePledgeMoreBtn").addEventListener("click", () => {
        state.extraPledgedBaseValue = SPARE_CURE_HOLDING.baseValue;
        state.lastCureReceipt = `Lien marked on ${SPARE_CURE_HOLDING.name} (Ref CAMS-LIEN-99812). Portfolio cap increased.`;
        logEvent("cure_completed", { option: "pledge_more" });
        showToast("Extra mutual fund pledged successfully.");
        render();
      });

      document.getElementById("cureSwapBtn").addEventListener("click", () => {
        state.collateralSwapped = true;
        state.extraPledgedBaseValue = Math.max(state.extraPledgedBaseValue, 150000);
        state.lastCureReceipt = "Swapped volatile equity collateral for diversified equity MF units (Simulated CDSL/CAMS ref).";
        logEvent("cure_completed", { option: "swap_collateral" });
        showToast("Simulated collateral swap completed.");
        render();
      });

      document.getElementById("fullRepayBtn").addEventListener("click", () => {
        const paid = state.loanBalance;
        state.loanBalance = 0;
        state.loanRepaidClosed = true;
        state.lastCureReceipt = `Full repayment of ${fmtINR(paid)} confirmed. Collateral release executed.`;
        logEvent("repayment_made", { type: "full", amount: paid });
        showToast("Full repayment complete! Collateral released.");
        render();
      });
    }
  }

  function renderDashStress(container) {
    const scenarios = [-10, -20, -30];
    container.innerHTML = `
      <section class="card">
        <h3>Portfolio Stress Simulator (A14)</h3>
        <p class="muted">Illustrative scenarios showing how a market drop from today's level affects your loan. Not a market forecast.</p>

        ${scenarios
          .map((drop) => {
            const compoundedFactor = (1 + state.marketDeltaPct / 100) * (1 + drop / 100);
            const combinedDelta = Math.max(-90, (compoundedFactor - 1) * 100);
            const sim = getLiveLoanStatus(state, combinedDelta);
            return `
            <div class="holding-item">
              <div class="holding-top">
                <div>
                  <div class="holding-name">If market falls ${Math.abs(drop)}% further</div>
                  <div class="holding-sub">Portfolio: ${fmtINR(sim.currentEligible)} · LTV: ${(sim.currentLTV * 100).toFixed(1)}%</div>
                </div>
                <span class="status-badge status-${sim.severity}">${sim.statusIcon} ${sim.statusWord}</span>
              </div>
              <p class="small" style="margin:6px 0 0;">
                ${
                  sim.shortfallRs > 0
                    ? `Estimated margin shortfall: <strong style="color:var(--red);">${fmtINR(sim.shortfallRs)}</strong>`
                    : `Remaining cushion before call: <strong>${fmtINR(sim.cushionRs)}</strong> (${sim.dropBeforeCallPct.toFixed(1)}% drop room)`
                }
              </p>
            </div>
          `;
          })
          .join("")}
      </section>
    `;
  }

  function renderDashDocs(container, status) {
    const lender = getLender();
    container.innerHTML = `
      <section class="card">
        <h3>Pre-Authorised Defence (A18 Opt-In)</h3>
        <label class="check-row" style="margin-bottom:0;">
          <input type="checkbox" id="preAuthChk" ${state.preAuthDefence ? "checked" : ""} />
          <div>
            <strong>Auto-pledge spare holding if Red Alert hits</strong><br/>
            <span class="small">Opt-in only: allows ${lender.name} to mark a lien on ${SPARE_CURE_HOLDING.name} before issuing a margin call.</span>
          </div>
        </label>
      </section>

      <section class="card">
        <h3>Documents &amp; DPDP Consent Log (A16)</h3>
        <div class="kv-list" style="margin-bottom:10px;">
          <div class="kv-row"><span>Key Fact Statement (KFS)</span><strong>Accepted (${fmtTime(state.disbursalTime || new Date())})</strong></div>
          <div class="kv-row"><span>Loan &amp; Pledge Agreement</span><strong>e-Stamped &amp; e-Signed</strong></div>
          <div class="kv-row"><span>Holdings Read-Only Consent</span><strong>${state.consentWithdrawn ? "Withdrawal Requested" : "Active"}</strong></div>
        </div>
        ${
          state.consentWithdrawn && status.loan > 0
            ? `<div class="callout callout-amber" style="margin-bottom:10px;">
                 <span class="callout-icon">!</span>
                 <div><strong>Consent withdrawal logged:</strong> Live holdings monitoring is paused and the loan cannot be serviced or renewed until repaid in full.</div>
               </div>`
            : ""
        }
        <button type="button" class="btn btn-secondary btn-sm" id="withdrawConsentBtn" ${state.consentWithdrawn ? "disabled" : ""}>
          ${
            state.consentWithdrawn
              ? "✓ Data Consent Withdrawal Recorded"
              : status.loan > 0
                ? "Request Data Consent Withdrawal"
                : "Withdraw Holdings Data Consent"
          }
        </button>
      </section>

      <section class="card">
        <h3>Notification Preferences &amp; Support (A17 / A18)</h3>
        <div style="display:flex; gap:8px; flex-wrap:wrap; margin-bottom:10px;">
          <label class="check-row" style="flex:1; margin-bottom:0;">
            <input type="checkbox" id="notifSmsChk" ${state.notifSms ? "checked" : ""} />
            <span>SMS Alerts (&lt;60s)</span>
          </label>
          <label class="check-row" style="flex:1; margin-bottom:0;">
            <input type="checkbox" id="notifWaChk" ${state.notifWhatsapp ? "checked" : ""} />
            <span>WhatsApp Alerts</span>
          </label>
        </div>
        <p class="small" style="margin-bottom:8px;">
          <strong>Grievance Officer:</strong> ${lender.grievanceOfficer.name}<br/>
          <strong>Email:</strong> ${lender.grievanceOfficer.email} · <strong>Tel:</strong> ${lender.grievanceOfficer.phone}
        </p>
        <div class="btn-row">
          <button type="button" class="btn btn-secondary btn-sm" id="raiseTicketBtn">Log Demo Grievance</button>
          <button type="button" class="btn btn-secondary btn-sm" id="restartFromDocsBtn">Restart Journey</button>
        </div>
      </section>
    `;

    document.getElementById("preAuthChk").addEventListener("change", (e) => {
      state.preAuthDefence = e.target.checked;
      showToast(state.preAuthDefence ? "Pre-authorised defence enabled." : "Pre-authorised defence turned off.");
    });

    document.getElementById("notifSmsChk").addEventListener("change", (e) => {
      state.notifSms = e.target.checked;
    });
    document.getElementById("notifWaChk").addEventListener("change", (e) => {
      state.notifWhatsapp = e.target.checked;
    });

    const withdrawBtn = document.getElementById("withdrawConsentBtn");
    if (withdrawBtn) {
      withdrawBtn.addEventListener("click", () => {
        state.consentWithdrawn = true;
        showToast(
          state.loanBalance > 0
            ? "Consent withdrawal logged; loan cannot be serviced until repaid."
            : "DPDP data consent withdrawn."
        );
        render();
      });
    }

    document.getElementById("raiseTicketBtn").addEventListener("click", () => {
      showToast(`Demo grievance #SV-2026-104 routed to ${lender.grievanceOfficer.name}.`);
    });

    document.getElementById("restartFromDocsBtn").addEventListener("click", () => {
      resetJourneyState();
      goToScreen("A1");
    });
  }

  // Initial theme + optional URL preview params (?theme=dark&demo=1)
  const params = new URLSearchParams(window.location.search);
  const paramTheme = params.get("theme");
  if (paramTheme === "dark" || paramTheme === "light") {
    state.theme = paramTheme;
  }
  applyTheme(state.theme);
  const paramScreen = params.get("screen");
  if (params.get("demo") === "1") {
    jumpDirectlyToActiveDemo();
  } else if (paramScreen && ["A1", "A2", "A3", "A4", "A5", "A6", "A7", "A8", "A10"].includes(paramScreen)) {
    goToScreen(paramScreen);
  } else {
    render();
  }
})();
