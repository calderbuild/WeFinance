import { AnnaAppRuntime } from "/static/anna-apps/_sdk/latest/index.js";
import {
  CATEGORIES,
  COMMON_CURRENCIES,
  DEFAULT_BUDGET,
  availableCurrencies,
  availableMonths,
  budgetFor,
  buildPrunedAiContext,
  buildSampleTransactions,
  computeCategoryBreakdown,
  computeDeterministicPlan,
  computeMonthlyTotals,
  computeSpendingForecast,
  currencyOf,
  detectAnomalies,
  detectRecurringCharges,
  ensureUniqueIds,
  evaluateAffordability,
  latestMonthOf,
  migrateBudgets,
  monthKey,
  normalizeTransaction,
  overviewCurrencyOf,
  parseStatementCsv,
  serializeTransactionsToCsv,
  todayIso,
} from "./finance-core.js";
import { createTranslator, resolveLang } from "./i18n.js";
import {
  askAdvisorWithAi,
  fetchQuotaSnapshot,
  formatEnergyValue,
  generateAiPlanRecommendations,
  prepareReceiptImage,
  scanReceiptWithAi,
} from "./ai-bridge.js";

// --- Application State ------------------------------------------------------

const state = {
  transactions: [],
  budgets: {}, // { USD: 5000, CNY: 8000 }
  categoryBudgets: {}, // { USD: { Dining: 400 } }
  trustedMerchants: [],
  planner: {
    currency: "USD",
    monthlyIncome: "",
    monthlySpending: "",
    spendingManual: false,
    currentSavings: "",
    riskProfile: "balanced",
    horizonYears: 5,
    goalName: "",
    goalAmount: "",
  },
  overviewCurrency: "USD",
  overviewMonth: "", // "" = latest month, "__all__" = all months
  filters: {
    search: "",
    category: "",
    currency: "",
    sort: "date_desc",
  },
  editingId: null,
  stagedScanRows: [],
  chatHistory: [],
  lang: "en",
  remainingCU: null,
  clearArmed: false,
  lastDeleted: null,
  lastQuickKind: null,
};

let anna = null;
let t = createTranslator("en");
let activeAbort = null;
let toastTimer = null;

// --- Formatting & Safety Helpers --------------------------------------------

function esc(value) {
  return String(value ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]
  );
}

function formatMoney(amount, currency, digits = 0) {
  const value = Number(amount || 0);
  const fraction = { minimumFractionDigits: digits, maximumFractionDigits: digits };
  const locale = state.lang === "zh" ? "zh-CN" : "en-US";
  try {
    return value.toLocaleString(locale, { style: "currency", currency, ...fraction });
  } catch {
    return `${value.toLocaleString(locale, fraction)} ${currency}`;
  }
}

function currencySymbol(currency) {
  try {
    return (
      new Intl.NumberFormat(undefined, { style: "currency", currency })
        .formatToParts(0)
        .find((p) => p.type === "currency")?.value || currency
    );
  } catch {
    return currency;
  }
}

function formatMonthLabel(key) {
  if (!key || !key.includes("-")) return key || "";
  const [year, month] = key.split("-");
  const date = new Date(Number(year), Number(month) - 1, 1);
  return date.toLocaleDateString(state.lang === "zh" ? "zh-CN" : "en-US", {
    month: "short",
    year: "numeric",
  });
}

function catLabel(cat) {
  return t(`cat.${cat}`);
}

function setStatus(el, message, isError = false) {
  if (!el) return;
  el.textContent = message || "";
  el.classList.toggle("is-error", Boolean(isError));
}

function showToast(message, actionLabel = null, onAction = null) {
  const toast = document.getElementById("toast");
  const msgEl = document.getElementById("toast-msg");
  const btn = document.getElementById("toast-action");
  msgEl.textContent = message;
  if (actionLabel && onAction) {
    btn.textContent = actionLabel;
    btn.hidden = false;
    btn.onclick = () => {
      toast.hidden = true;
      clearTimeout(toastTimer);
      onAction();
    };
  } else {
    btn.hidden = true;
    btn.onclick = null;
  }
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.hidden = true;
  }, 5500);
}

// --- Theme & Locale Sync (Anna SDK v0.24+) ----------------------------------

function applyTheme(theme) {
  if (theme === "dark" || theme === "light") {
    document.documentElement.dataset.theme = theme;
  }
}

function applyLocale(lang) {
  state.lang = lang === "zh" ? "zh" : "en";
  document.documentElement.lang = state.lang === "zh" ? "zh-CN" : "en";
  t = createTranslator(state.lang);

  document.querySelectorAll("[data-i18n]").forEach((el) => {
    el.textContent = t(el.dataset.i18n);
  });
  document.querySelectorAll("[data-i18n-placeholder]").forEach((el) => {
    el.placeholder = t(el.dataset.i18nPlaceholder);
  });
  document.getElementById("lang-toggle").textContent = state.lang === "zh" ? "EN" : "中文";

  populateStaticSelects();
  renderEnergyPill();
  renderAll();
  if (state.lastQuickKind) {
    const instantBox = document.getElementById("instant-answer");
    if (instantBox && !instantBox.hidden) {
      instantBox.textContent = answerQuickQuestionLocally(state.lastQuickKind);
    }
  }
}

function renderEnergyPill() {
  const pillText = document.getElementById("energy-pill-text");
  if (!pillText) return;
  const formatted = formatEnergyValue(state.remainingCU);
  pillText.textContent = formatted
    ? `${t("badge.free")} · ${t("badge.energyLeft", { n: formatted })}`
    : t("badge.energyCore");
}

async function refreshQuota() {
  const snap = await fetchQuotaSnapshot(anna);
  if (snap && snap.remainingCU !== null) {
    state.remainingCU = snap.remainingCU;
    renderEnergyPill();
  }
}

// --- APS Storage Persistence (0 Energy) -------------------------------------

async function saveKey(key, value) {
  if (!anna?.storage?.set) return false;
  try {
    await anna.storage.set({ key, value });
    return true;
  } catch (err) {
    console.error(`storage.set(${key}) failed:`, err);
    showToast(
      t("storage.saveFailed", { msg: err?.message || err?.code || "storage error" }),
      t("storage.retrySave"),
      () => saveKey(key, value)
    );
    return false;
  }
}

async function persistTransactions() {
  return saveKey("transactions", state.transactions);
}

async function persistBudgets() {
  return saveKey("budgets", state.budgets);
}

async function persistCategoryBudgets() {
  return saveKey("category_budgets", state.categoryBudgets);
}

async function persistTrustedMerchants() {
  return saveKey("trusted_merchants", state.trustedMerchants);
}

async function persistPlanner() {
  return saveKey("planner_profile", state.planner);
}

// --- Static Select Builders -------------------------------------------------

function populateStaticSelects() {
  const fCat = document.getElementById("f-category");
  const prevCat = fCat.value || "Dining";
  fCat.innerHTML = CATEGORIES.map(
    (c) => `<option value="${c}">${esc(catLabel(c))}</option>`
  ).join("");
  fCat.value = CATEGORIES.includes(prevCat) ? prevCat : "Dining";

  const filterCat = document.getElementById("filter-category");
  const prevFilterCat = state.filters.category;
  filterCat.innerHTML =
    `<option value="">${esc(t("ledger.allCategories"))}</option>` +
    CATEGORIES.map((c) => `<option value="${c}">${esc(catLabel(c))}</option>`).join("");
  filterCat.value = prevFilterCat;

  const currencies = [
    ...new Set([...COMMON_CURRENCIES, ...availableCurrencies(state.transactions)]),
  ];
  const fCurr = document.getElementById("f-currency");
  const prevCurr = fCurr.value || state.overviewCurrency || "USD";
  fCurr.innerHTML = currencies.map((c) => `<option value="${c}">${esc(c)}</option>`).join("");
  fCurr.value = currencies.includes(prevCurr) ? prevCurr : "USD";

  const pCurr = document.getElementById("plan-currency");
  pCurr.innerHTML = currencies.map((c) => `<option value="${c}">${esc(c)}</option>`).join("");
  pCurr.value = currencies.includes(state.planner.currency)
    ? state.planner.currency
    : state.overviewCurrency || "USD";

  const filterCurr = document.getElementById("filter-currency");
  filterCurr.innerHTML =
    `<option value="">${esc(t("ledger.allCurrencies"))}</option>` +
    currencies.map((c) => `<option value="${c}">${esc(c)}</option>`).join("");
  filterCurr.value = state.filters.currency;
}

// --- Navigation Helper ------------------------------------------------------

function switchTab(tabName) {
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    const active = btn.dataset.tab === tabName;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-selected", active ? "true" : "false");
  });
  document.querySelectorAll(".panel").forEach((panel) => {
    panel.hidden = panel.id !== `panel-${tabName}`;
  });
}

// --- Render All Views -------------------------------------------------------

function renderAll() {
  renderOverview();
  renderLedger();
  renderPlanner();
  renderAdvisorMeta();
}

