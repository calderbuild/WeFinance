import assert from "node:assert/strict";
import { budgetFor, migrateBudgets, overviewCurrencyOf, spendingOverview } from "./bundle/budget.mjs";

// A USD budget must not be reused as a CNY budget.
assert.equal(budgetFor({ USD: 1000 }, "USD"), 1000);
assert.equal(budgetFor({ USD: 1000 }, "CNY"), 5000);

// The old single number moves to the currency the overview opens in.
assert.deepEqual(migrateBudgets(null, 1000, "USD"), { USD: 1000 });
assert.deepEqual(migrateBudgets({ CNY: 3000 }, 1000, "USD"), { CNY: 3000 });
assert.deepEqual(migrateBudgets(null, null, "USD"), {});

const txns = [
  { date: "2026-08-03", amount: 10, currency: "USD" },
  { date: "2026-08-04", amount: 10, currency: "USD" },
  { date: "2026-09-01", amount: 45, currency: "CNY" },
];
assert.equal(overviewCurrencyOf(txns), "CNY");
assert.equal(overviewCurrencyOf([]), "USD");

const overview = spendingOverview(txns, { CNY: 40 });
assert.deepEqual(overview.monthRows, [{ key: "2026-09", amount: 45 }]);
assert.deepEqual(overview.categoryRows, [{ label: "Other", amount: 45 }]);
assert.equal(overview.otherCount, 2);
assert.equal(overview.totalSpent, 45);
assert.equal(overview.remaining, -5);
assert.equal(spendingOverview(txns, { CNY: 0 }).usageRate, 0);
console.log("budget checks passed");
