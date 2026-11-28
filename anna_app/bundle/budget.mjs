export const DEFAULT_BUDGET = 5000;

export function budgetFor(budgets, currency) {
  const value = budgets[currency];
  return typeof value === "number" && value >= 0 ? value : DEFAULT_BUDGET;
}

// Older versions stored one number under "budget". It belongs to whatever
// currency the overview was showing, which is the currency it opens in now.
export function migrateBudgets(storedBudgets, legacyBudget, currency) {
  if (storedBudgets && typeof storedBudgets === "object" && !Array.isArray(storedBudgets)) {
    return storedBudgets;
  }
  if (typeof legacyBudget === "number" && legacyBudget >= 0) {
    return { [currency]: legacyBudget };
  }
  return {};
}

function monthKey(dateStr) {
  return typeof dateStr === "string" ? dateStr.slice(0, 7) : "";
}

function mostCommon(values) {
  const counts = new Map();
  for (const v of values) counts.set(v, (counts.get(v) || 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
}

export const currencyOf = (t) => t.currency || "USD";

function latestMonthOf(transactions) {
  return transactions
    .map((t) => monthKey(t.date))
    .filter(Boolean)
    .sort()
    .at(-1);
}

// The currency most of the latest month's rows are in (USD when there are none).
export function overviewCurrencyOf(transactions) {
  const latestMonth = latestMonthOf(transactions);
  const latestMonthTxns = transactions.filter((t) => monthKey(t.date) === latestMonth);
  return (
    mostCommon((latestMonthTxns.length ? latestMonthTxns : transactions).map(currencyOf)) || "USD"
  );
}

export function spendingOverview(transactions, budgets) {
  // "This month" tracks the app's own data (latest scanned transaction),
  // not the device clock -- a personal ledger's current period is defined
  // by what's actually been scanned, not by wall-clock date.
  const latestMonth = latestMonthOf(transactions);

  // Amounts only add up within one currency. The overview follows the
  // currency most of this month's rows are in and says how many rows it left
  // out, rather than summing yuan into dollars under a "$".
  const currency = overviewCurrencyOf(transactions);
  const inCurrency = transactions.filter((t) => currencyOf(t) === currency);
  const otherCount = transactions.length - inCurrency.length;
  const budget = budgetFor(budgets, currency);
  const thisMonthTxns = inCurrency.filter((t) => monthKey(t.date) === latestMonth);
  const totalSpent = thisMonthTxns.reduce((sum, t) => sum + (Number(t.amount) || 0), 0);
  const remaining = budget - totalSpent;
  const usageRate = budget > 0 ? (totalSpent / budget) * 100 : 0;

  const monthTotals = new Map();
  for (const t of inCurrency) {
    const key = monthKey(t.date);
    if (!key) continue;
    monthTotals.set(key, (monthTotals.get(key) || 0) + (Number(t.amount) || 0));
  }
  const monthRows = [...monthTotals.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .slice(-6)
    .map(([key, amount]) => ({ key, amount }));
  const categoryTotals = new Map();
  for (const t of thisMonthTxns) {
    const key = t.category || "Other";
    categoryTotals.set(key, (categoryTotals.get(key) || 0) + (Number(t.amount) || 0));
  }
  const categoryRows = [...categoryTotals.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([label, amount]) => ({ label, amount }));
  return { currency, otherCount, budget, totalSpent, remaining, usageRate, monthRows, categoryRows };
}
