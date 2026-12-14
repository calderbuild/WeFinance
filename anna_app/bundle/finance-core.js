/**
 * Pure, zero-DOM personal finance computation engine for WeFinance (Tier 0 · 0 Energy).
 *
 * Every function in this module runs deterministically in the browser with zero
 * network or AI calls, powering manual ledger management, CSV import/export,
 * multi-currency budgeting, linear spending forecasts, recurring charge detection,
 * statistical anomaly alerts, deterministic financial planning, and instant Q&A.
 */

export const DEFAULT_BUDGET = 5000;

export const CATEGORIES = [
  "Dining",
  "Groceries",
  "Transport",
  "Shopping",
  "Entertainment",
  "Healthcare",
  "Education",
  "Housing",
  "Utilities",
  "Other",
];

export const COMMON_CURRENCIES = ["USD", "CNY", "EUR", "GBP", "JPY", "SGD", "HKD", "CAD", "AUD"];

const CATEGORY_ALIASES = {
  // English variations
  food: "Dining",
  restaurant: "Dining",
  coffee: "Dining",
  cafe: "Dining",
  dining: "Dining",
  grocery: "Groceries",
  groceries: "Groceries",
  supermarket: "Groceries",
  market: "Groceries",
  transit: "Transport",
  transport: "Transport",
  transportation: "Transport",
  travel: "Transport",
  commute: "Transport",
  uber: "Transport",
  taxi: "Transport",
  gas: "Transport",
  fuel: "Transport",
  shop: "Shopping",
  shopping: "Shopping",
  retail: "Shopping",
  clothing: "Shopping",
  electronics: "Shopping",
  entertainment: "Entertainment",
  subscription: "Entertainment",
  subscriptions: "Entertainment",
  streaming: "Entertainment",
  media: "Entertainment",
  health: "Healthcare",
  healthcare: "Healthcare",
  medical: "Healthcare",
  pharmacy: "Healthcare",
  education: "Education",
  tuition: "Education",
  books: "Education",
  course: "Education",
  housing: "Housing",
  rent: "Housing",
  mortgage: "Housing",
  utilities: "Utilities",
  utility: "Utilities",
  internet: "Utilities",
  phone: "Utilities",
  electric: "Utilities",
  electricity: "Utilities",
  water: "Utilities",
  other: "Other",
  // Chinese variations
  餐饮: "Dining",
  餐饮美食: "Dining",
  饮食: "Dining",
  外卖: "Dining",
  咖啡: "Dining",
  买菜: "Groceries",
  日用百货: "Groceries",
  超市: "Groceries",
  生鲜: "Groceries",
  交通: "Transport",
  交通出行: "Transport",
  出行: "Transport",
  打车: "Transport",
  地铁: "Transport",
  购物: "Shopping",
  购物消费: "Shopping",
  服饰: "Shopping",
  数码: "Shopping",
  网购: "Shopping",
  娱乐: "Entertainment",
  休闲娱乐: "Entertainment",
  文体娱乐: "Entertainment",
  会员: "Entertainment",
  医疗: "Healthcare",
  医疗健康: "Healthcare",
  医药: "Healthcare",
  教育: "Education",
  学习: "Education",
  培训: "Education",
  住房: "Housing",
  房租: "Housing",
  物业: "Housing",
  水电: "Utilities",
  通讯: "Utilities",
  水电煤: "Utilities",
  充值缴费: "Utilities",
  其他: "Other",
};

const CURRENCY_SYMBOL_MAP = {
  $: "USD",
  US$: "USD",
  "¥": "CNY",
  "￥": "CNY",
  元: "CNY",
  RMB: "CNY",
  "€": "EUR",
  "£": "GBP",
  "S$": "SGD",
  "HK$": "HKD",
  "C$": "CAD",
  "A$": "AUD",
};

const TYPO_FIELD_MAP = {
  amout: "amount",
  marchant: "merchant",
  catagory: "category",
};

