import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  availableCurrencies,
  availableMonths,
  budgetFor,
  buildPrunedAiContext,
  buildSampleTransactions,
  computeCategoryBreakdown,
  computeDeterministicPlan,
  computeMonthlyTotals,
  computeSpendingForecast,
  detectAnomalies,
  detectRecurringCharges,
  evaluateAffordability,
  migrateBudgets,
  normalizeCategory,
  normalizeDate,
  normalizeTransaction,
  overviewCurrencyOf,
  parseAmount,
  parseOcrModelReply,
  parseStatementCsv,
  serializeTransactionsToCsv,
} from "../bundle/finance-core.js";
import { createTranslator, resolveLang } from "../bundle/i18n.js";

describe("normalization & parsing", () => {
  it("normalizes English and Chinese categories", () => {
    assert.equal(normalizeCategory("coffee"), "Dining");
    assert.equal(normalizeCategory("生鲜"), "Groceries");
    assert.equal(normalizeCategory("交通出行"), "Transport");
    assert.equal(normalizeCategory("unknown-xyz"), "Other");
  });

  it("parses formatted amounts, symbols, and accounting negatives", () => {
    assert.equal(parseAmount("$1,234.50"), 1234.5);
    assert.equal(parseAmount("¥88.20"), 88.2);
    assert.equal(parseAmount("($42.50)"), -42.5);
    assert.equal(parseAmount("not-a-number"), null);
  });

  it("normalizes dates across formats", () => {
    assert.equal(normalizeDate("2026/12/5 14:30:00"), "2026-12-05");
    assert.equal(normalizeDate("12/09/2026"), "2026-12-09");
    assert.equal(normalizeDate("2026-08-01"), "2026-08-01");
  });

  it("fixes LLM field typos during normalization", () => {
    const tx = normalizeTransaction(
      { date: "2026-11-01", marchant: "Blue Bottle", catagory: "Dining", amout: 14.5, currency: "$" },
      0
    );
    assert.equal(tx.merchant, "Blue Bottle");
    assert.equal(tx.category, "Dining");
    assert.equal(tx.amount, 14.5);
    assert.equal(tx.currency, "USD");
  });
});