// --- TAB 1: OVERVIEW RENDERER (0 Energy) ------------------------------------

function renderOverview() {
  const empty = document.getElementById("overview-empty");
  const content = document.getElementById("overview-content");

  if (!state.transactions.length) {
    empty.hidden = false;
    content.hidden = true;
    return;
  }
  empty.hidden = true;
  content.hidden = false;

  const currencies = availableCurrencies(state.transactions);
  if (!currencies.includes(state.overviewCurrency)) {
    state.overviewCurrency = overviewCurrencyOf(state.transactions);
  }
  const currency = state.overviewCurrency;
  const inCurrency = state.transactions.filter((tx) => currencyOf(tx) === currency);

  // Currency switcher pills
  const currWrap = document.getElementById("overview-currencies");
  currWrap.innerHTML = currencies
    .map(
      (c) =>
        `<button type="button" class="chip-btn ${c === currency ? "is-selected" : ""}" data-ov-currency="${esc(c)}">${esc(c)}</button>`
    )
    .join("");

  // Month selector
  const months = availableMonths(state.transactions, currency);
  if (state.overviewMonth !== "__all__" && !months.includes(state.overviewMonth)) {
    state.overviewMonth = months[0] || "";
  }
  const monthSel = document.getElementById("overview-month-select");
  monthSel.innerHTML =
    months.map((m) => `<option value="${esc(m)}">${esc(formatMonthLabel(m))}</option>`).join("") +
    `<option value="__all__">${esc(t("overview.allMonths"))}</option>`;
  monthSel.value = state.overviewMonth || months[0] || "__all__";

  const focusTxns =
    state.overviewMonth === "__all__"
      ? inCurrency
      : inCurrency.filter((tx) => monthKey(tx.date) === state.overviewMonth);

  const otherCount = state.transactions.length - inCurrency.length;
  const note = document.getElementById("overview-currency-note");
  note.hidden = otherCount === 0;
  note.textContent = t("overview.otherCurrencies", { currency, count: otherCount });

  // Health metrics
  const budget = budgetFor(state.budgets, currency);
  const effectiveBudget =
    state.overviewMonth === "__all__" ? budget * Math.max(1, months.length) : budget;
  const spent = focusTxns.reduce((sum, tx) => sum + (Number(tx.amount) || 0), 0);
  const remaining = effectiveBudget - spent;
  const usageRate = effectiveBudget > 0 ? (spent / effectiveBudget) * 100 : 0;

  let statusLabel = t("status.healthy");
  let statusType = "healthy";
  if (usageRate >= 100) {
    statusLabel = t("status.overspent");
    statusType = "danger";
  } else if (usageRate >= 85) {
    statusLabel = t("status.caution");
    statusType = "warning";
  } else if (usageRate >= 60) {
    statusLabel = t("status.good");
    statusType = "healthy";
  }

  document.getElementById("budget-currency").textContent = currencySymbol(currency);
  const budgetInput = document.getElementById("budget-input");
  if (document.activeElement !== budgetInput) {
    budgetInput.value = budget;
  }
  document.getElementById("health-spent").textContent = formatMoney(spent, currency);
  const remainingEl = document.getElementById("health-remaining");
  remainingEl.textContent = formatMoney(remaining, currency);
  remainingEl.classList.toggle("is-negative", remaining < 0);

  // Savings rate if income is configured for this currency
  const savingsEl = document.getElementById("health-savings-rate");
  const income =
    state.planner.currency === currency ? Number(state.planner.monthlyIncome) || 0 : 0;
  if (income > 0 && state.overviewMonth !== "__all__") {
    const sr = Math.round(((income - spent) / income) * 100);
    savingsEl.textContent = `${sr}%`;
    savingsEl.classList.toggle("is-negative", sr < 0);
  } else {
    savingsEl.classList.remove("is-negative");
    savingsEl.innerHTML = `<button type="button" class="btn-link" data-jump-planner="income">${esc(
      t("overview.savingsRateUnset")
    )}</button>`;
  }

  const badge = document.getElementById("health-badge");
  badge.textContent = statusLabel;
  badge.className = `badge ${statusType}`;
  const fill = document.getElementById("usage-bar-fill");
  fill.style.width = `${Math.min(Math.max(usageRate, 0), 100)}%`;
  fill.className = `usage-bar-fill ${statusType === "healthy" ? "" : statusType}`.trim();

  // Monthly Trend + Linear Forecast (0 Energy)
  const monthlyRows = computeMonthlyTotals(inCurrency, currency).slice(-6);
  const forecast = computeSpendingForecast(monthlyRows, 1);
  const trendContainer = document.getElementById("trend-months");
  const combined = [
    ...monthlyRows.map((r, i) => ({
      label: formatMonthLabel(r.month),
      amount: r.amount,
      accent: i === monthlyRows.length - 1,
      projected: false,
    })),
    ...forecast.forecast.map((f) => ({
      label: `${formatMonthLabel(f.month)} · ${t("overview.forecastTag")}`,
      amount: f.amount,
      accent: false,
      projected: true,
    })),
  ];
  renderTrendBars(trendContainer, combined, currency);

  const trendPill = document.getElementById("forecast-trend-pill");
  const forecastNote = document.getElementById("forecast-note");
  if (!forecast.insufficient) {
    const pct = Math.abs(Math.round(forecast.slopeRatio * 100));
    trendPill.hidden = false;
    trendPill.textContent =
      forecast.riskFlag === "up"
        ? t("overview.forecastUp", { pct })
        : forecast.riskFlag === "down"
          ? t("overview.forecastDown", { pct })
          : t("overview.forecastFlat");
    forecastNote.textContent = t("overview.forecastHint", {
      n: forecast.historyPoints,
      r2: forecast.rSquared.toFixed(2),
    });
  } else {
    trendPill.hidden = true;
    forecastNote.textContent = t("overview.forecastShortHint");
  }

  // Category Breakdown (clickable to filter Ledger + per-category budget caps)
  const categories = computeCategoryBreakdown(focusTxns);
  const catContainer = document.getElementById("trend-categories");
  const capsForCurrency = state.categoryBudgets[currency] || {};
  catContainer.innerHTML = "";
  if (!categories.length) {
    catContainer.innerHTML = `<p class="hint">${esc(t("ledger.noMatches"))}</p>`;
  } else {
    const maxCat = Math.max(...categories.map((c) => Math.abs(c.amount)), 1);
    categories.forEach((row, idx) => {
      const cap = Number(capsForCurrency[row.category]) || 0;
      const isOverCap = cap > 0 && row.amount > cap;
      const pct = cap > 0
        ? Math.min(100, Math.max(2, Math.round((row.amount / cap) * 100)))
        : Math.max(2, Math.round((Math.abs(row.amount) / maxCat) * 100));
      const el = document.createElement("div");
      el.className = "bar-row bar-row-clickable";
      el.tabIndex = 0;
      el.setAttribute("role", "button");
      el.dataset.jumpCategory = row.category;
      const valText =
        cap > 0
          ? `${formatMoney(row.amount, currency)} / ${formatMoney(cap, currency)}`
          : `${formatMoney(row.amount, currency)} (${Math.round(row.share * 100)}%)`;
      el.innerHTML = `
        <div class="bar-row-label">${esc(catLabel(row.category))}</div>
        <div class="bar-track"><div class="bar-fill ${isOverCap ? "is-over" : idx === 0 ? "is-accent" : ""}" style="width:${pct}%"></div></div>
        <div class="bar-row-value">${esc(valText)}</div>
      `;
      catContainer.appendChild(el);
    });
  }

  // Category Budget Caps Editor Drawer
  const capsDrawer = document.getElementById("cat-caps-drawer");
  capsDrawer.innerHTML = CATEGORIES.map((cat) => {
    const val = capsForCurrency[cat] || "";
    return `
      <label class="cat-cap-item">
        <span>${esc(catLabel(cat))}</span>
        <input type="number" min="0" step="10" data-cap-cat="${esc(cat)}" value="${esc(val)}" placeholder="${esc(t("overview.categoryCapPlaceholder"))}" />
      </label>
    `;
  }).join("");

  // Recurring & Subscriptions
  const recurring = detectRecurringCharges(inCurrency, currency);
  const recList = document.getElementById("recurring-list");
  if (!recurring.length) {
    recList.innerHTML = `<p class="hint">${esc(t("overview.recurringEmpty"))}</p>`;
  } else {
    recList.innerHTML = recurring
      .slice(0, 6)
      .map(
        (r) => `
      <div class="insight-row">
        <div class="insight-main">
          <div class="insight-title">${esc(r.merchant)}</div>
          <div class="insight-sub">${esc(catLabel(r.category))} · ${esc(
            t("overview.recurringMeta", {
              months: r.monthsCount,
              annual: formatMoney(r.annualEstimate, currency),
            })
          )}</div>
        </div>
        <div class="insight-right mono-num">${esc(formatMoney(r.typicalAmount, currency, 2))}/mo</div>
      </div>`
      )
      .join("");
  }

  // Anomalies
  const anomalies = detectAnomalies(inCurrency, currency, state.trustedMerchants);
  const anomList = document.getElementById("anomalies-list");
  const resetTrusted = document.getElementById("reset-trusted-btn");
  if (state.trustedMerchants.length) {
    resetTrusted.hidden = false;
    resetTrusted.textContent = t("overview.trustedReset", { n: state.trustedMerchants.length });
  } else {
    resetTrusted.hidden = true;
  }

  if (!anomalies.length) {
    anomList.innerHTML = `<p class="hint">${esc(t("overview.anomaliesEmpty", { currency }))}</p>`;
  } else {
    anomList.innerHTML = anomalies
      .map((a) => {
        const reason =
          a.reasonType === "category_spike"
            ? t("overview.anomalyCat", { x: a.catMultiple, cat: catLabel(a.category) })
            : t("overview.anomalyZ", { z: a.zScore });
        return `
      <div class="insight-row">
        <div class="insight-main">
          <div class="insight-title">${esc(a.merchant)} · <span class="hint">${esc(a.date)}</span></div>
          <div class="insight-sub">${esc(reason)}</div>
        </div>
        <div class="insight-right">
          <span class="mono-num">${esc(formatMoney(a.amount, currency, 2))}</span>
          <button type="button" class="btn-subtle btn-compact" data-trust-merchant="${esc(a.merchant)}">${esc(
            t("overview.trustMerchant")
          )}</button>
        </div>
      </div>`;
      })
      .join("");
  }
}

