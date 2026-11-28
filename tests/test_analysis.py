"""Tests for modules/analysis.py -- category/trend calculations, anomaly
detection, and the Phase-3 en_US-locale leak regression."""

from __future__ import annotations

import re
from datetime import date, timedelta

import pytest

from models.entities import Transaction
from modules.analysis import (
    calculate_category_totals,
    calculate_merchant_totals,
    calculate_spending_trend,
    compute_anomaly_report,
    detect_anomalies,
    forecast_spending_trend,
    generate_insights,
)

CJK_PATTERN = re.compile(r"[一-鿿]")


def _txn(id_, days_ago, merchant, category, amount, base=None):
    base = base or date.today()
    return Transaction(
        id=id_,
        date=base - timedelta(days=days_ago),
        merchant=merchant,
        category=category,
        amount=amount,
    )


def test_calculate_category_totals(sample_transactions):
    totals = calculate_category_totals(sample_transactions)
    assert totals["餐饮"] == pytest.approx(78.5)
    assert totals["交通"] == pytest.approx(12.0)


def test_calculate_merchant_totals(sample_transactions):
    totals = calculate_merchant_totals(sample_transactions)
    assert totals["Starbucks"] == pytest.approx(78.5)
    assert totals["Metro"] == pytest.approx(12.0)


def test_calculate_spending_trend_monthly_has_period_and_amount_columns(
    sample_transactions,
):
    trend = calculate_spending_trend(sample_transactions, frequency="M")
    assert list(trend.columns) == ["period", "amount"]
    assert trend["amount"].sum() == pytest.approx(90.5)


def test_calculate_spending_trend_empty_input_returns_empty_frame():
    trend = calculate_spending_trend([], frequency="D")
    assert trend.empty


def test_compute_anomaly_report_insufficient_data_returns_message_key():
    report = compute_anomaly_report([_txn("t1", 0, "A", "餐饮", 50.0)])
    assert report["sample_size"] == 1
    assert report["message"] == "spending.message_insufficient_data"
    assert report["items"] == []


def test_compute_anomaly_report_detects_outlier():
    base_txns = [_txn(f"t{i}", i, "A", "餐饮", 50.0 + i) for i in range(12)]
    outlier = _txn("outlier", 0, "B", "购物", 5000.0)
    report = compute_anomaly_report(base_txns + [outlier])
    ids = {item["transaction_id"] for item in report["items"]}
    assert "outlier" in ids


def test_compute_anomaly_report_respects_merchant_whitelist():
    base_txns = [_txn(f"t{i}", i, "A", "餐饮", 50.0 + i) for i in range(12)]
    outlier = _txn("outlier", 0, "TrustedShop", "购物", 5000.0)
    report = compute_anomaly_report(
        base_txns + [outlier], whitelist_merchants=["TrustedShop"]
    )
    ids = {item["transaction_id"] for item in report["items"]}
    assert "outlier" not in ids


def test_anomaly_reason_localized_by_locale():
    base_txns = [_txn(f"t{i}", i, "A", "餐饮", 50.0 + i) for i in range(12)]
    outlier = _txn("outlier", 0, "B", "购物", 5000.0)
    txns = base_txns + [outlier]

    report_zh = compute_anomaly_report(txns, locale="zh_CN")
    report_en = compute_anomaly_report(txns, locale="en_US")

    reason_zh = next(
        i["reason"] for i in report_zh["items"] if i["transaction_id"] == "outlier"
    )
    reason_en = next(
        i["reason"] for i in report_en["items"] if i["transaction_id"] == "outlier"
    )

    assert CJK_PATTERN.search(reason_zh)
    assert not CJK_PATTERN.search(reason_en)
    assert "σ" in reason_en


def test_detect_anomalies_backward_compatible_wrapper():
    base_txns = [_txn(f"t{i}", i, "A", "餐饮", 50.0 + i) for i in range(12)]
    outlier = _txn("outlier", 0, "B", "购物", 5000.0)
    items = detect_anomalies(base_txns + [outlier])
    assert isinstance(items, list)
    assert any(item["transaction_id"] == "outlier" for item in items)


def test_generate_insights_empty_transactions_returns_empty_list():
    assert generate_insights([]) == []


def test_generate_insights_en_us_has_no_hardcoded_chinese_or_yuan_symbol():
    """Regression guard for the Phase-3 fix: the LLM-failure fallback path
    must not leak Chinese text or a bare ¥ symbol when locale=en_US."""
    txns = []
    today = date.today()
    for i in range(20):
        txns.append(
            _txn(
                f"t{i}",
                i,
                f"Merchant{i % 3}",
                "餐饮" if i % 2 == 0 else "交通",
                50.0 + i,
                base=today,
            )
        )

    insights = generate_insights(txns, locale="en_US")
    assert insights, "expected at least one insight for 20 transactions"
    for insight in insights:
        assert not CJK_PATTERN.search(insight.title), insight.title
        assert not CJK_PATTERN.search(insight.detail), insight.detail
        assert "¥" not in insight.detail
        for action in insight.actions:
            assert not CJK_PATTERN.search(action), action
            assert "¥" not in action