describe("CSV import & export (0 Energy)", () => {
  it("parses English bank CSV with quoted commas and round-trips export", () => {
    const csv = [
      "Date,Description,Category,Amount,Currency",
      '2026-11-01,"Whole Foods, Inc.",Groceries,$84.25,USD',
      "2026-11-02,Metro Transit,Transport,12.00,USD",
      "2026-11-03,Bad Row,Other,NaN,USD",
    ].join("\n");
    const res = parseStatementCsv(csv, "USD");
    assert.equal(res.detectedHeader, true);
    assert.equal(res.transactions.length, 2);
    assert.equal(res.skipped, 1);
    assert.equal(res.transactions[0].merchant, "Whole Foods, Inc.");
    assert.equal(res.transactions[0].amount, 84.25);

    const exported = serializeTransactionsToCsv(res.transactions);
    assert.match(exported, /"Whole Foods, Inc\."/);
    const reparsed = parseStatementCsv(exported, "USD");
    assert.equal(reparsed.transactions.length, 2);
    assert.equal(reparsed.transactions[0].merchant, "Whole Foods, Inc.");
  });

  it("parses Chinese WeChat/Alipay-style statement, skips salary income, keeps refunds, and separates HK$/S$", () => {
    const csv = [
      "微信支付账单明细",
      "导出时间：2026-12-01",
      "交易时间,交易类型,交易对方,收/支,金额(元)",
      "2026-11-20 12:15:00,餐饮美食,瑞幸咖啡,支出,¥29.80",
      "2026-11-21 09:00:00,购物消费,淘宝退款,收入,¥50.00",
      "2026-11-22 10:00:00,其他,某公司工资,收入,¥3000.00",
    ].join("\n");
    const res = parseStatementCsv(csv, "CNY");
    assert.equal(res.detectedHeader, true);
    assert.equal(res.transactions.length, 2);
    assert.equal(res.skipped, 1);
    assert.equal(res.transactions[0].merchant, "瑞幸咖啡");
    assert.equal(res.transactions[0].category, "Dining");
    assert.equal(res.transactions[0].amount, 29.8);
    assert.equal(res.transactions[0].currency, "CNY");
    assert.equal(res.transactions[1].amount, -50);

    const multiCurr = parseStatementCsv(
      "Date,Merchant,Amount\n2026-12-01,MTR,HK$45.00\n2026-12-02,Hawker,S$12.00",
      "USD"
    );
    assert.equal(multiCurr.transactions[0].currency, "HKD");
    assert.equal(multiCurr.transactions[1].currency, "SGD");

    // Formula neutralization on CSV export
    const exported = serializeTransactionsToCsv([
      { date: "2026-12-01", merchant: "=1+2", category: "Other", amount: 5, currency: "CNY", note: "=3+4", source: "manual" },
    ]);
    assert.match(exported, /'=1\+2/);
    assert.match(exported, /'=3\+4/);
  });
});

describe("analytics: forecast, recurring, anomalies", () => {
  it("computes linear trend forecast over >= 3 months", () => {
    const monthly = [
      { month: "2026-09", amount: 1000 },
      { month: "2026-10", amount: 1200 },
      { month: "2026-11", amount: 1400 },
    ];
    const fc = computeSpendingForecast(monthly, 2);
    assert.equal(fc.insufficient, false);
    assert.equal(fc.riskFlag, "up");
    assert.equal(fc.rSquared, 1);
    assert.equal(fc.forecast[0].month, "2026-12");
    assert.equal(fc.forecast[0].amount, 1600);
    assert.equal(fc.forecast[1].month, "2027-01");
    assert.equal(fc.forecast[1].amount, 1800);
  });

  it("detects recurring bills and statistical anomalies on sample ledger", () => {
    const sample = buildSampleTransactions(new Date(2026, 11, 14));
    assert.ok(availableCurrencies(sample).includes("USD"));
    assert.ok(availableCurrencies(sample).includes("CNY"));
    assert.equal(availableMonths(sample, "USD").length, 3);

    const recurring = detectRecurringCharges(sample, "USD");
    const names = recurring.map((r) => r.merchant);
    assert.ok(names.includes("Oakwood Apartments"));
    assert.ok(names.includes("Spotify Premium"));

    const anomalies = detectAnomalies(sample, "USD", []);
    assert.ok(anomalies.length >= 1);
    assert.ok(!anomalies.some((a) => a.merchant === "Oakwood Apartments"), "recurring rent must not be flagged as anomaly");
    assert.ok(anomalies.some((a) => a.merchant === "Apple Store"), "one-off large purchase should be flagged");
    const filtered = detectAnomalies(sample, "USD", anomalies.map((a) => a.merchant));
    assert.equal(filtered.length, 0);
  });

  it("preserves per-currency budgets and legacy migration", () => {
    assert.equal(budgetFor({ USD: 2500 }, "USD"), 2500);
    assert.equal(budgetFor({ USD: 2500 }, "CNY"), 5000);
    assert.deepEqual(migrateBudgets(null, 3000, "CNY"), { CNY: 3000 });
    assert.equal(
      overviewCurrencyOf([
        { date: "2026-10-01", amount: 10, currency: "USD" },
        { date: "2026-11-01", amount: 50, currency: "CNY" },
      ]),
      "CNY"
    );
  });
});

describe("deterministic planner & affordability (0 Energy)", () => {
  it("computes surplus, emergency gap, compound growth, and goal status", () => {
    const plan = computeDeterministicPlan({
      monthlyIncome: 7000,
      monthlySpending: 3000,
      currentSavings: 6000,
      riskProfile: "balanced",
      horizonYears: 5,
      targetAmount: 100000,
    });
    assert.equal(plan.monthlySurplus, 4000);
    assert.equal(plan.emergencyTarget, 12000);
    assert.equal(plan.emergencyGap, 6000);
    assert.equal(plan.monthsToEmergencyGoal, 2);
    assert.ok(plan.projectedFinal > 240000);
    assert.equal(plan.goalOnTrack, true);
  });

  it("does not double-count surplus needed for emergency fund gap in investment projection", () => {
    const plan = computeDeterministicPlan({
      monthlyIncome: 3000,
      monthlySpending: 2500,
      currentSavings: 0,
      riskProfile: "balanced",
      horizonYears: 1,
      targetAmount: 6000,
    });
    assert.equal(plan.emergencyTarget, 10000);
    assert.equal(plan.emergencyGap, 10000);
    assert.equal(plan.monthsToEmergencyGoal, 20);
    assert.equal(plan.projectedFinal, 0);
    assert.equal(plan.goalOnTrack, false);
  });

  it("caps equity weight for short <= 2 yr horizons", () => {
    const shortPlan = computeDeterministicPlan({
      monthlyIncome: 5000,
      monthlySpending: 3000,
      riskProfile: "aggressive",
      horizonYears: 2,
    });
    const eq = shortPlan.splits.find((s) => s.key === "equities");
    assert.equal(eq.pct, 10);
  });

  it("evaluates purchase affordability accurately", () => {
    const ok = evaluateAffordability({
      itemPrice: 200,
      budget: 2000,
      spentThisMonth: 800,
      monthlyIncome: 5000,
      averageMonthlySpending: 3000,
    });
    assert.equal(ok.verdict, "comfortable");
    assert.equal(ok.afterPurchaseRemaining, 1000);
    assert.equal(ok.monthsOfSurplus, 0.1);

    const over = evaluateAffordability({
      itemPrice: 1500,
      budget: 2000,
      spentThisMonth: 800,
    });
    assert.equal(over.verdict, "over_budget");
    assert.equal(over.afterPurchaseRemaining, -300);
  });
});

describe("AI context pruning, OCR parser & i18n", () => {
  it("prunes large transaction lists to a bounded context summary", () => {
    const many = Array.from({ length: 120 }, (_, i) =>
      normalizeTransaction(
        { date: "2026-12-01", merchant: `Shop ${i}`, category: "Shopping", amount: i + 1, currency: "USD" },
        i
      )
    );
    const summary = buildPrunedAiContext({
      transactions: many,
      currency: "USD",
      budget: 5000,
      monthlyIncome: 8000,
    });
    assert.ok(summary.length < 2200, `Expected compact context, got ${summary.length} chars`);
    assert.match(summary, /Total txns in USD: 120/);
  });

  it("parses fenced JSON OCR output cleanly", () => {
    const reply = '```json\n{"transaction_count":1,"transactions":[{"date":"2026-12-10","merchant":"Cafe","category":"Dining","amount":9.5,"currency":"USD"}]}\n```';
    const txns = parseOcrModelReply(reply, "USD");
    assert.equal(txns.length, 1);
    assert.equal(txns[0].merchant, "Cafe");
    assert.equal(txns[0].source, "ai_scan");
  });

  it("supports EN and ZH translation and locale resolution", () => {
    assert.equal(resolveLang("zh-CN"), "zh");
    assert.equal(resolveLang("en-US"), "en");
    const tZh = createTranslator("zh");
    assert.equal(tZh("tab.overview"), "总览");
    const tEn = createTranslator("en");
    assert.equal(tEn("tab.overview"), "Overview");
  });
});