export function todayIso(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function normalizeCategory(raw) {
  const cleaned = String(raw ?? "").trim();
  if (!cleaned) return "Other";
  const exact = CATEGORIES.find((c) => c.toLowerCase() === cleaned.toLowerCase());
  if (exact) return exact;
  const lower = cleaned.toLowerCase();
  if (CATEGORY_ALIASES[lower]) return CATEGORY_ALIASES[lower];
  if (CATEGORY_ALIASES[cleaned]) return CATEGORY_ALIASES[cleaned];
  for (const [alias, target] of Object.entries(CATEGORY_ALIASES)) {
    if (alias.length >= 2 && lower.includes(alias)) return target;
  }
  return "Other";
}

export function normalizeCurrency(raw, fallback = "USD") {
  const s = String(raw ?? "").trim();
  if (!s) return fallback;
  if (CURRENCY_SYMBOL_MAP[s]) return CURRENCY_SYMBOL_MAP[s];
  const upper = s.toUpperCase();
  if (CURRENCY_SYMBOL_MAP[upper]) return CURRENCY_SYMBOL_MAP[upper];
  if (/^[A-Z]{3}$/.test(upper)) return upper;
  return fallback;
}

export function normalizeDate(raw, fallbackDate = todayIso()) {
  const s = String(raw ?? "").trim();
  if (!s) return fallbackDate;
  // YYYY-MM-DD, YYYY/MM/DD, YYYY.MM.DD (optionally followed by time)
  const ymd = s.match(/(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (ymd) {
    const y = Number(ymd[1]);
    const m = Number(ymd[2]);
    const d = Number(ymd[3]);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    }
  }
  // MM/DD/YYYY
  const mdy = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (mdy) {
    const a = Number(mdy[1]);
    const b = Number(mdy[2]);
    const y = Number(mdy[3]);
    const [m, d] = a > 12 ? [b, a] : [a, b];
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    }
  }
  return fallbackDate;
}

export function generateTransactionId(txn, salt = "") {
  const raw = [
    String(txn.date || ""),
    String(txn.merchant || "").trim().toLowerCase(),
    Number(txn.amount || 0).toFixed(2),
    String(txn.currency || "USD").toUpperCase(),
    String(salt),
  ].join("|");
  // Fast deterministic 64-bit FNV-1a pair (no async SubtleCrypto dependency)
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < raw.length; i += 1) {
    const c = raw.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= c ^ (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `tx_${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}

export function normalizeTransaction(input, idx = 0, defaultCurrency = "USD") {
  if (!input || typeof input !== "object") return null;
  const raw = { ...input };
  for (const [typo, correct] of Object.entries(TYPO_FIELD_MAP)) {
    if (typo in raw && !(correct in raw)) {
      raw[correct] = raw[typo];
    }
  }
  const amountVal = parseAmount(raw.amount);
  if (amountVal === null || !Number.isFinite(amountVal) || amountVal === 0) return null;

  const merchant = String(raw.merchant ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  const date = normalizeDate(raw.date);
  const currency = normalizeCurrency(raw.currency, defaultCurrency);
  const category = normalizeCategory(raw.category);
  const note = String(raw.note ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 140);
  const source = raw.source === "ai_scan" || raw.source === "csv" || raw.source === "sample"
    ? raw.source
    : "manual";

  const txn = {
    id:
      typeof raw.id === "string" && raw.id.trim()
        ? raw.id.trim()
        : generateTransactionId({ date, merchant: merchant || "Unknown Merchant", amount: amountVal, currency }, idx),
    date,
    merchant: merchant || "Unknown Merchant",
    category,
    amount: Math.round(amountVal * 100) / 100,
    currency,
    note,
    source,
  };
  return txn;
}

export function parseAmount(raw) {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  if (raw === null || raw === undefined) return null;
  let text = String(raw).trim();
  if (!text) return null;
  // Accounting negative notation: ($42.50) -> -42.50
  let neg = false;
  if (/^\(.*\)$/.test(text)) {
    neg = true;
    text = text.slice(1, -1).trim();
  }
  // Strip currency symbols, spaces, thousand separators
  text = text.replace(/^(US\$|HK\$|S\$|C\$|A\$|RMB|CNY|USD|EUR|GBP|JPY|[$¥￥€£])/i, "").trim();
  text = text.replace(/,/g, "").replace(/\s+/g, "");
  const num = Number(text);
  if (!Number.isFinite(num)) return null;
  return neg ? -Math.abs(num) : num;
}

export function ensureUniqueIds(transactions) {
  const seen = new Set();
  return transactions.map((t, idx) => {
    let id = t.id || generateTransactionId(t, idx);
    while (seen.has(id)) {
      id = `${id}_${idx}`;
    }
    seen.add(id);
    return { ...t, id };
  });
}

// --- Budgets & Currency Helpers ---------------------------------------------

export const currencyOf = (t) => normalizeCurrency(t?.currency, "USD");

export function monthKey(dateStr) {
  return typeof dateStr === "string" ? dateStr.slice(0, 7) : "";
}

export function budgetFor(budgets, currency) {
  const value = budgets?.[currency];
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : DEFAULT_BUDGET;
}

export function migrateBudgets(storedBudgets, legacyBudget, currency) {
  if (storedBudgets && typeof storedBudgets === "object" && !Array.isArray(storedBudgets)) {
    return { ...storedBudgets };
  }
  if (typeof legacyBudget === "number" && Number.isFinite(legacyBudget) && legacyBudget >= 0) {
    return { [currency || "USD"]: legacyBudget };
  }
  return {};
}

export function availableCurrencies(transactions) {
  const counts = new Map();
  for (const t of transactions) {
    const c = currencyOf(t);
    counts.set(c, (counts.get(c) || 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([c]) => c);
}

export function latestMonthOf(transactions) {
  return transactions
    .map((t) => monthKey(t.date))
    .filter((k) => /^\d{4}-\d{2}$/.test(k))
    .sort()
    .at(-1);
}

export function availableMonths(transactions, currency = null) {
  const set = new Set();
  for (const t of transactions) {
    if (currency && currencyOf(t) !== currency) continue;
    const key = monthKey(t.date);
    if (/^\d{4}-\d{2}$/.test(key)) set.add(key);
  }
  return [...set].sort().reverse();
}

export function overviewCurrencyOf(transactions) {
  const latestMonth = latestMonthOf(transactions);
  const latestMonthTxns = transactions.filter((t) => monthKey(t.date) === latestMonth);
  const pool = latestMonthTxns.length ? latestMonthTxns : transactions;
  const counts = new Map();
  for (const t of pool) {
    const c = currencyOf(t);
    counts.set(c, (counts.get(c) || 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || "USD";
}

// --- Analytics: Totals, Trends, Linear Forecast, Recurring, Anomalies -------

export function computeMonthlyTotals(transactions, currency) {
  const totals = new Map();
  for (const t of transactions) {
    if (currency && currencyOf(t) !== currency) continue;
    const key = monthKey(t.date);
    if (!key) continue;
    totals.set(key, (totals.get(key) || 0) + (Number(t.amount) || 0));
  }
  return [...totals.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([month, amount]) => ({ month, amount: Math.round(amount * 100) / 100 }));
}

export function computeCategoryBreakdown(transactions) {
  const totals = new Map();
  let grandTotal = 0;
  for (const t of transactions) {
    const amt = Number(t.amount) || 0;
    const cat = normalizeCategory(t.category);
    totals.set(cat, (totals.get(cat) || 0) + amt);
    grandTotal += amt;
  }
  return [...totals.entries()]
    .filter(([, amt]) => amt !== 0)
    .sort((a, b) => b[1] - a[1])
    .map(([category, amount]) => ({
      category,
      amount: Math.round(amount * 100) / 100,
      share: grandTotal > 0 ? amount / grandTotal : 0,
    }));
}

export function nextMonthKey(ym, step = 1) {
  const [yStr, mStr] = ym.split("-");
  const y = Number(yStr);
  const m = Number(mStr);
  const total = y * 12 + (m - 1) + step;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  return `${String(ny).padStart(4, "0")}-${String(nm).padStart(2, "0")}`;
}

/**
 * Deterministic linear-trend spending forecast (ported from modules/analysis.py).
 * Zero LLM calls. Requires >= 3 months of history for regression; for 1-2 months
 * returns a conservative average baseline so the UI always stays informative.
 */
export function computeSpendingForecast(monthlyRows, periodsAhead = 3) {
  if (!monthlyRows.length) {
    return {
      insufficient: true,
      historyPoints: 0,
      method: "none",
      riskFlag: "flat",
      rSquared: 0,
      slopePerMonth: 0,
      slopeRatio: 0,
      volatility: 0,
      average: 0,
      forecast: [],
    };
  }
  const n = monthlyRows.length;
  const ys = monthlyRows.map((r) => Number(r.amount) || 0);
  const meanY = ys.reduce((s, v) => s + v, 0) / n;
  const lastMonth = monthlyRows[n - 1].month;

  if (n < 3) {
    const baseline = Math.max(0, Math.round(meanY * 100) / 100);
    const forecast = Array.from({ length: periodsAhead }, (_, i) => ({
      month: nextMonthKey(lastMonth, i + 1),
      amount: baseline,
    }));
    return {
      insufficient: true,
      historyPoints: n,
      method: "moving_average",
      riskFlag: "flat",
      rSquared: 0,
      slopePerMonth: 0,
      slopeRatio: 0,
      volatility: 0,
      average: baseline,
      forecast,
    };
  }

  const meanX = (n - 1) / 2;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i += 1) {
    const dx = i - meanX;
    num += dx * (ys[i] - meanY);
    den += dx * dx;
  }
  const slope = den > 0 ? num / den : 0;
  const intercept = meanY - slope * meanX;

  let ssTot = 0;
  let ssRes = 0;
  for (let i = 0; i < n; i += 1) {
    const pred = slope * i + intercept;
    const res = ys[i] - pred;
    ssRes += res * res;
    ssTot += (ys[i] - meanY) ** 2;
  }
  const rSquared = ssTot > 0 ? Math.max(0, Math.min(1, 1 - ssRes / ssTot)) : 0;
  const volatility = Math.sqrt(ssRes / n);
  const slopeRatio = meanY > 0 ? slope / meanY : 0;
  const riskFlag = slopeRatio > 0.05 ? "up" : slopeRatio < -0.05 ? "down" : "flat";

  const forecast = Array.from({ length: periodsAhead }, (_, i) => ({
    month: nextMonthKey(lastMonth, i + 1),
    amount: Math.max(0, Math.round((slope * (n + i) + intercept) * 100) / 100),
  }));

  return {
    insufficient: false,
    historyPoints: n,
    method: "linear_trend",
    riskFlag,
    rSquared: Math.round(rSquared * 100) / 100,
    slopePerMonth: Math.round(slope * 100) / 100,
    slopeRatio: Math.round(slopeRatio * 1000) / 1000,
    volatility: Math.round(volatility * 100) / 100,
    average: Math.round(meanY * 100) / 100,
    forecast,
  };
}

/**
 * Detect recurring bills & subscriptions deterministically:
 * groups positive charges by normalized merchant name; flags merchants appearing
 * in >= 2 distinct months with consistent amounts (<= 25% spread from median).
 */
export function detectRecurringCharges(transactions, currency) {
  const byMerchant = new Map();
  for (const t of transactions) {
    if (currency && currencyOf(t) !== currency) continue;
    const amt = Number(t.amount) || 0;
    if (amt <= 0) continue;
    const key = String(t.merchant || "").trim().toLowerCase();
    if (!key || key === "unknown merchant") continue;
    const bucket = byMerchant.get(key) || {
      merchant: t.merchant,
      category: t.category,
      months: new Set(),
      amounts: [],
      lastDate: t.date,
    };
    const mk = monthKey(t.date);
    if (mk) bucket.months.add(mk);
    bucket.amounts.push(amt);
    if (t.date > bucket.lastDate) bucket.lastDate = t.date;
    byMerchant.set(key, bucket);
  }

  const recurring = [];
  for (const b of byMerchant.values()) {
    if (b.months.size < 2) continue;
    const sorted = [...b.amounts].sort((a, c) => a - c);
    const median = sorted[Math.floor(sorted.length / 2)];
    if (median <= 0) continue;
    const maxDev = Math.max(...sorted.map((v) => Math.abs(v - median) / median));
    if (maxDev <= 0.25) {
      recurring.push({
        merchant: b.merchant,
        category: b.category,
        monthsCount: b.months.size,
        typicalAmount: Math.round(median * 100) / 100,
        annualEstimate: Math.round(median * 12 * 100) / 100,
        lastDate: b.lastDate,
      });
    }
  }
  return recurring.sort((a, b) => b.typicalAmount - a.typicalAmount);
}

/**
 * Detect statistical spending anomalies (0 Energy):
 * combines Z-score >= 1.8 (with >= 4 positive transactions) and category-median spike
 * (> 2.5x same-category median when category has >= 3 rows), excluding trusted merchants.
 */
export function detectAnomalies(transactions, currency, trustedMerchants = []) {
  const trusted = new Set(trustedMerchants.map((m) => String(m).trim().toLowerCase()));
  const recurring = new Set(
    detectRecurringCharges(transactions, currency).map((r) => String(r.merchant).trim().toLowerCase())
  );
  const rows = transactions.filter(
    (t) =>
      (!currency || currencyOf(t) === currency) &&
      Number(t.amount) > 0 &&
      !recurring.has(String(t.merchant || "").trim().toLowerCase())
  );
  if (rows.length < 4) return [];

  const amounts = rows.map((r) => Number(r.amount));
  const mean = amounts.reduce((s, v) => s + v, 0) / amounts.length;
  const variance = amounts.reduce((s, v) => s + (v - mean) ** 2, 0) / amounts.length;
  const std = Math.sqrt(variance);

  const byCat = new Map();
  for (const r of rows) {
    const arr = byCat.get(r.category) || [];
    arr.push(Number(r.amount));
    byCat.set(r.category, arr);
  }

  const flags = [];
  for (const r of rows) {
    if (trusted.has(String(r.merchant).trim().toLowerCase())) continue;
    const amt = Number(r.amount);
    const z = std > 0 ? (amt - mean) / std : 0;
    const catAmts = (byCat.get(r.category) || []).slice().sort((a, b) => a - b);
    const catMed = catAmts.length >= 3 ? catAmts[Math.floor(catAmts.length / 2)] : null;
    const catMultiple = catMed && catMed > 0 ? amt / catMed : 0;

    if (z >= 1.8 || catMultiple >= 2.5) {
      flags.push({
        id: r.id,
        date: r.date,
        merchant: r.merchant,
        category: r.category,
        amount: amt,
        currency: currencyOf(r),
        zScore: Math.round(z * 10) / 10,
        catMultiple: Math.round(catMultiple * 10) / 10,
        reasonType: catMultiple >= 2.5 ? "category_spike" : "zscore_outlier",
      });
    }
  }
  return flags.sort((a, b) => b.amount - a.amount).slice(0, 6);
}

// --- CSV / TSV Import & Export (0 Energy) -----------------------------------

export function parseCsvLine(line, delimiter = ",") {
  const fields = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      fields.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  fields.push(cur.trim());
  return fields;
}

const HEADER_MATCHERS = {
  date: /^(date|time|transaction\s*date|posted\s*date|日期|交易时间|时间)$/i,
  merchant: /^(merchant|description|payee|vendor|name|counterparty|交易对方|商户|商品|备注|摘要)$/i,
  category: /^(category|type|tag|分类|交易类型|类别)$/i,
  amount: /^(amount|total|price|debit|value|金额|金额\(元\)|交易金额|支出)$/i,
  currency: /^(currency|curr|ccy|币种|货币)$/i,
  direction: /^(in\/out|direction|flow|收\/支|收支)$/i,
  note: /^(note|memo|notes|备注|说明)$/i,
};

function detectDelimiter(lines) {
  const sample = lines.slice(0, 5).join("\n");
  const tabs = (sample.match(/\t/g) || []).length;
  const commas = (sample.match(/,/g) || []).length;
  return tabs > commas ? "\t" : ",";
}

export function parseStatementCsv(text, defaultCurrency = "USD") {
  const cleanText = String(text ?? "").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const rawLines = cleanText
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  if (!rawLines.length) return { transactions: [], skipped: 0, detectedHeader: false };

  const delimiter = detectDelimiter(rawLines);

  // Locate header row (WeChat/Alipay exports often have metadata rows at the top)
  let headerIdx = -1;
  let colMap = {};
  for (let i = 0; i < Math.min(rawLines.length, 25); i += 1) {
    const cols = parseCsvLine(rawLines[i], delimiter);
    const candidate = {};
    cols.forEach((col, cIdx) => {
      const normalized = col.replace(/^["']|["']$/g, "").trim();
      for (const [field, regex] of Object.entries(HEADER_MATCHERS)) {
        if (!(field in candidate) && regex.test(normalized)) {
          candidate[field] = cIdx;
        }
      }
    });
    if ("amount" in candidate && ("merchant" in candidate || "date" in candidate)) {
      headerIdx = i;
      colMap = candidate;
      break;
    }
  }

  const detectedHeader = headerIdx !== -1;
  const startRow = detectedHeader ? headerIdx + 1 : 0;
  // Headerless fallback order: date, merchant, category, amount, currency
  if (!detectedHeader) {
    const firstCols = parseCsvLine(rawLines[0], delimiter);
    if (firstCols.length >= 4) {
      colMap = { date: 0, merchant: 1, category: 2, amount: 3, currency: 4 };
    } else if (firstCols.length === 3) {
      colMap = { date: 0, merchant: 1, amount: 2 };
    } else if (firstCols.length === 2) {
      colMap = { merchant: 0, amount: 1 };
    } else {
      return { transactions: [], skipped: rawLines.length, detectedHeader: false };
    }
  }

  const transactions = [];
  let skipped = 0;
  for (let i = startRow; i < rawLines.length; i += 1) {
    const cols = parseCsvLine(rawLines[i], delimiter);
    const rawAmount = colMap.amount !== undefined ? cols[colMap.amount] : "";
    let amt = parseAmount(rawAmount);
    if (amt === null || amt === 0) {
      skipped += 1;
      continue;
    }
    const dir = colMap.direction !== undefined ? String(cols[colMap.direction] || "").trim() : "";
    const merchantRaw = colMap.merchant !== undefined ? String(cols[colMap.merchant] || "") : "";
    const categoryRaw = colMap.category !== undefined ? String(cols[colMap.category] || "") : "";
    const isRefundText = /(退款|退货|refund|reversal|chargeback)/i.test(`${merchantRaw} ${categoryRaw} ${dir}`);
    if (/^(refund|退款)$/i.test(dir)) {
      amt = -Math.abs(amt);
    } else if (/^(收入|income|credit|\+)$/i.test(dir)) {
      if (isRefundText) {
        amt = -Math.abs(amt);
      } else {
        // Salary / general income is not negative spending; skip so budgets stay accurate
        skipped += 1;
        continue;
      }
    }
    // Infer currency from raw amount symbol if currency column absent (check multi-char symbols before plain $)
    let rowCurrency = colMap.currency !== undefined ? cols[colMap.currency] : "";
    if (!rowCurrency && typeof rawAmount === "string") {
      if (/HK\$/i.test(rawAmount)) rowCurrency = "HKD";
      else if (/S\$/i.test(rawAmount)) rowCurrency = "SGD";
      else if (/C\$/i.test(rawAmount)) rowCurrency = "CAD";
      else if (/A\$/i.test(rawAmount)) rowCurrency = "AUD";
      else if (/US\$/i.test(rawAmount)) rowCurrency = "USD";
      else if (/[¥￥元]/.test(rawAmount)) rowCurrency = "CNY";
      else if (/€/.test(rawAmount)) rowCurrency = "EUR";
      else if (/£/.test(rawAmount)) rowCurrency = "GBP";
      else if (/\$/.test(rawAmount)) rowCurrency = "USD";
    }
    const txn = normalizeTransaction(
      {
        date: colMap.date !== undefined ? cols[colMap.date] : todayIso(),
        merchant: colMap.merchant !== undefined ? cols[colMap.merchant] : "",
        category: colMap.category !== undefined ? cols[colMap.category] : "Other",
        amount: amt,
        currency: rowCurrency || defaultCurrency,
        note: colMap.note !== undefined ? cols[colMap.note] : "",
        source: "csv",
      },
      i,
      defaultCurrency
    );
    if (txn) transactions.push(txn);
    else skipped += 1;
  }

  return { transactions: ensureUniqueIds(transactions), skipped, detectedHeader };
}

function escapeCsvCell(val, protectFormula = false) {
  let s = String(val ?? "");
  if (protectFormula && /^[=+@\t\r]/.test(s)) {
    s = `'${s}`;
  } else if (protectFormula && s.startsWith("-") && !Number.isFinite(Number(s))) {
    s = `'${s}`;
  }
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function serializeTransactionsToCsv(transactions) {
  const header = ["date", "merchant", "category", "amount", "currency", "note", "source"];
  const lines = [header.join(",")];
  for (const t of transactions) {
    lines.push(
      [
        escapeCsvCell(t.date),
        escapeCsvCell(t.merchant, true),
        escapeCsvCell(t.category, true),
        escapeCsvCell(Number(t.amount || 0).toFixed(2)),
        escapeCsvCell(currencyOf(t)),
        escapeCsvCell(t.note || "", true),
        escapeCsvCell(t.source || "manual"),
      ].join(",")
    );
  }
  return lines.join("\n");
}

// --- Deterministic Financial & Investment Planner (Tier 0 · 0 Energy) -------

const ALLOCATION_PROFILES = {
  conservative: {
    annualReturn: 0.042,
    emergencyMonths: 6,
    splits: [
      { key: "cash", pct: 35 },
      { key: "bonds", pct: 45 },
      { key: "equities", pct: 20 },
    ],
  },
  balanced: {
    annualReturn: 0.068,
    emergencyMonths: 4,
    splits: [
      { key: "cash", pct: 15 },
      { key: "bonds", pct: 30 },
      { key: "equities", pct: 55 },
    ],
  },
  aggressive: {
    annualReturn: 0.088,
    emergencyMonths: 3,
    splits: [
      { key: "cash", pct: 10 },
      { key: "bonds", pct: 15 },
      { key: "equities", pct: 75 },
    ],
  },
};

export function computeDeterministicPlan({
  monthlyIncome = 0,
  monthlySpending = 0,
  currentSavings = 0,
  riskProfile = "balanced",
  horizonYears = 5,
  targetAmount = 0,
  topCategory = null,
  spendingVolatility = 0,
}) {
  const profile = ALLOCATION_PROFILES[riskProfile] || ALLOCATION_PROFILES.balanced;
  const income = Math.max(0, Number(monthlyIncome) || 0);
  const spending = Math.max(0, Number(monthlySpending) || 0);
  const savings = Math.max(0, Number(currentSavings) || 0);
  const years = Math.max(1, Math.min(40, Math.round(Number(horizonYears) || 5)));
  const goal = Math.max(0, Number(targetAmount) || 0);

  const hasIncome = income > 0;
  const monthlySurplus = hasIncome ? Math.max(0, income - spending) : 0;
  const savingsRate = hasIncome ? (income - spending) / income : null;

  // Higher spending volatility adds 1 extra month to emergency cushion target
  const emergencyMonthsTarget =
    profile.emergencyMonths + (spendingVolatility >= 0.25 ? 1 : 0);
  const emergencyTarget = Math.round(spending * emergencyMonthsTarget);
  const emergencyGap = Math.max(0, emergencyTarget - savings);
  const emergencyCoveredMonths = spending > 0 ? Math.round((savings / spending) * 10) / 10 : null;
  const monthsToEmergencyGoal =
    emergencyGap > 0 && monthlySurplus > 0 ? Math.ceil(emergencyGap / monthlySurplus) : 0;

  // Adjust equity weight down for short horizons (< 3 years) to avoid sequence risk
  let effectiveReturn = profile.annualReturn;
  let splits = profile.splits.map((s) => ({ ...s }));
  if (years <= 2) {
    effectiveReturn = 0.038;
    splits = [
      { key: "cash", pct: 60 },
      { key: "bonds", pct: 30 },
      { key: "equities", pct: 10 },
    ];
  }

  // Compound growth projection (monthly compounding).
  // Surplus funds any remaining emergency-cushion gap first — never double-counted.
  const rMonth = effectiveReturn / 12;
  const totalMonths = years * 12;
  const investableStart = Math.max(0, savings - emergencyTarget);
  let remainingGap = emergencyGap;
  const timeline = [];
  let balance = investableStart;
  let contributed = investableStart;
  for (let m = 1; m <= totalMonths; m += 1) {
    let toInvest = monthlySurplus;
    if (remainingGap > 0) {
      const toEmergency = Math.min(remainingGap, toInvest);
      remainingGap -= toEmergency;
      toInvest -= toEmergency;
    }
    balance = balance * (1 + rMonth) + toInvest;
    contributed += toInvest;
    if (m % 12 === 0) {
      timeline.push({
        year: m / 12,
        balance: Math.round(balance),
        contributed: Math.round(contributed),
        growth: Math.round(balance - contributed),
      });
    }
  }
  const projectedFinal = timeline.at(-1)?.balance ?? Math.round(investableStart);
  const projectedContributed = timeline.at(-1)?.contributed ?? Math.round(investableStart);
  const projectedGrowth = Math.max(0, projectedFinal - projectedContributed);

  // Required monthly savings to fill emergency gap AND hit investment goal on time
  let requiredMonthlyForGoal = null;
  let goalOnTrack = null;
  if (goal > 0) {
    goalOnTrack = projectedFinal >= goal;
    const futureExisting = investableStart * (1 + rMonth) ** totalMonths;
    const neededFromContrib = Math.max(0, goal - futureExisting);
    const annuityFactor = rMonth > 0 ? ((1 + rMonth) ** totalMonths - 1) / rMonth : totalMonths;
    const neededMonthlyForInvest = annuityFactor > 0 ? neededFromContrib / annuityFactor : 0;
    const gapMonthly = emergencyGap / totalMonths;
    requiredMonthlyForGoal = Math.ceil(neededMonthlyForInvest + gapMonthly);
  }

  return {
    hasIncome,
    income,
    spending,
    savings,
    riskProfile,
    years,
    goal,
    monthlySurplus: Math.round(monthlySurplus * 100) / 100,
    savingsRate: savingsRate === null ? null : Math.round(savingsRate * 1000) / 10,
    emergencyMonthsTarget,
    emergencyTarget,
    emergencyGap,
    emergencyCoveredMonths,
    monthsToEmergencyGoal,
    effectiveReturnPct: Math.round(effectiveReturn * 1000) / 10,
    splits,
    timeline,
    projectedFinal,
    projectedContributed,
    projectedGrowth,
    goalOnTrack,
    requiredMonthlyForGoal,
    topCategory,
  };
}

// --- Local Instant 0-Energy Advisor & Affordability Check -------------------

export function evaluateAffordability({
  itemPrice,
  budget,
  spentThisMonth,
  monthlyIncome = 0,
  averageMonthlySpending = 0,
}) {
  const price = Number(itemPrice);
  if (!Number.isFinite(price) || price <= 0) return null;
  const remainingBudget = Math.max(0, (Number(budget) || 0) - (Number(spentThisMonth) || 0));
  const afterPurchaseRemaining = (Number(budget) || 0) - (Number(spentThisMonth) || 0) - price;
  const income = Math.max(0, Number(monthlyIncome) || 0);
  const monthlySurplus = income > 0 ? income - (Number(averageMonthlySpending) || 0) : null;
  const monthsOfSurplus =
    monthlySurplus && monthlySurplus > 0 ? Math.round((price / monthlySurplus) * 10) / 10 : null;

  let verdict = "comfortable";
  if (afterPurchaseRemaining < 0) {
    verdict = "over_budget";
  } else if (remainingBudget > 0 && price > remainingBudget * 0.6) {
    verdict = "tight";
  }
  return {
    price,
    remainingBudget: Math.round(remainingBudget * 100) / 100,
    afterPurchaseRemaining: Math.round(afterPurchaseRemaining * 100) / 100,
    monthlySurplus: monthlySurplus === null ? null : Math.round(monthlySurplus * 100) / 100,
    monthsOfSurplus,
    verdict,
  };
}

/**
 * Compact, pruned context summary for AI Advisor / Planner (Tier 1 lean token budget).
 * Caps transaction detail lines so Energy never scales linearly with ledger size.
 */
export function buildPrunedAiContext({
  transactions,
  currency,
  budget,
  monthlyIncome = 0,
  selectedMonth = null,
}) {
  const inCurrency = transactions.filter((t) => currencyOf(t) === currency);
  const latest = selectedMonth || latestMonthOf(inCurrency);
  const monthTxns = latest ? inCurrency.filter((t) => monthKey(t.date) === latest) : inCurrency;
  const spent = monthTxns.reduce((s, t) => s + (Number(t.amount) || 0), 0);
  const monthly = computeMonthlyTotals(inCurrency, currency).slice(-6);
  const categories = computeCategoryBreakdown(monthTxns).slice(0, 6);
  const recurring = detectRecurringCharges(inCurrency, currency).slice(0, 5);
  const topRecent = [...monthTxns]
    .sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount))
    .slice(0, 12);

  const lines = [
    `Currency: ${currency} | Focus month: ${latest || "N/A"} | Total txns in ${currency}: ${inCurrency.length}`,
    `Monthly budget: ${budget} ${currency} | Month spent: ${spent.toFixed(2)} ${currency} | Remaining: ${(budget - spent).toFixed(2)} ${currency}`,
  ];
  if (monthlyIncome > 0) {
    const avg = monthly.length ? monthly.reduce((s, m) => s + m.amount, 0) / monthly.length : spent;
    lines.push(
      `Stated monthly income: ${monthlyIncome} ${currency} | Avg monthly spend: ${avg.toFixed(2)} ${currency} | Est. surplus: ${(monthlyIncome - avg).toFixed(2)} ${currency}`
    );
  }
  if (monthly.length) {
    lines.push(`Monthly history: ${monthly.map((m) => `${m.month}=${m.amount.toFixed(0)}`).join(", ")}`);
  }
  if (categories.length) {
    lines.push(
      `Top categories (${latest || "all"}): ${categories
        .map((c) => `${c.category} ${c.amount.toFixed(0)} (${Math.round(c.share * 100)}%)`)
        .join(", ")}`
    );
  }
  if (recurring.length) {
    lines.push(
      `Recurring bills: ${recurring.map((r) => `${r.merchant} ~${r.typicalAmount}/mo`).join(", ")}`
    );
  }
  if (topRecent.length) {
    lines.push("Largest items in focus month:");
    for (const t of topRecent) {
      lines.push(`- ${t.date} | ${t.merchant} | ${t.category} | ${t.amount} ${currency}`);
    }
  }
  return lines.join("\n");
}