def test_generate_insights_zh_cn_still_uses_yuan_symbol():
    txns = []
    today = date.today()
    for i in range(20):
        txns.append(
            _txn(
                f"t{i}",
                i,
                f"Merchant{i % 3}",
                "餐饮" if i % 2 == 0 else "交通",
                50.0 + i,
                base=today,
            )
        )

    insights = generate_insights(txns, locale="zh_CN")
    assert insights
    joined = " ".join(ins.detail for ins in insights)
    assert "¥" in joined


def test_generate_insights_translates_category_name_for_display():
    """A concentrated category ("购物") should render as "Shopping" in the
    en_US concentration insight, not leak the raw Chinese category label."""
    txns = [_txn(f"t{i}", i, "BigShop", "购物", 100.0) for i in range(5)]
    insights = generate_insights(txns, locale="en_US")
    concentration = next(i for i in insights if "spending category" in i.detail.lower())
    assert "Shopping" in concentration.detail
    assert "购物" not in concentration.detail


def test_monthly_category_change_compares_distinct_months(monkeypatch):
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    transactions = [
        _txn(f"{month}{category}", 0, "Shop", category, amount, base=date(2025, month, 1))
        for month, category, amount in [(1, "Food", 20), (1, "Travel", 10), (2, "Food", 30), (2, "Travel", 10)]
    ]
    from unittest.mock import patch

    with patch("modules.analysis.generate_saving_actions", return_value=None) as actions:
        change = next(i for i in generate_insights(transactions, "en_US") if i.delta is not None)
    assert actions.call_args.kwargs["context"] == {"monthly_total": 40, "category_ratio": 75}
    assert change.delta == pytest.approx(50)


@pytest.mark.parametrize("locale,saving", [("en_US", "$12/month"), ("zh_CN", "¥12")])
def test_same_dining_savings_rule_in_both_languages(monkeypatch, locale, saving):
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    txns = [
        _txn(str(month), 0, "Shop", "餐饮", amount, base=date(2025, month, 1))
        for month, amount in [(1, 100), (2, 120)]
    ]
    change = next(i for i in generate_insights(txns, locale) if i.delta is not None)
    assert saving in change.actions[0]
    assert change.delta == 20


def test_forecast_and_actions_take_numbers_from_ledger(monkeypatch, dummy_env_api_key):
    from unittest.mock import MagicMock

    client = MagicMock()
    monkeypatch.setattr("services.insight_narratives.OpenAI", lambda **kwargs: client)
    create = client.chat.completions.create
    result = MagicMock()
    result.choices[0].message.content = "  Spending rises.  "
    create.return_value = result
    txns = [
        _txn(str(month), 0, "Shop", "Food", month * 10, base=date(2025, month, 1))
        for month in (1, 2, 3)
    ]
    forecast = forecast_spending_trend(txns, periods_ahead=2, locale="en_US")
    assert forecast["forecast"]["amount"].tolist() == pytest.approx([40, 50])
    assert forecast["decision_log"]["risk_flag"] == "up"
    assert forecast["narrative"] == "Spending rises."
    assert not forecast_spending_trend(txns[:1])["forecast"]["amount"].size
    assert create.call_count == 1
    result.choices[0].message.content = '```json\n[{"action": "Pack lunch", "potential_save": 5}]\n```'
    change = next(i for i in generate_insights(txns, "en_US") if i.delta is not None)
    assert change.actions == ["Pack lunch, potential save $5/month"]


@pytest.mark.parametrize("reply", ["invalid JSON", "{}", "[]", None])
def test_invalid_model_narrative_keeps_computed_insights(monkeypatch, dummy_env_api_key, reply):
    from unittest.mock import MagicMock

    client = MagicMock()
    monkeypatch.setattr("services.insight_narratives.OpenAI", lambda **kwargs: client)
    create = client.chat.completions.create
    create.return_value.choices[0].message.content = reply
    txns = [_txn(str(m), 0, "Shop", "餐饮", 100 * m, base=date(2025, m, 1)) for m in (1, 2)]
    change = next(i for i in generate_insights(txns, "zh_CN") if i.delta is not None)
    assert change.delta == 100
    assert change.actions
    assert create.call_args.kwargs["timeout"] == 30
