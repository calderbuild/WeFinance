"""Financial analysis helpers turning transactions into insights."""

from __future__ import annotations

from typing import Dict, Iterable, List, Sequence, Set

import numpy as np
import pandas as pd

from models.entities import SpendingInsight, Transaction
from modules.ledger import (
    calculate_category_totals as calculate_category_totals,
)
from modules.ledger import (
    calculate_merchant_totals as calculate_merchant_totals,
)
from modules.ledger import (
    transaction_frame,
)
from services.insight_narratives import explain_forecast, generate_saving_actions
from utils.i18n import I18n


def calculate_spending_trend(
    transactions: Iterable[Transaction],
    frequency: str = "M",
) -> pd.DataFrame:
    """
    Calculate spending trend at a given frequency (D=日, W=周, M=月).

    Returns a DataFrame with columns ['period', 'amount'].
    """
    transactions = list(transactions)
    df = transaction_frame(transactions)
    if df.empty:
        return pd.DataFrame(columns=["period", "amount"])

    df.set_index("date", inplace=True)
    resampled = df["amount"].resample(frequency).sum().reset_index()
    resampled.rename(columns={"date": "period", "amount": "amount"}, inplace=True)
    return resampled


def forecast_spending_trend(
    transactions: Iterable[Transaction],
    frequency: str = "M",
    periods_ahead: int = 3,
    locale: str = "zh_CN",
) -> Dict[str, object]:
    """
    Forecast future spending by linearly extrapolating the same aggregated
    trend used by calculate_spending_trend.

    WeFinance currently only ingests outflow transactions (bills/receipts),
    with no income data source, so this is a spending forecast rather than a
    full income-minus-expense cash-flow forecast -- callers/UI copy should
    say "支出预测/spending forecast", not claim net cash flow.

    Returns a dict with:
    - history: DataFrame ['period', 'amount'] actual aggregated spending
    - forecast: DataFrame ['period', 'amount'] projected future spending
    - decision_log: dict of the rule engine's reasoning (auditable, no LLM
      involved in computing these numbers)
    - narrative: Optional[str] LLM explanation of decision_log, or None if
      unavailable (caller should render a decision_log-based fallback line)
    - insufficient_data: bool
    """
    history = calculate_spending_trend(transactions, frequency=frequency)
    min_points = 3
    if len(history) < min_points:
        return {
            "history": history,
            "forecast": pd.DataFrame(columns=["period", "amount"]),
            "decision_log": {
                "insufficient_data": True,
                "history_points": len(history),
                "min_points_required": min_points,
            },
            "narrative": None,
            "insufficient_data": True,
        }

    x = np.arange(len(history))
    y = history["amount"].to_numpy(dtype=float)
    slope, intercept = np.polyfit(x, y, 1)
    predicted_hist = slope * x + intercept
    residuals = y - predicted_hist
    volatility = float(np.std(residuals, ddof=0))
    y_mean = float(np.mean(y))
    ss_tot = float(np.sum((y - y_mean) ** 2))
    ss_res = float(np.sum(residuals**2))
    r_squared = float(1 - ss_res / ss_tot) if ss_tot > 0 else 0.0

    future_x = np.arange(len(history), len(history) + periods_ahead)
    future_y = np.clip(slope * future_x + intercept, a_min=0.0, a_max=None)
    future_periods = pd.date_range(
        start=history["period"].iloc[-1], periods=periods_ahead + 1, freq=frequency
    )[1:]
    forecast_df = pd.DataFrame({"period": future_periods, "amount": future_y})

    slope_ratio = float(slope / y_mean) if y_mean else 0.0
    if slope_ratio > 0.05:
        risk_flag = "up"
    elif slope_ratio < -0.05:
        risk_flag = "down"
    else:
        risk_flag = "flat"

    decision_log: Dict[str, object] = {
        "insufficient_data": False,
        "method": "linear_trend_extrapolation",
        "history_points": len(history),
        "periods_ahead": periods_ahead,
        "slope_per_period": float(slope),
        "slope_ratio": slope_ratio,
        "r_squared": r_squared,
        "volatility": volatility,
        "risk_flag": risk_flag,
        "last_actual": float(y[-1]),
        "first_forecast": float(future_y[0]) if len(future_y) else 0.0,
    }

    narrative = explain_forecast(decision_log, locale=locale)

    return {
        "history": history,
        "forecast": forecast_df,
        "decision_log": decision_log,
        "narrative": narrative,
        "insufficient_data": False,
    }