function renderTrendBars(container, rows, currency) {
  container.innerHTML = "";
  if (!rows.length) {
    container.innerHTML = `<p class="hint">${esc(t("ledger.emptyTable"))}</p>`;
    return;
  }
  const max = Math.max(...rows.map((r) => Math.abs(r.amount)), 1);
  for (const row of rows) {
    const pct = Math.max(2, Math.round((Math.abs(row.amount) / max) * 100));
    const fillClass = row.projected ? "is-projected" : row.accent ? "is-accent" : "";
    const el = document.createElement("div");
    el.className = "bar-row";
    el.innerHTML = `
      <div class="bar-row-label">${esc(row.label)}</div>
      <div class="bar-track"><div class="bar-fill ${fillClass}" style="width:${pct}%"></div></div>
      <div class="bar-row-value">${esc(formatMoney(row.amount, currency))}</div>
    `;
    container.appendChild(el);
  }
}

// --- TAB 2: LEDGER RENDERER (0 Energy + Optional AI Scan) -------------------

function getFilteredTransactions() {
  const q = state.filters.search.trim().toLowerCase();
  const cat = state.filters.category;
  const curr = state.filters.currency;
  const filtered = state.transactions.filter((tx) => {
    if (cat && tx.category !== cat) return false;
    if (curr && currencyOf(tx) !== curr) return false;
    if (q) {
      const hay = `${tx.merchant} ${tx.note || ""} ${tx.category} ${tx.date}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const sorted = [...filtered];
  if (state.filters.sort === "date_asc") {
    sorted.sort((a, b) => a.date.localeCompare(b.date));
  } else if (state.filters.sort === "amount_desc") {
    sorted.sort((a, b) => Number(b.amount) - Number(a.amount));
  } else if (state.filters.sort === "amount_asc") {
    sorted.sort((a, b) => Number(a.amount) - Number(b.amount));
  } else {
    sorted.sort((a, b) => b.date.localeCompare(a.date));
  }
  return sorted;
}

function sourceTagLabel(source) {
  if (source === "ai_scan") return t("ledger.sourceAi");
  if (source === "csv") return t("ledger.sourceCsv");
  if (source === "sample") return t("ledger.sourceSample");
  return t("ledger.sourceManual");
}

function renderLedger() {
  const rows = getFilteredTransactions();
  const table = document.getElementById("scan-table");
  const tbody = table.querySelector("tbody");
  const tfoot = table.querySelector("tfoot");
  const emptyMsg = document.getElementById("ledger-empty-msg");
  const countSummary = document.getElementById("ledger-count-summary");
  const clearBtn = document.getElementById("clear-transactions");

  countSummary.textContent = t("ledger.countSummary", {
    shown: rows.length,
    total: state.transactions.length,
  });
  clearBtn.hidden = state.transactions.length === 0;
  clearBtn.textContent = state.clearArmed
    ? t("ledger.clearConfirm", { n: state.transactions.length })
    : t("ledger.clearAll");

  if (!rows.length) {
    table.hidden = true;
    emptyMsg.hidden = false;
    emptyMsg.textContent = state.transactions.length ? t("ledger.noMatches") : t("ledger.emptyTable");
    return;
  }

  table.hidden = false;
  emptyMsg.hidden = true;
  tbody.innerHTML = "";

  const totals = new Map();
  for (const tx of rows) {
    const curr = currencyOf(tx);
    totals.set(curr, (totals.get(curr) || 0) + (Number(tx.amount) || 0));
    const tr = document.createElement("tr");
    const isRefund = Number(tx.amount) < 0;
    const noteHtml = tx.note ? ` · ${esc(tx.note)}` : "";
    tr.innerHTML = `
      <td class="date">${esc(tx.date)}</td>
      <td>
        <div class="merchant"><span>${esc(tx.merchant)}</span><i class="leader"></i></div>
        <div class="category">
          <span>${esc(catLabel(tx.category))}${noteHtml}</span>
          <span class="source-tag">${esc(sourceTagLabel(tx.source))}</span>
        </div>
      </td>
      <td class="num ${isRefund ? "is-refund" : ""}">${esc(formatMoney(tx.amount, curr, 2))}</td>
      <td class="actions-col">
        <div class="row-actions">
          <button type="button" class="btn-subtle row-action-btn" data-edit-id="${esc(tx.id)}">${esc(t("ledger.edit"))}</button>
          <button type="button" class="btn-ghost-danger row-action-btn" data-del-id="${esc(tx.id)}">${esc(t("ledger.delete"))}</button>
        </div>
      </td>
    `;
    tbody.appendChild(tr);
  }

  tfoot.innerHTML = [...totals.entries()]
    .map(
      ([curr, sum]) =>
        `<tr><td colspan="2">Total ${esc(curr)}</td><td class="num">${esc(formatMoney(sum, curr, 2))}</td><td></td></tr>`
    )
    .join("");
}

function renderScanStaging() {
  const wrap = document.getElementById("scan-staging");
  const title = document.getElementById("scan-staging-title");
  const rowsEl = document.getElementById("scan-staging-rows");

  if (!state.stagedScanRows.length) {
    wrap.hidden = true;
    return;
  }
  wrap.hidden = false;
  title.textContent = t("scan.reviewTitle", { n: state.stagedScanRows.length });
  rowsEl.innerHTML = state.stagedScanRows
    .map(
      (r, idx) => `
    <div class="staging-row" data-stage-idx="${idx}">
      <input type="date" data-sf="date" value="${esc(r.date)}" />
      <input type="text" data-sf="merchant" value="${esc(r.merchant)}" />
      <select data-sf="category">
        ${CATEGORIES.map((c) => `<option value="${c}" ${c === r.category ? "selected" : ""}>${esc(catLabel(c))}</option>`).join("")}
      </select>
      <input type="number" step="0.01" data-sf="amount" value="${esc(r.amount)}" />
      <input type="text" maxlength="3" data-sf="currency" value="${esc(currencyOf(r))}" />
    </div>`
    )
    .join("");
}

// --- TAB 3: PLANNER RENDERER (0 Energy) -------------------------------------

function ledgerAverageSpending(currency) {
  const monthly = computeMonthlyTotals(state.transactions, currency);
  if (!monthly.length) return 0;
  return Math.round(monthly.reduce((s, m) => s + m.amount, 0) / monthly.length);
}

function renderPlanner() {
  const currency = state.planner.currency || state.overviewCurrency || "USD";
  const ledgerAvg = ledgerAverageSpending(currency);

  const syncBtn = document.getElementById("plan-sync-spend");
  if (ledgerAvg > 0) {
    syncBtn.hidden = false;
    syncBtn.textContent = t("planner.spendingSync", { val: formatMoney(ledgerAvg, currency) });
  } else {
    syncBtn.hidden = true;
  }

  const spendInput = document.getElementById("plan-spending");
  if (!state.planner.spendingManual && ledgerAvg > 0 && document.activeElement !== spendInput) {
    state.planner.monthlySpending = String(ledgerAvg);
    spendInput.value = state.planner.monthlySpending;
  }

  const inCurr = state.transactions.filter((tx) => currencyOf(tx) === currency);
  const cats = computeCategoryBreakdown(inCurr);
  const monthly = computeMonthlyTotals(inCurr, currency);
  const monthCount = Math.max(1, monthly.length);
  const topCatMonthly = cats[0]
    ? { ...cats[0], amount: Math.round((cats[0].amount / monthCount) * 100) / 100 }
    : null;
  const fc = computeSpendingForecast(monthly, 1);
  const volatilityRatio = fc.average > 0 ? fc.volatility / fc.average : 0;

  const plan = computeDeterministicPlan({
    monthlyIncome: Number(state.planner.monthlyIncome) || 0,
    monthlySpending: Number(state.planner.monthlySpending) || 0,
    currentSavings: Number(state.planner.currentSavings) || 0,
    riskProfile: state.planner.riskProfile,
    horizonYears: Number(state.planner.horizonYears) || 5,
    targetAmount: Number(state.planner.goalAmount) || 0,
    topCategory: topCatMonthly,
    spendingVolatility: volatilityRatio,
  });

  // KPIs
  document.getElementById("plan-kpi-surplus").textContent = plan.hasIncome
    ? formatMoney(plan.monthlySurplus, currency)
    : "—";
  document.getElementById("plan-kpi-rate").textContent =
    plan.savingsRate !== null ? `${t("overview.savingsRate")}: ${plan.savingsRate}%` : "";

  document.getElementById("plan-kpi-emergency").textContent =
    plan.spending > 0 ? formatMoney(plan.emergencyTarget, currency) : "—";
  const emSub = document.getElementById("plan-kpi-emergency-sub");
  if (plan.spending <= 0) {
    emSub.textContent = "";
  } else if (plan.emergencyGap <= 0) {
    emSub.textContent = t("planner.emergencyFull", { t: plan.emergencyMonthsTarget });
  } else if (plan.monthsToEmergencyGoal > 0) {
    emSub.textContent = t("planner.emergencyGap", {
      gap: formatMoney(plan.emergencyGap, currency),
      m: plan.monthsToEmergencyGoal,
    });
  } else {
    emSub.textContent = t("planner.emergencyCovered", {
      m: plan.emergencyCoveredMonths ?? 0,
      t: plan.emergencyMonthsTarget,
    });
  }

  document.getElementById("plan-kpi-projected-label").textContent = t("planner.metricProjected", {
    y: plan.years,
  });
  document.getElementById("plan-kpi-projected").textContent = formatMoney(plan.projectedFinal, currency);
  document.getElementById("plan-kpi-growth-sub").textContent = `+${formatMoney(
    plan.projectedGrowth,
    currency
  )} (${plan.effectiveReturnPct}%/yr)`;

  const goalEl = document.getElementById("plan-kpi-goal");
  const goalSub = document.getElementById("plan-kpi-goal-sub");
  if (plan.goal > 0) {
    goalEl.textContent = plan.goalOnTrack
      ? t("planner.goalOnTrack")
      : t("planner.goalShortfall", { amt: formatMoney(plan.requiredMonthlyForGoal, currency) });
    goalSub.textContent = `${state.planner.goalName || t("planner.metricGoal")}: ${formatMoney(
      plan.goal,
      currency
    )}`;
  } else {
    goalEl.textContent = t("planner.goalNotSet");
    goalSub.textContent = "";
  }

  // Allocation Bar & Legend
  const allocBar = document.getElementById("plan-allocation-bar");
  allocBar.innerHTML = plan.splits
    .map((s) => `<div class="alloc-seg-${s.key}" style="width:${s.pct}%"></div>`)
    .join("");
  const labelByKey = {
    cash: t("planner.allocCash"),
    bonds: t("planner.allocBonds"),
    equities: t("planner.allocEquities"),
  };
  document.getElementById("plan-allocation-legend").innerHTML = plan.splits
    .map(
      (s) =>
        `<span class="alloc-legend-item"><i class="swatch swatch-${s.key}"></i>${esc(labelByKey[s.key])} <strong>${s.pct}%</strong></span>`
    )
    .join("");

  // Deterministic Explainable Rationale Steps
  const steps = buildDeterministicRationale(plan, currency);
  document.getElementById("plan-rationale-list").innerHTML = steps
    .map((line) => `<li>${esc(line)}</li>`)
    .join("");

  // Stacked Growth Milestone Bars
  const barsWrap = document.getElementById("plan-growth-bars");
  barsWrap.innerHTML = "";
  const sampleYears = pickMilestoneYears(plan.timeline);
  const maxBal = Math.max(...sampleYears.map((y) => y.balance), 1);
  for (const row of sampleYears) {
    const contribPct = Math.round((row.contributed / maxBal) * 100);
    const returnPct = Math.max(0, Math.round((row.growth / maxBal) * 100));
    const el = document.createElement("div");
    el.className = "bar-row";
    el.innerHTML = `
      <div class="bar-row-label">${state.lang === "zh" ? `第 ${row.year} 年` : `Year ${row.year}`}</div>
      <div class="bar-track">
        <div class="bar-fill-contrib" style="width:${contribPct}%"></div>
        <div class="bar-fill-return" style="width:${returnPct}%"></div>
      </div>
      <div class="bar-row-value">${esc(formatMoney(row.balance, currency))}</div>
    `;
    barsWrap.appendChild(el);
  }
}

function pickMilestoneYears(timeline) {
  if (timeline.length <= 6) return timeline;
  const out = [];
  const step = Math.ceil(timeline.length / 6);
  for (let i = 0; i < timeline.length; i += step) out.push(timeline[i]);
  if (out.at(-1) !== timeline.at(-1)) out.push(timeline.at(-1));
  return out;
}

function buildDeterministicRationale(plan, currency) {
  const zh = state.lang === "zh";
  const lines = [];
  if (plan.spending > 0) {
    if (plan.emergencyGap > 0) {
      lines.push(
        zh
          ? `因为你的月均支出为 ${formatMoney(plan.spending, currency)}，建议优先留足 ${plan.emergencyMonthsTarget} 个月应急金（${formatMoney(plan.emergencyTarget, currency)}），当前还差 ${formatMoney(plan.emergencyGap, currency)}。`
          : `Because monthly spending is ${formatMoney(plan.spending, currency)}, prioritize a ${plan.emergencyMonthsTarget}-month emergency buffer (${formatMoney(plan.emergencyTarget, currency)}); current gap is ${formatMoney(plan.emergencyGap, currency)}.`
      );
    } else {
      lines.push(
        zh
          ? `你的存款已覆盖 ${plan.emergencyMonthsTarget} 个月应急线（${formatMoney(plan.emergencyTarget, currency)}），超出部分可直接按比例投入长期组合。`
          : `Your savings already cover the ${plan.emergencyMonthsTarget}-month emergency cushion (${formatMoney(plan.emergencyTarget, currency)}), freeing excess cash for long-term allocation.`
      );
    }
  }
  if (plan.years <= 2) {
    lines.push(
      zh
        ? `因为规划期限较短（${plan.years} 年），方案自动压低权益占比至 10%，避免短期市场回撤影响到期用款。`
        : `Because your horizon is short (${plan.years} yr), equity weight is capped at 10% to protect against near-term drawdown risk.`
    );
  } else {
    const eq = plan.splits.find((s) => s.key === "equities")?.pct || 0;
    lines.push(
      zh
        ? `结合 ${plan.years} 年期限与当前风险偏好，配置 ${eq}% 宽基权益用于复利增值（假设年化 ${plan.effectiveReturnPct}%），并用债基与现金平衡波动。`
        : `With a ${plan.years}-year horizon and ${plan.riskProfile} profile, ${eq}% in broad equities targets long-term compounding (~${plan.effectiveReturnPct}%/yr) cushioned by bonds and cash.`
    );
  }
  if (plan.topCategory && plan.topCategory.amount > 0) {
    const cut15 = Math.round(plan.topCategory.amount * 0.15);
    lines.push(
      zh
        ? `账本中最大支出项是「${catLabel(plan.topCategory.category)}」（占比 ${Math.round(plan.topCategory.share * 100)}%）；若优化 15%，每月可额外释放约 ${formatMoney(cut15, currency)} 用于定投。`
        : `Your largest category is ${catLabel(plan.topCategory.category)} (${Math.round(plan.topCategory.share * 100)}% of spending); trimming it by 15% frees ~${formatMoney(cut15, currency)}/mo for investing.`
    );
  }
  if (!lines.length) {
    lines.push(
      zh
        ? "输入月收入与月支出即可获得实时应急金缺口、资产配置与复利测算（0 Energy）。"
        : "Enter monthly income and spending above for instant surplus, emergency cushion, and compounding projections (0 Energy)."
    );
  }
  return lines;
}

// --- TAB 4: ADVISOR RENDERER (0 Energy Instant + Optional Streaming AI) -----

function renderAdvisorMeta() {
  const currency = state.overviewCurrency || "USD";
  const count = state.transactions.filter((tx) => currencyOf(tx) === currency).length;
  document.getElementById("advisor-context-note").textContent = t("advisor.contextNote", {
    count,
    currency,
  });
}

function answerQuickQuestionLocally(kind) {
  const currency = state.overviewCurrency || "USD";
  const inCurr = state.transactions.filter((tx) => currencyOf(tx) === currency);
  const zh = state.lang === "zh";

  if (!inCurr.length) {
    return zh
      ? "账本里还没有交易记录。去「账本」手动记一笔或点「载入示例账本」，这里会 0 Energy 即时给出财务速查。"
      : "No transactions recorded yet. Add one in Ledger or load the sample ledger for instant 0-Energy insights.";
  }

  const latest = latestMonthOf(inCurr);
  const monthTxns = inCurr.filter((tx) => monthKey(tx.date) === latest);
  const spent = monthTxns.reduce((s, tx) => s + (Number(tx.amount) || 0), 0);
  const budget = budgetFor(state.budgets, currency);

  if (kind === "where") {
    const cats = computeCategoryBreakdown(monthTxns).slice(0, 4);
    const list = cats
      .map((c) => `• ${catLabel(c.category)}: ${formatMoney(c.amount, currency, 2)} (${Math.round(c.share * 100)}%)`)
      .join("\n");
    return zh
      ? `${formatMonthLabel(latest)} 共支出 ${formatMoney(spent, currency, 2)}（${monthTxns.length} 笔），主要流向：\n${list}`
      : `In ${formatMonthLabel(latest)}, you spent ${formatMoney(spent, currency, 2)} across ${monthTxns.length} transaction(s):\n${list}`;
  }

  if (kind === "pacing") {
    const rem = budget - spent;
    const pct = budget > 0 ? Math.round((spent / budget) * 100) : 0;
    const today = new Date();
    const daysInMonth = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate();
    const dayOfMonth = Math.max(1, today.getDate());
    const dailyAvg = spent / dayOfMonth;
    const daysLeft = Math.max(0, daysInMonth - dayOfMonth);
    const dailyAllowance = daysLeft > 0 ? Math.max(0, rem) / daysLeft : 0;
    return zh
      ? `${formatMonthLabel(latest)} 预算 ${formatMoney(budget, currency)}，已花 ${formatMoney(spent, currency, 2)}（${pct}%），剩余 ${formatMoney(rem, currency, 2)}。\n按当前日均 ${formatMoney(dailyAvg, currency, 2)}/天计算，剩余 ${daysLeft} 天日均可用约 ${formatMoney(dailyAllowance, currency, 2)}。`
      : `${formatMonthLabel(latest)}: spent ${formatMoney(spent, currency, 2)} of ${formatMoney(budget, currency)} (${pct}%), with ${formatMoney(rem, currency, 2)} left.\nAt ~${formatMoney(dailyAvg, currency, 2)}/day, your remaining ${daysLeft} day(s) allow ~${formatMoney(dailyAllowance, currency, 2)}/day.`;
  }

  if (kind === "recurring") {
    const rec = detectRecurringCharges(inCurr, currency);
    if (!rec.length) return t("overview.recurringEmpty");
    const totalMo = rec.reduce((s, r) => s + r.typicalAmount, 0);
    const lines = rec
      .slice(0, 6)
      .map((r) => `• ${r.merchant}: ~${formatMoney(r.typicalAmount, currency, 2)}/mo (~${formatMoney(r.annualEstimate, currency)}/yr)`)
      .join("\n");
    return zh
      ? `识别到 ${rec.length} 项固定支出，合计约 ${formatMoney(totalMo, currency, 2)}/月（约 ${formatMoney(totalMo * 12, currency)}/年）：\n${lines}`
      : `Detected ${rec.length} recurring charge(s) totaling ~${formatMoney(totalMo, currency, 2)}/mo (~${formatMoney(totalMo * 12, currency)}/yr):\n${lines}`;
  }

  // top merchants
  const byM = new Map();
  for (const tx of monthTxns) {
    if (Number(tx.amount) <= 0) continue;
    byM.set(tx.merchant, (byM.get(tx.merchant) || 0) + Number(tx.amount));
  }
  const top = [...byM.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
  const lines = top.map(([m, amt]) => `• ${m}: ${formatMoney(amt, currency, 2)}`).join("\n");
  return zh
    ? `${formatMonthLabel(latest)} 消费最高商户：\n${lines}`
    : `Top merchants in ${formatMonthLabel(latest)}:\n${lines}`;
}

function renderChatThread() {
  const thread = document.getElementById("chat-thread");
  const clearBtn = document.getElementById("ask-clear");
  if (!state.chatHistory.length) {
    thread.hidden = true;
    clearBtn.hidden = true;
    return;
  }
  thread.hidden = false;
  clearBtn.hidden = false;
  thread.innerHTML = state.chatHistory
    .map((m) => {
      const roleLabel = m.role === "user" ? (state.lang === "zh" ? "我" : "You") : "WeFinance AI";
      const metaRight = m.energyText ? m.energyText : "";
      return `
        <div class="chat-msg ${m.role === "user" ? "is-user" : ""}">
          <div class="chat-msg-meta"><span>${esc(roleLabel)}</span><span>${esc(metaRight)}</span></div>
          <div>${esc(m.text)}</div>
        </div>
      `;
    })
    .join("");
  thread.scrollTop = thread.scrollHeight;
}

// --- Event Wiring -----------------------------------------------------------

function wireHeaderAndTabs() {
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });
  document.getElementById("lang-toggle").addEventListener("click", () => {
    applyLocale(state.lang === "zh" ? "en" : "zh");
  });
}

function wireOverviewEvents() {
  document.getElementById("empty-add-btn").addEventListener("click", () => {
    switchTab("ledger");
    document.getElementById("f-merchant").focus();
  });

  const loadSample = async () => {
    const sample = buildSampleTransactions();
    state.transactions = ensureUniqueIds([...sample, ...state.transactions]);
    state.overviewCurrency = overviewCurrencyOf(state.transactions);
    state.overviewMonth = latestMonthOf(
      state.transactions.filter((tx) => currencyOf(tx) === state.overviewCurrency)
    );
    populateStaticSelects();
    renderAll();
    const saved = await persistTransactions();
    if (saved) {
      showToast(
        state.lang === "zh"
          ? `已载入 ${sample.length} 笔多币种示例账单（0 Energy）`
          : `Loaded ${sample.length} multi-currency sample transactions (0 Energy)`
      );
    }
  };
  document.getElementById("empty-sample-btn").addEventListener("click", loadSample);
  document.getElementById("load-sample-btn").addEventListener("click", loadSample);

  document.getElementById("empty-csv-btn").addEventListener("click", () => {
    switchTab("ledger");
    document.getElementById("csv-drawer").hidden = false;
    document.getElementById("csv-paste-input").focus();
  });

  document.getElementById("empty-scan-btn").addEventListener("click", () => {
    switchTab("ledger");
    const drawer = document.getElementById("scan-drawer");
    drawer.hidden = false;
    document.getElementById("toggle-scan-btn").setAttribute("aria-expanded", "true");
  });

  document.getElementById("overview-currencies").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-ov-currency]");
    if (!btn) return;
    state.overviewCurrency = btn.dataset.ovCurrency;
    state.overviewMonth = "";
    renderOverview();
    renderAdvisorMeta();
  });

  document.getElementById("health-savings-rate").addEventListener("click", (e) => {
    if (!e.target.closest("[data-jump-planner]")) return;
    state.planner.currency = state.overviewCurrency;
    document.getElementById("plan-currency").value = state.planner.currency;
    renderPlanner();
    switchTab("planner");
    document.getElementById("plan-income").focus();
  });

  document.getElementById("overview-month-select").addEventListener("change", (e) => {
    state.overviewMonth = e.target.value;
    renderOverview();
  });

  const budgetInput = document.getElementById("budget-input");
  budgetInput.addEventListener("change", async () => {
    const val = Number(budgetInput.value);
    state.budgets[state.overviewCurrency] =
      Number.isFinite(val) && val >= 0 ? val : DEFAULT_BUDGET;
    await persistBudgets();
    renderOverview();
  });

  document.getElementById("toggle-cat-caps").addEventListener("click", () => {
    const drawer = document.getElementById("cat-caps-drawer");
    drawer.hidden = !drawer.hidden;
  });

  document.getElementById("cat-caps-drawer").addEventListener("change", async (e) => {
    const input = e.target.closest("[data-cap-cat]");
    if (!input) return;
    const cat = input.dataset.capCat;
    const curr = state.overviewCurrency;
    if (!state.categoryBudgets[curr]) state.categoryBudgets[curr] = {};
    const val = Number(input.value);
    if (Number.isFinite(val) && val > 0) {
      state.categoryBudgets[curr][cat] = val;
    } else {
      delete state.categoryBudgets[curr][cat];
    }
    await persistCategoryBudgets();
    renderOverview();
  });

  // Jump from category bar -> filtered Ledger
  const jumpCategory = (el) => {
    const cat = el?.dataset?.jumpCategory;
    if (!cat) return;
    state.filters.category = cat;
    state.filters.currency = state.overviewCurrency;
    document.getElementById("filter-category").value = cat;
    document.getElementById("filter-currency").value = state.overviewCurrency;
    renderLedger();
    switchTab("ledger");
  };
  const trendCats = document.getElementById("trend-categories");
  trendCats.addEventListener("click", (e) => jumpCategory(e.target.closest("[data-jump-category]")));
  trendCats.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      jumpCategory(e.target.closest("[data-jump-category]"));
    }
  });

  // Trust merchant from anomaly card
  document.getElementById("anomalies-list").addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-trust-merchant]");
    if (!btn) return;
    const merchant = btn.dataset.trustMerchant;
    if (!state.trustedMerchants.includes(merchant)) {
      state.trustedMerchants.push(merchant);
      await persistTrustedMerchants();
      renderOverview();
    }
  });

  document.getElementById("reset-trusted-btn").addEventListener("click", async () => {
    state.trustedMerchants = [];
    await persistTrustedMerchants();
    renderOverview();
  });
}

function wireLedgerEvents() {
  const form = document.getElementById("txn-form");
  const fDate = document.getElementById("f-date");
  const fMerchant = document.getElementById("f-merchant");
  const fCategory = document.getElementById("f-category");
  const fType = document.getElementById("f-type");
  const fAmount = document.getElementById("f-amount");
  const fCurrency = document.getElementById("f-currency");
  const fNote = document.getElementById("f-note");
  const errDate = document.getElementById("err-date");
  const errMerchant = document.getElementById("err-merchant");
  const errAmount = document.getElementById("err-amount");
  const formStatus = document.getElementById("txn-form-status");

  fDate.value = todayIso();

  const validateField = (input, errEl, check, msgKey) => {
    const ok = check(input.value);
    input.classList.toggle("is-invalid", !ok);
    errEl.textContent = ok ? "" : t(msgKey);
    return ok;
  };

  // Validate on blur; clear error live on input (frontend craft standard)
  fMerchant.addEventListener("blur", () =>
    validateField(fMerchant, errMerchant, (v) => v.trim().length > 0, "ledger.errMerchant")
  );
  fMerchant.addEventListener("input", () => {
    if (fMerchant.classList.contains("is-invalid") && fMerchant.value.trim()) {
      fMerchant.classList.remove("is-invalid");
      errMerchant.textContent = "";
    }
  });
  fAmount.addEventListener("blur", () =>
    validateField(fAmount, errAmount, (v) => Number(v) > 0, "ledger.errAmount")
  );
  fAmount.addEventListener("input", () => {
    if (fAmount.classList.contains("is-invalid") && Number(fAmount.value) > 0) {
      fAmount.classList.remove("is-invalid");
      errAmount.textContent = "";
    }
  });
  fDate.addEventListener("blur", () =>
    validateField(fDate, errDate, (v) => /^\d{4}-\d{2}-\d{2}$/.test(v), "ledger.errDate")
  );

  const resetForm = () => {
    state.editingId = null;
    document.getElementById("txn-form-title").textContent = t("ledger.quickAdd");
    document.getElementById("txn-submit-btn").textContent = t("ledger.save");
    document.getElementById("txn-cancel-edit").hidden = true;
    fMerchant.value = "";
    fAmount.value = "";
    fNote.value = "";
    fType.value = "expense";
    fDate.value = todayIso();
    [fMerchant, fAmount, fDate].forEach((el) => el.classList.remove("is-invalid"));
    [errMerchant, errAmount, errDate].forEach((el) => (el.textContent = ""));
  };

  document.getElementById("txn-cancel-edit").addEventListener("click", resetForm);

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const ok1 = validateField(fDate, errDate, (v) => /^\d{4}-\d{2}-\d{2}$/.test(v), "ledger.errDate");
    const ok2 = validateField(fMerchant, errMerchant, (v) => v.trim().length > 0, "ledger.errMerchant");
    const ok3 = validateField(fAmount, errAmount, (v) => Number(v) > 0, "ledger.errAmount");
    if (!ok1 || !ok2 || !ok3) return;

    const rawAmt = Math.abs(Number(fAmount.value));
    const signedAmt = fType.value === "refund" ? -rawAmt : rawAmt;
    const txn = normalizeTransaction(
      {
        id: state.editingId || undefined,
        date: fDate.value,
        merchant: fMerchant.value,
        category: fCategory.value,
        amount: signedAmt,
        currency: fCurrency.value,
        note: fNote.value,
        source: "manual",
      },
      Date.now(),
      fCurrency.value
    );
    if (!txn) return;

    const wasEditing = Boolean(state.editingId);
    if (wasEditing) {
      state.transactions = state.transactions.map((old) =>
        old.id === state.editingId ? { ...txn, source: old.source || "manual" } : old
      );
    } else {
      state.transactions = ensureUniqueIds([txn, ...state.transactions]);
    }
    state.clearArmed = false;
    resetForm();
    populateStaticSelects();
    renderAll();
    const saved = await persistTransactions();
    if (saved) {
      setStatus(
        formStatus,
        wasEditing
          ? state.lang === "zh"
            ? "已保存修改"
            : "Saved changes."
          : state.lang === "zh"
            ? "已记入账本（0 Energy）"
            : "Added (0 Energy)."
      );
    } else {
      setStatus(formStatus, t("storage.saveFailed", { msg: "storage.set" }), true);
    }
  });

  // Table row Edit & Delete
  document.getElementById("scan-table").addEventListener("click", async (e) => {
    const editBtn = e.target.closest("[data-edit-id]");
    if (editBtn) {
      const tx = state.transactions.find((item) => item.id === editBtn.dataset.editId);
      if (!tx) return;
      state.editingId = tx.id;
      document.getElementById("txn-form-title").textContent = t("ledger.editTitle");
      document.getElementById("txn-submit-btn").textContent = t("ledger.update");
      document.getElementById("txn-cancel-edit").hidden = false;
      fDate.value = tx.date;
      fMerchant.value = tx.merchant;
      fCategory.value = tx.category;
      fType.value = Number(tx.amount) < 0 ? "refund" : "expense";
      fAmount.value = Math.abs(Number(tx.amount));
      fCurrency.value = currencyOf(tx);
      fNote.value = tx.note || "";
      fMerchant.focus();
      form.scrollIntoView({ behavior: "smooth", block: "nearest" });
      return;
    }

    const delBtn = e.target.closest("[data-del-id]");
    if (delBtn) {
      const id = delBtn.dataset.delId;
      const idx = state.transactions.findIndex((item) => item.id === id);
      if (idx === -1) return;
      const removed = state.transactions[idx];
      state.transactions = state.transactions.filter((item) => item.id !== id);
      if (state.editingId === id) resetForm();
      renderAll();
      await persistTransactions();
      showToast(
        state.lang === "zh" ? `已删除「${removed.merchant}」` : `Deleted "${removed.merchant}"`,
        t("ledger.undo"),
        async () => {
          state.transactions.splice(Math.min(idx, state.transactions.length), 0, removed);
          renderAll();
          await persistTransactions();
        }
      );
    }
  });

  // Filters
  document.getElementById("filter-search").addEventListener("input", (e) => {
    state.filters.search = e.target.value;
    renderLedger();
  });
  document.getElementById("filter-category").addEventListener("change", (e) => {
    state.filters.category = e.target.value;
    renderLedger();
  });
  document.getElementById("filter-currency").addEventListener("change", (e) => {
    state.filters.currency = e.target.value;
    renderLedger();
  });
  document.getElementById("filter-sort").addEventListener("change", (e) => {
    state.filters.sort = e.target.value;
    renderLedger();
  });

  // Safe two-step Clear All with Undo
  document.getElementById("clear-transactions").addEventListener("click", async () => {
    if (!state.clearArmed) {
      state.clearArmed = true;
      renderLedger();
      return;
    }
    const backup = [...state.transactions];
    state.clearArmed = false;
    state.transactions = [];
    renderAll();
    await persistTransactions();
    showToast(
      state.lang === "zh" ? `已清空 ${backup.length} 笔记录` : `Cleared ${backup.length} transaction(s)`,
      t("ledger.undo"),
      async () => {
        state.transactions = backup;
        populateStaticSelects();
        renderAll();
        await persistTransactions();
      }
    );
  });

  // CSV Drawer & Import/Export (0 Energy)
  document.getElementById("toggle-csv-btn").addEventListener("click", () => {
    const drawer = document.getElementById("csv-drawer");
    drawer.hidden = !drawer.hidden;
  });

  const csvStatus = document.getElementById("csv-status");
  const runCsvImport = async (rawText) => {
    const { transactions: parsed } = parseStatementCsv(rawText, state.overviewCurrency || "USD");
    if (!parsed.length) {
      setStatus(csvStatus, t("ledger.csvEmpty"), true);
      return;
    }
    state.transactions = ensureUniqueIds([...parsed, ...state.transactions]);
    document.getElementById("csv-paste-input").value = "";
    populateStaticSelects();
    renderAll();
    const saved = await persistTransactions();
    if (saved) {
      setStatus(csvStatus, t("ledger.csvImported", { n: parsed.length }));
    } else {
      setStatus(csvStatus, t("storage.saveFailed", { msg: "storage.set" }), true);
    }
  };

  document.getElementById("csv-import-run").addEventListener("click", () => {
    runCsvImport(document.getElementById("csv-paste-input").value);
  });

  document.getElementById("csv-file-input").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      await runCsvImport(text);
    } catch (err) {
      setStatus(csvStatus, err?.message || "Failed to read file", true);
    } finally {
      e.target.value = "";
    }
  });

  const downloadFile = (filename, mime, content) => {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  document.getElementById("export-csv-btn").addEventListener("click", () => {
    if (!state.transactions.length) {
      showToast(t("ledger.emptyTable"));
      return;
    }
    const csv = serializeTransactionsToCsv(state.transactions);
    downloadFile(`wefinance-ledger-${todayIso()}.csv`, "text/csv;charset=utf-8", `\uFEFF${csv}`);
    showToast(state.lang === "zh" ? "已导出完整 CSV（0 Energy）" : "Exported full CSV (0 Energy)");
  });

  document.getElementById("export-json-btn").addEventListener("click", () => {
    if (!state.transactions.length) {
      showToast(t("ledger.emptyTable"));
      return;
    }
    const json = JSON.stringify(
      { exported_at: new Date().toISOString(), budgets: state.budgets, transactions: state.transactions },
      null,
      2
    );
    downloadFile(`wefinance-ledger-${todayIso()}.json`, "application/json;charset=utf-8", json);
    showToast(state.lang === "zh" ? "已导出完整 JSON（0 Energy）" : "Exported full JSON (0 Energy)");
  });

  // Optional AI Receipt Scanner
  const scanToggle = document.getElementById("toggle-scan-btn");
  const scanDrawer = document.getElementById("scan-drawer");
  scanToggle.addEventListener("click", () => {
    const nextOpen = scanDrawer.hidden;
    scanDrawer.hidden = !nextOpen;
    scanToggle.setAttribute("aria-expanded", nextOpen ? "true" : "false");
  });

  const scanFile = document.getElementById("scan-file");
  const scanStatus = document.getElementById("scan-status");
  const scanEnergyBadge = document.getElementById("scan-energy-badge");

  scanFile.addEventListener("change", async () => {
    const file = scanFile.files?.[0];
    if (!file) return;
    setStatus(scanStatus, t("scan.scanning"));
    scanEnergyBadge.hidden = true;
    try {
      const prepared = await prepareReceiptImage(file);
      const res = await scanReceiptWithAi(anna, {
        base64: prepared.base64,
        mimeType: prepared.mimeType,
        defaultCurrency: state.overviewCurrency || "USD",
      });
      if (!res.transactions.length) {
        setStatus(scanStatus, t("scan.noRows"));
      } else {
        state.stagedScanRows = res.transactions;
        renderScanStaging();
        setStatus(scanStatus, "");
      }
      const energyStr = formatEnergyValue(res.quotaConsumed);
      if (energyStr) {
        scanEnergyBadge.textContent = t("scan.energyUsed", { e: energyStr });
        scanEnergyBadge.hidden = false;
      }
      refreshQuota();
    } catch (err) {
      setStatus(scanStatus, err?.message || String(err), true);
    } finally {
      scanFile.value = "";
    }
  });

  document.getElementById("scan-staging-rows").addEventListener("change", (e) => {
    const rowEl = e.target.closest("[data-stage-idx]");
    if (!rowEl) return;
    const idx = Number(rowEl.dataset.stageIdx);
    const field = e.target.dataset.sf;
    if (!field || !state.stagedScanRows[idx]) return;
    state.stagedScanRows[idx][field] =
      field === "amount" ? Number(e.target.value) : e.target.value;
  });

  document.getElementById("scan-commit-btn").addEventListener("click", async () => {
    const clean = state.stagedScanRows
      .map((r, i) => normalizeTransaction({ ...r, source: "ai_scan" }, Date.now() + i, state.overviewCurrency))
      .filter(Boolean);
    state.stagedScanRows = [];
    renderScanStaging();
    if (!clean.length) return;
    state.transactions = ensureUniqueIds([...clean, ...state.transactions]);
    populateStaticSelects();
    renderAll();
    const saved = await persistTransactions();
    if (saved) {
      showToast(
        state.lang === "zh" ? `已入账 ${clean.length} 笔识别交易` : `Added ${clean.length} scanned transaction(s)`
      );
    }
  });

  document.getElementById("scan-discard-btn").addEventListener("click", () => {
    state.stagedScanRows = [];
    renderScanStaging();
    setStatus(scanStatus, "");
  });
}

function wirePlannerEvents() {
  const bind = (id, key, opts = {}) => {
    const el = document.getElementById(id);
    el.addEventListener("input", () => {
      state.planner[key] = opts.number ? Number(el.value) || 0 : el.value;
      if (key === "monthlySpending") state.planner.spendingManual = true;
      renderPlanner();
      renderOverview();
    });
    el.addEventListener("change", () => persistPlanner());
  };

  bind("plan-currency", "currency");
  bind("plan-income", "monthlyIncome");
  bind("plan-spending", "monthlySpending");
  bind("plan-savings", "currentSavings");
  bind("plan-risk", "riskProfile");
  bind("plan-horizon", "horizonYears", { number: true });
  bind("plan-goal-name", "goalName");
  bind("plan-goal-amount", "goalAmount");

  document.getElementById("plan-sync-spend").addEventListener("click", async () => {
    const avg = ledgerAverageSpending(state.planner.currency || state.overviewCurrency);
    state.planner.monthlySpending = String(avg);
    state.planner.spendingManual = false;
    document.getElementById("plan-spending").value = state.planner.monthlySpending;
    renderPlanner();
    await persistPlanner();
  });

  // Optional AI Recommendations
  const recBtn = document.getElementById("rec-submit");
  const recStatus = document.getElementById("rec-status");
  const recCards = document.getElementById("rec-cards");
  const recEnergy = document.getElementById("rec-energy-badge");

  recBtn.addEventListener("click", async () => {
    const currency = state.planner.currency || state.overviewCurrency || "USD";
    const income = Number(state.planner.monthlyIncome) || 0;
    const spending = Number(state.planner.monthlySpending) || ledgerAverageSpending(currency);
    if (income <= 0 && !state.transactions.length) {
      setStatus(recStatus, t("planner.aiNeedsData"), true);
      return;
    }

    const deepReasoning = document.getElementById("rec-deep-toggle").checked;
    const inCurr = state.transactions.filter((tx) => currencyOf(tx) === currency);
    const monthCount = Math.max(1, computeMonthlyTotals(inCurr, currency).length);
    const cats = computeCategoryBreakdown(inCurr).slice(0, 5);
    const planSummary = [
      `Currency: ${currency}`,
      `Monthly income: ${income || "not provided"}`,
      `Monthly spending: ${spending}`,
      `Current savings: ${Number(state.planner.currentSavings) || 0}`,
      `Risk profile: ${state.planner.riskProfile}`,
      `Horizon: ${state.planner.horizonYears} years`,
      `Goal: ${state.planner.goalName || "general wealth building"} (target: ${state.planner.goalAmount || "unspecified"})`,
      cats.length
        ? `Top monthly average spending categories (across ${monthCount} mo): ${cats
            .map((c) => `${c.category} ${Math.round(c.amount / monthCount)}/mo (${Math.round(c.share * 100)}%)`)
            .join(", ")}`
        : "Top monthly average spending categories: none recorded",
    ].join("\n");

    recBtn.disabled = true;
    recEnergy.hidden = true;
    setStatus(recStatus, t("planner.aiLoading"));
    try {
      const res = await generateAiPlanRecommendations(anna, {
        planSummary,
        currency,
        riskProfile: state.planner.riskProfile,
        goalName: state.planner.goalName,
        horizonYears: state.planner.horizonYears,
        monthlyIncome: income,
        transactions: inCurr,
        lang: state.lang,
        deepReasoning,
      });
      recCards.innerHTML = (res.recommendations || [])
        .map((rec) => {
          const steps = (rec.rationale_steps || []).map((s) => `<li>${esc(s)}</li>`).join("");
          return `
            <div class="rec-card">
              <div class="rec-head">
                <h3>${esc(rec.title)}</h3>
                <span class="risk-level">${esc(rec.risk_level || state.planner.riskProfile)}</span>
              </div>
              <p>${esc(rec.summary)}</p>
              <div class="rec-why">${esc(t("planner.aiWhy"))}</div>
              <ol>${steps}</ol>
            </div>
          `;
        })
        .join("");
      setStatus(recStatus, "");
      const eStr = formatEnergyValue(res.quotaConsumed);
      if (eStr) {
        recEnergy.textContent = t("scan.energyUsed", { e: eStr });
        recEnergy.hidden = false;
      }
      refreshQuota();
    } catch (err) {
      setStatus(recStatus, err?.message || String(err), true);
    } finally {
      recBtn.disabled = false;
    }
  });
}

function wireAdvisorEvents() {
  const instantBox = document.getElementById("instant-answer");
  document.querySelectorAll("[data-quick]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.lastQuickKind = btn.dataset.quick;
      instantBox.textContent = answerQuickQuestionLocally(btn.dataset.quick);
      instantBox.hidden = false;
    });
  });

  // 0-Energy Affordability Checker
  const affordForm = document.getElementById("afford-form");
  const affordResult = document.getElementById("afford-result");
  affordForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const price = Number(document.getElementById("afford-price").value);
    const item = document.getElementById("afford-item").value.trim();
    const currency = state.overviewCurrency || "USD";
    const inCurr = state.transactions.filter((tx) => currencyOf(tx) === currency);
    const latest = latestMonthOf(inCurr);
    const spent = inCurr
      .filter((tx) => monthKey(tx.date) === latest)
      .reduce((s, tx) => s + (Number(tx.amount) || 0), 0);
    const budget = budgetFor(state.budgets, currency);
    const income =
      state.planner.currency === currency ? Number(state.planner.monthlyIncome) || 0 : 0;

    const res = evaluateAffordability({
      itemPrice: price,
      budget,
      spentThisMonth: spent,
      monthlyIncome: income,
      averageMonthlySpending: ledgerAverageSpending(currency) || spent,
    });
    if (!res) {
      affordResult.textContent = t("ledger.errAmount");
      affordResult.hidden = false;
      return;
    }
    const prefix = item ? `${item} (${formatMoney(price, currency, 2)}): ` : `${formatMoney(price, currency, 2)}: `;
    let msg = "";
    if (res.verdict === "over_budget") {
      msg = t("advisor.affordOver", {
        currency,
        over: formatMoney(Math.abs(res.afterPurchaseRemaining), currency, 2),
      });
    } else if (res.verdict === "tight") {
      msg = t("advisor.affordTight", {
        currency,
        rem: formatMoney(res.afterPurchaseRemaining, currency, 2),
      });
    } else {
      msg = t("advisor.affordComfortable", {
        currency,
        rem: formatMoney(res.afterPurchaseRemaining, currency, 2),
      });
    }
    if (res.monthsOfSurplus !== null) {
      msg += t("advisor.affordSurplus", { m: res.monthsOfSurplus });
    }
    affordResult.textContent = prefix + msg;
    affordResult.hidden = false;
  });

  // Optional Streaming AI Advisor
  const qInput = document.getElementById("ask-question");
  const askBtn = document.getElementById("ask-submit");
  const stopBtn = document.getElementById("ask-stop");
  const clearBtn = document.getElementById("ask-clear");
  const askStatus = document.getElementById("ask-status");

  stopBtn.addEventListener("click", () => {
    if (activeAbort) activeAbort.abort();
  });

  clearBtn.addEventListener("click", () => {
    state.chatHistory = [];
    renderChatThread();
    setStatus(askStatus, "");
  });

  askBtn.addEventListener("click", async () => {
    const question = qInput.value.trim();
    if (!question) {
      setStatus(askStatus, t("advisor.aiEmptyPrompt"), true);
      return;
    }
    const currency = state.overviewCurrency || "USD";
    const contextSummary = buildPrunedAiContext({
      transactions: state.transactions,
      currency,
      budget: budgetFor(state.budgets, currency),
      monthlyIncome:
        state.planner.currency === currency ? Number(state.planner.monthlyIncome) || 0 : 0,
      selectedMonth: state.overviewMonth === "__all__" ? null : state.overviewMonth,
    });

    const deepReasoning = document.getElementById("ask-deep-toggle").checked;
    const historyPrior = [...state.chatHistory];
    state.chatHistory.push({ role: "user", text: question });
    const assistantMsg = { role: "assistant", text: "...", energyText: "" };
    state.chatHistory.push(assistantMsg);
    renderChatThread();

    askBtn.disabled = true;
    stopBtn.hidden = false;
    setStatus(askStatus, t("advisor.aiThinking"));
    activeAbort = new AbortController();

    try {
      const res = await askAdvisorWithAi(anna, {
        question,
        contextSummary,
        history: historyPrior,
        lang: state.lang,
        deepReasoning,
        signal: activeAbort.signal,
        onToken: (partial) => {
          assistantMsg.text = partial;
          renderChatThread();
        },
      });
      assistantMsg.text = res.text;
      const eStr = formatEnergyValue(res.quotaConsumed);
      assistantMsg.energyText = eStr ? t("scan.energyUsed", { e: eStr }) : "";
      renderChatThread();
      qInput.value = "";
      setStatus(askStatus, "");
      refreshQuota();
    } catch (err) {
      // Preserve user's typed question on error (frontend craft standard)
      state.chatHistory.pop();
      state.chatHistory.pop();
      renderChatThread();
      setStatus(askStatus, err?.message || String(err), err?.message !== "Cancelled.");
    } finally {
      activeAbort = null;
      askBtn.disabled = false;
      stopBtn.hidden = true;
    }
  });
}

// --- Hydrate & Boot ---------------------------------------------------------

function syncPlannerInputsFromState() {
  document.getElementById("plan-currency").value = state.planner.currency || "USD";
  document.getElementById("plan-income").value = state.planner.monthlyIncome ?? "";
  document.getElementById("plan-spending").value = state.planner.monthlySpending ?? "";
  document.getElementById("plan-savings").value = state.planner.currentSavings ?? "";
  document.getElementById("plan-risk").value = state.planner.riskProfile || "balanced";
  document.getElementById("plan-horizon").value = state.planner.horizonYears || 5;
  document.getElementById("plan-goal-name").value = state.planner.goalName || "";
  document.getElementById("plan-goal-amount").value = state.planner.goalAmount ?? "";
}

async function main() {
  anna = await AnnaAppRuntime.connect();

  // Sync theme & locale immediately (SDK v0.24+) with graceful fallback
  if (typeof anna.onThemeChange === "function") {
    anna.onThemeChange(({ theme }) => applyTheme(theme));
  } else if (anna.theme) {
    applyTheme(anna.theme);
  }

  const initialLang = resolveLang(anna.locale || navigator.language);
  state.lang = initialLang;
  if (typeof anna.onLocaleChange === "function") {
    anna.onLocaleChange(({ lang }) => {
      const next = resolveLang(lang);
      if (next !== state.lang) applyLocale(next);
    });
  }

  // Hydrate persistent APS state (all 0 Energy)
  const [storedTxns, storedBudgets, legacyBudget, storedCatBudgets, storedTrusted, storedPlanner] =
    await Promise.all([
      anna.storage.get({ key: "transactions" }),
      anna.storage.get({ key: "budgets" }),
      anna.storage.get({ key: "budget" }),
      anna.storage.get({ key: "category_budgets" }),
      anna.storage.get({ key: "trusted_merchants" }),
      anna.storage.get({ key: "planner_profile" }),
    ]);

  const hasVal = (res) => res && res.exists !== false && res.value !== null && res.value !== undefined;
  if (hasVal(storedTxns) && Array.isArray(storedTxns.value)) {
    state.transactions = ensureUniqueIds(
      storedTxns.value
        .map((r, i) => normalizeTransaction(r, i, currencyOf(r)))
        .filter(Boolean)
    );
  }
  state.overviewCurrency = overviewCurrencyOf(state.transactions);
  state.budgets = migrateBudgets(
    hasVal(storedBudgets) ? storedBudgets.value : null,
    hasVal(legacyBudget) ? legacyBudget.value : null,
    state.overviewCurrency
  );
  if (hasVal(storedCatBudgets) && typeof storedCatBudgets.value === "object") {
    state.categoryBudgets = storedCatBudgets.value || {};
  }
  if (hasVal(storedTrusted) && Array.isArray(storedTrusted.value)) {
    state.trustedMerchants = storedTrusted.value;
  }
  if (hasVal(storedPlanner) && typeof storedPlanner.value === "object") {
    state.planner = { ...state.planner, ...storedPlanner.value };
  } else {
    state.planner.currency = state.overviewCurrency;
  }

  wireHeaderAndTabs();
  wireOverviewEvents();
  wireLedgerEvents();
  wirePlannerEvents();
  wireAdvisorEvents();

  applyLocale(state.lang);
  syncPlannerInputsFromState();
  renderPlanner();

  document.getElementById("boot-loading").hidden = true;
  switchTab("overview");

  // Best-effort read of live remaining Anna Energy (never blocks boot)
  refreshQuota();
}

main().catch((err) => {
  const boot = document.getElementById("boot-loading");
  if (boot) {
    boot.textContent = `Failed to start WeFinance: ${err?.message || err}`;
    boot.classList.add("is-error");
  }
});
