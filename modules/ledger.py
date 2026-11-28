"""交易明细、分类汇总与自然月支出。"""

from __future__ import annotations

from collections import defaultdict
from typing import Dict, Iterable

import pandas as pd

from models.entities import Transaction


def normalize_transactions(entries: Iterable[Transaction | dict]) -> list[Transaction]:
    """保留历史输入顺序，忽略不属于交易模型或字典的条目。"""
    return [
        entry if isinstance(entry, Transaction) else Transaction(**entry)
        for entry in entries
        if isinstance(entry, (Transaction, dict))
    ]


def transaction_frame(transactions: Iterable[Transaction]) -> pd.DataFrame:
    """Convert transactions into a pandas DataFrame for numerical work."""
    data = [
        {
            "date": pd.to_datetime(txn.date),
            "category": txn.category,
            "amount": float(txn.amount),
            "merchant": txn.merchant,
            "id": txn.id,
        }
        for txn in transactions
    ]
    df = pd.DataFrame(data, columns=["date", "category", "amount", "merchant", "id"])
    df.sort_values("date", inplace=True)
    return df


def calculate_category_totals(transactions: Iterable[Transaction]) -> Dict[str, float]:
    """Aggregate spending totals per category."""
    totals: Dict[str, float] = defaultdict(float)
    for txn in transactions:
        totals[txn.category] += float(txn.amount)
    return dict(totals)


def calculate_merchant_totals(transactions: Iterable[Transaction]) -> Dict[str, float]:
    """Aggregate spending totals per merchant (counterparty concentration)."""
    totals: Dict[str, float] = defaultdict(float)
    for txn in transactions:
        totals[txn.merchant] += float(txn.amount)
    return dict(totals)


def current_month_spent(transactions: Iterable[Transaction]) -> float:
    df = transaction_frame(transactions)
    if df.empty:
        return 0.0
    today = pd.Timestamp.today()
    dates = df["date"].dt
    this_month = (dates.year == today.year) & (dates.month == today.month)
    return float(df.loc[this_month, "amount"].sum())