// --- Robust JSON Parser for Vision OCR & AI Recommendations -----------------

export function extractJsonFromModelText(rawText) {
  let text = String(rawText ?? "").trim();
  if (!text) return null;
  text = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
  try {
    return JSON.parse(text);
  } catch {
    // Try extracting the outermost JSON object or array
    const objMatch = text.match(/\{[\s\S]*\}/);
    if (objMatch) {
      try {
        return JSON.parse(objMatch[0]);
      } catch {
        // continue
      }
    }
    const arrMatch = text.match(/\[[\s\S]*\]/);
    if (arrMatch) {
      try {
        return JSON.parse(arrMatch[0]);
      } catch {
        // continue
      }
    }
    return null;
  }
}

export function parseOcrModelReply(rawText, defaultCurrency = "USD") {
  const parsed = extractJsonFromModelText(rawText);
  if (!parsed) {
    throw new Error("Could not parse structured transactions from the model reply.");
  }
  if (parsed.error === "no_image") {
    throw new Error("The vision model could not see the image. Please try a clearer receipt photo.");
  }
  const rows = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed.transactions)
      ? parsed.transactions
      : [parsed];
  const transactions = [];
  rows.forEach((item, idx) => {
    const txn = normalizeTransaction({ ...item, source: "ai_scan" }, idx, defaultCurrency);
    if (txn) transactions.push(txn);
  });
  return ensureUniqueIds(transactions);
}