def _compute_zscore_anomalies(
    transactions: Sequence[Transaction],
    threshold: float,
    locale: str = "zh_CN",
) -> List[dict]:
    """Internal helper computing z-score anomalies for a given threshold."""
    df = transaction_frame(transactions)
    if df.empty:
        return []

    amounts = df["amount"]
    mean = amounts.mean()
    std = amounts.std(ddof=0)
    if std == 0:
        return []

    df["z_score"] = (amounts - mean) / std
    anomalies = df[np.abs(df["z_score"]) >= threshold]
    reason_template = (
        "{sigma:.1f}σ above average" if locale == "en_US" else "高于平均值 {sigma:.1f}σ"
    )
    results: List[dict] = []
    for _, row in anomalies.iterrows():
        z_val = float(row["z_score"])
        results.append(
            {
                "transaction_id": row["id"],
                "date": row["date"].date(),
                "category": row["category"],
                "merchant": row["merchant"],
                "amount": float(row["amount"]),
                "z_score": z_val,
                "reason": reason_template.format(sigma=abs(z_val)),
                "status": "new",
            }
        )
    return results


def compute_anomaly_report(
    transactions: Iterable[Transaction],
    *,
    base_threshold: float = 2.5,
    whitelist_merchants: Iterable[str] | None = None,
    locale: str = "zh_CN",
) -> Dict[str, object]:
    """
    Generate anomaly detection results along with contextual metadata.

    Returns a dictionary containing:
    - items: List[dict] 异常记录
    - threshold_used: float 实际使用的阈值
    - adaptive: bool 是否动态调整过阈值
    - sample_size: int 用于检测的交易数
    - sensitivity: str 检测灵敏度（normal / reduced）
    - message: Optional[str] 提示文案
    """
    transactions = list(transactions)
    merchant_whitelist: Set[str] = {
        m.strip() for m in whitelist_merchants or [] if m.strip()
    }
    filtered = [txn for txn in transactions if txn.merchant not in merchant_whitelist]
    sample_size = len(filtered)

    report: Dict[str, object] = {
        "items": [],
        "threshold_used": base_threshold,
        "adaptive": False,
        "sample_size": sample_size,
        "sensitivity": "normal",
    }

    if sample_size < 3:
        report["message"] = "spending.message_insufficient_data"
        return report

    applied_threshold = base_threshold
    if sample_size < 10:
        applied_threshold = max(base_threshold, 3.0)
        report["sensitivity"] = "reduced"
        report["message"] = "spending.message_reduced_sensitivity"

    anomalies = _compute_zscore_anomalies(filtered, applied_threshold, locale=locale)

    if not anomalies and sample_size >= 10:
        for candidate in (2.0, 1.5):
            if candidate >= applied_threshold:
                continue
            candidate_anomalies = _compute_zscore_anomalies(
                filtered, candidate, locale=locale
            )
            if candidate_anomalies:
                anomalies = candidate_anomalies
                applied_threshold = candidate
                report["adaptive"] = True
                break

    if anomalies:
        for item in anomalies:
            item["threshold_used"] = applied_threshold
        report["items"] = anomalies
        report["threshold_used"] = applied_threshold
    else:
        report.setdefault("message", "spending.anomaly_no_detect")

    return report


def detect_anomalies(
    transactions: Iterable[Transaction],
    *,
    threshold: float = 2.5,
    whitelist_merchants: Iterable[str] | None = None,
    locale: str = "zh_CN",
) -> List[dict]:
    """Backward compatible wrapper returning仅异常列表."""
    report = compute_anomaly_report(
        transactions,
        base_threshold=threshold,
        whitelist_merchants=whitelist_merchants,
        locale=locale,
    )
    return list(report["items"])


# 账单分类是原始领域值，翻译只发生在展示阶段。
CATEGORY_SAVINGS = {
    "餐饮": ("dining", 0.60),
    "交通": ("transit", 0.40),
    "购物": ("shopping", 0.50),
    "娱乐": ("entertainment", 0.45),
}


def _insight_actions(i18n: I18n, key: str, **values: float) -> list[str]:
    return [i18n.t(f"{key}.{field}", **values) for field in ("action", "follow_up")]


