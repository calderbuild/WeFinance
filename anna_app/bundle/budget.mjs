// Thin compatibility facade over finance-core.js so check_budget.mjs and
// external callers share one single source of truth for budget/overview math.
import {
  DEFAULT_BUDGET,
  budgetFor,
  computeCategoryBreakdown,
  computeMonthlyTotals,
  currencyOf,
  latestMonthOf,
  migrateBudgets,
  monthKey,
  overviewCurrencyOf,
} from "./finance-core.js";

export { DEFAULT_BUDGET, budgetFor, currencyOf, migrateBudgets, overviewCurrencyOf };

export function spendingOverview(transactions, budgets) {
  const latestMonth = latestMonthOf(transactions);
  const currency = overviewCurrencyOf(transactions);
  const inCurrency = transactions.filter((t) => currencyOf(t) === currency);
  const otherCount = transactions.length - inCurrency.length;
  const budget = budgetFor(budgets, currency);
  const thisMonthTxns = inCurrency.filter((t) => monthKey(t.date) === latestMonth);
  const totalSpent = thisMonthTxns.reduce((sum, t) => sum + (Number(t.amount) || 0), 0);
  const remaining = budget - totalSpent;
  const usageRate = budget > 0 ? (totalSpent / budget) * 100 : 0;

  const monthRows = computeMonthlyTotals(inCurrency, currency)
    .slice(-6)
    .map(({ month, amount }) => ({ key: month, amount }));
  const categoryRows = computeCategoryBreakdown(thisMonthTxns).map(({ category, amount }) => ({
    label: category,
    amount,
  }));
  return { currency, otherCount, budget, totalSpent, remaining, usageRate, monthRows, categoryRows };
}