// --- Realistic Sample Ledger (0 Energy Instant Onboarding) ------------------

export function buildSampleTransactions(referenceDate = new Date()) {
  const mk = (monthsAgo, day) => {
    const d = new Date(referenceDate.getFullYear(), referenceDate.getMonth() - monthsAgo, day);
    return todayIso(d);
  };
  const rows = [
    // Current month (USD)
    { date: mk(0, 1), merchant: "Oakwood Apartments", category: "Housing", amount: 1450.0, currency: "USD", note: "Monthly rent" },
    { date: mk(0, 2), merchant: "Whole Foods Market", category: "Groceries", amount: 86.4, currency: "USD", note: "Weekly groceries" },
    { date: mk(0, 3), merchant: "City Power & Fiber", category: "Utilities", amount: 72.5, currency: "USD", note: "Electric + broadband" },
    { date: mk(0, 4), merchant: "Spotify Premium", category: "Entertainment", amount: 11.99, currency: "USD", note: "Subscription" },
    { date: mk(0, 5), merchant: "Metro Transit Card", category: "Transport", amount: 34.0, currency: "USD", note: "Commute pass" },
    { date: mk(0, 6), merchant: "Blue Bottle Coffee", category: "Dining", amount: 16.5, currency: "USD", note: "Coffee & pastry" },
    { date: mk(0, 8), merchant: "Trader Joe's", category: "Groceries", amount: 64.2, currency: "USD", note: "Pantry restock" },
    { date: mk(0, 10), merchant: "Apple Store", category: "Shopping", amount: 349.0, currency: "USD", note: "Noise-cancelling headphones" },
    // 1 month ago (USD)
    { date: mk(1, 1), merchant: "Oakwood Apartments", category: "Housing", amount: 1450.0, currency: "USD", note: "Monthly rent" },
    { date: mk(1, 3), merchant: "City Power & Fiber", category: "Utilities", amount: 69.8, currency: "USD", note: "Electric + broadband" },
    { date: mk(1, 4), merchant: "Spotify Premium", category: "Entertainment", amount: 11.99, currency: "USD", note: "Subscription" },
    { date: mk(1, 7), merchant: "Whole Foods Market", category: "Groceries", amount: 118.6, currency: "USD", note: "Groceries" },
    { date: mk(1, 12), merchant: "Sweetgreen", category: "Dining", amount: 42.3, currency: "USD", note: "Team lunches" },
    { date: mk(1, 18), merchant: "Metro Transit Card", category: "Transport", amount: 36.0, currency: "USD", note: "Commute pass" },
    { date: mk(1, 22), merchant: "CVS Pharmacy", category: "Healthcare", amount: 28.5, currency: "USD", note: "Supplements" },
    // 2 months ago (USD)
    { date: mk(2, 1), merchant: "Oakwood Apartments", category: "Housing", amount: 1450.0, currency: "USD", note: "Monthly rent" },
    { date: mk(2, 3), merchant: "City Power & Fiber", category: "Utilities", amount: 74.1, currency: "USD", note: "Electric + broadband" },
    { date: mk(2, 4), merchant: "Spotify Premium", category: "Entertainment", amount: 11.99, currency: "USD", note: "Subscription" },
    { date: mk(2, 9), merchant: "Trader Joe's", category: "Groceries", amount: 95.4, currency: "USD", note: "Groceries" },
    { date: mk(2, 15), merchant: "O'Reilly Books", category: "Education", amount: 49.0, currency: "USD", note: "Technical book" },
    // Multi-currency example (CNY)
    { date: mk(0, 3), merchant: "盒马鲜生", category: "Groceries", amount: 168.5, currency: "CNY", note: "日常生鲜" },
    { date: mk(0, 5), merchant: "瑞幸咖啡", category: "Dining", amount: 29.8, currency: "CNY", note: "咖啡两杯" },
    { date: mk(1, 4), merchant: "盒马鲜生", category: "Groceries", amount: 182.0, currency: "CNY", note: "生鲜采购" },
  ];
  return ensureUniqueIds(
    rows.map((r, i) => normalizeTransaction({ ...r, source: "sample" }, i, r.currency)).filter(Boolean)
  );
}