def _month_over_month_insight(
    df: pd.DataFrame, i18n: I18n
) -> SpendingInsight | None:
    """Compose insight comparing latest month to previous."""
    if df.empty:
        return None

    monthly = df.copy()
    monthly["year_month"] = monthly["date"].dt.to_period("M")
    month_totals = (
        monthly.groupby(["year_month", "category"])["amount"].sum().reset_index()
    )
    periods = month_totals["year_month"].drop_duplicates().sort_values()
    if len(periods) < 2:
        return None

    previous_period, latest_period = periods.iloc[-2:]

    latest = month_totals[month_totals["year_month"] == latest_period]
    prev = month_totals[month_totals["year_month"] == previous_period]

    merged = latest.merge(
        prev,
        on="category",
        how="left",
        suffixes=("_latest", "_prev"),
    )
    merged.fillna(0, inplace=True)
    if merged.empty:
        return None

    merged["delta_pct"] = np.where(
        merged["amount_prev"] == 0,
        np.inf,
        (merged["amount_latest"] - merged["amount_prev"]) / merged["amount_prev"] * 100,
    )
    top = merged.loc[merged["delta_pct"].idxmax()]
    if not np.isfinite(top["delta_pct"]):
        return None

    category = top["category"]
    delta_pct = top["delta_pct"]
    delta_amount = top["amount_latest"] - top["amount_prev"]

    # 计算月总支出和类别占比（用于LLM上下文）
    monthly_total = latest["amount"].sum()
    category_ratio = (
        (top["amount_latest"] / monthly_total * 100) if monthly_total > 0 else 0
    )

    # 尝试使用LLM生成个性化建议
    llm_context = {
        "monthly_total": monthly_total,
        "category_ratio": category_ratio,
    }
    actions = generate_saving_actions(
        category=category,
        delta_amount=delta_amount,
        delta_pct=delta_pct,
        context=llm_context,
        locale=i18n.locale,
    )

    if not actions:
        group, rate = CATEGORY_SAVINGS.get(category, ("general", 0))
        actions = _insight_actions(
            i18n, f"insights.change.{group}",
            monthly_save=delta_amount * rate, delivery_save=delta_amount * 0.30,
        )
    return SpendingInsight(
        title=i18n.t("insights.change.title"),
        detail=i18n.t(
            "insights.change.detail", display_category=i18n.translate_category(category),
            currency_symbol=i18n.currency_symbol, delta_amount=delta_amount, delta_pct=delta_pct,
        ),
        actions=actions,
        delta=delta_pct,
    )


def _recent_average_insight(
    df: pd.DataFrame, i18n: I18n, days: int = 3
) -> SpendingInsight | None:
    """Generate insight on recent rolling average spending."""
    if df.empty:
        return None

    latest_date = df["date"].max()
    window_start = latest_date - pd.Timedelta(days=days - 1)

    recent = df[df["date"] >= window_start]
    if recent.empty:
        return None

    avg = recent["amount"].mean()
    if avg > 200:
        group = "high"
    elif avg > 100:
        group = "moderate"
    else:
        group = "low"
    return SpendingInsight(
        title=i18n.t("insights.recent.title"),
        detail=i18n.t(
            "insights.recent.detail", days=days, avg=avg, currency_symbol=i18n.currency_symbol,
            monthly_projected=avg * 30,
        ),
        actions=_insight_actions(
            i18n, f"insights.recent.{group}", daily_target=avg * 0.75, potential_save=avg * 0.25 * 30,
        ),
    )


def generate_insights(
    transactions: Iterable[Transaction], locale: str = "zh_CN"
) -> List[SpendingInsight]:
    """Produce high-level talking points for the dashboard."""
    transactions = list(transactions)
    if not transactions:
        return []

    df = transaction_frame(transactions)
    if df.empty:
        return []

    i18n = I18n("en_US" if locale == "en_US" else "zh_CN")
    insights: List[SpendingInsight] = []

    totals = calculate_category_totals(transactions)
    if totals:
        top_category = max(totals, key=totals.get)
        top_amount = totals[top_category]
        total_spending = sum(totals.values())
        concentration_pct = (
            (top_amount / total_spending * 100) if total_spending > 0 else 0
        )

        if concentration_pct > 50:
            group = "high"
        elif concentration_pct > 30:
            group = "moderate"
        else:
            group = "low"
        insights.append(SpendingInsight(
            title=i18n.t("insights.concentration.title"),
            detail=i18n.t(
                "insights.concentration.detail", display_category=i18n.translate_category(top_category),
                currency_symbol=i18n.currency_symbol, top_amount=top_amount, concentration_pct=concentration_pct,
            ),
            actions=_insight_actions(i18n, f"insights.concentration.{group}",
                concentration_pct=concentration_pct, potential_save=top_amount * 0.20),
        ))

    mom_insight = _month_over_month_insight(df, i18n)
    if mom_insight:
        insights.append(mom_insight)

    recent_insight = _recent_average_insight(df, i18n)
    if recent_insight:
        insights.append(recent_insight)

    return insights
