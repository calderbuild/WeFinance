"""账单文件和粘贴文本的格式识别、校验与交易转换。"""

from __future__ import annotations

import csv
import hashlib
import io
import json
from typing import List

import pandas as pd

from models.entities import OCRParseResult, Transaction
from utils.i18n import I18n
from utils.transactions import generate_transaction_id


def _excel_cell_str(value, default: str = "") -> str:
    """Stringify an Excel cell, treating blank cells (NaN) as empty.

    pandas reads a blank Excel cell back as float('nan'), and str(nan)
    is the truthy string "nan" -- without this guard, blank merchant/
    category/currency cells silently become literal "nan" values.
    """
    if pd.isna(value):
        return default
    text = str(value).strip()
    return text or default


def _parse_excel_file(file_bytes: bytes, i18n: I18n) -> List[Transaction]:
    """Parse Excel file (.xlsx/.xls) into Transaction objects with smart column mapping."""

    # Column name mapping: Excel column → Transaction field
    COLUMN_MAPPINGS = {
        # Date fields
        "date": "date",
        "posting_date": "date",
        "transaction_date": "date",
        "clear_date": "date",
        "document_create_date": "date",
        # Merchant fields
        "merchant": "merchant",
        "name_customer": "merchant",
        "customer_name": "merchant",
        "vendor": "merchant",
        "supplier": "merchant",
        # Category field (less common, often needs manual input)
        "category": "category",
        "type": "category",
        "transaction_type": "category",
        # Amount fields
        "amount": "amount",
        "total_open_amount": "amount",
        "total_amount": "amount",
        "transaction_amount": "amount",
        "value": "amount",
        # Currency fields
        "currency": "currency",
        "invoice_currency": "currency",
        "transaction_currency": "currency",
    }

    try:
        file_hash = hashlib.sha256(file_bytes).hexdigest()
        # Read Excel file using pandas
        df = pd.read_excel(io.BytesIO(file_bytes))

        if df.empty:
            raise ValueError(i18n.t("bill_upload.manual_error_no_rows"))

        # Map column names (case-insensitive)
        column_map = {}
        mapped_targets = set()  # Track which target fields are already mapped

        for col in df.columns:
            col_lower = str(col).strip().lower()
            if col_lower in COLUMN_MAPPINGS:
                target_field = COLUMN_MAPPINGS[col_lower]
                # Only map if this target field hasn't been mapped yet
                if target_field not in mapped_targets:
                    column_map[col] = target_field
                    mapped_targets.add(target_field)

        # Check if we have minimum required fields
        mapped_fields = set(column_map.values())
        if "date" not in mapped_fields:
            raise ValueError(i18n.t("bill_upload.excel_missing_date_column"))
        if "merchant" not in mapped_fields:
            raise ValueError(i18n.t("bill_upload.excel_missing_merchant_column"))
        if "amount" not in mapped_fields:
            raise ValueError(i18n.t("bill_upload.excel_missing_amount_column"))

        # Rename columns according to mapping
        df_renamed = df.rename(columns=column_map)

        transactions: List[Transaction] = []
        for idx, row in enumerate(df_renamed.to_dict("records"), start=1):
            # Skip rows with empty date
            if pd.isna(row.get("date")) or not str(row.get("date", "")).strip():
                continue

            # Parse date field
            date_val = row.get("date")
            if isinstance(date_val, pd.Timestamp):
                date_str = date_val.strftime("%Y-%m-%d")
            elif hasattr(date_val, "isoformat"):
                date_str = date_val.isoformat()
            else:
                date_str = str(date_val).strip()

            # Skip if merchant is missing
            merchant = _excel_cell_str(row.get("merchant"))
            if not merchant:
                continue

            # Category is optional, use default if missing
            category = _excel_cell_str(row.get("category"), default="其他")

            try:
                amount = float(row.get("amount", 0))
            except (TypeError, ValueError):
                continue

            # Skip zero, negative, or blank (NaN) amounts
            if not amount > 0:
                continue

            currency = _excel_cell_str(row.get("currency"), default="CNY")
            txn_id = generate_transaction_id(
                merchant=merchant,
                date_value=date_str,
                amount=amount,
                currency=currency,
                source_hash=file_hash,
                sequence=idx,
            )

            transactions.append(
                Transaction(
                    id=_excel_cell_str(row.get("id")) or txn_id,
                    date=date_str,
                    merchant=merchant,
                    category=category,
                    amount=amount,
                    currency=currency,
                    payment_method=_excel_cell_str(row.get("payment_method")) or None,
                )
            )

        if not transactions:
            raise ValueError(i18n.t("bill_upload.excel_no_valid_transactions"))

        return transactions

    except Exception as exc:
        raise ValueError(
            i18n.t("bill_upload.excel_parse_failed", error=str(exc))
        ) from exc


def parse_manual_input(raw_text: str, i18n: I18n) -> List[Transaction]:
    """Parse manual JSON/CSV input into Transaction objects."""
    raw_text = (raw_text or "").strip()
    if not raw_text:
        return []

    # Try JSON list first.
    if raw_text.startswith("["):
        data = json.loads(raw_text)
        if not isinstance(data, list):
            raise ValueError(i18n.t("bill_upload.manual_error_json_root"))

        transactions: List[Transaction] = []
        for idx, item in enumerate(data, start=1):
            payload = dict(item)
            merchant = str(payload.get("merchant", ""))
            date_str = payload.get("date", "")
            amount = float(payload.get("amount", 0))
            currency = payload.get("currency", "CNY")
            if not payload.get("id"):
                payload["id"] = generate_transaction_id(
                    merchant=merchant,
                    date_value=date_str,
                    amount=amount,
                    currency=currency,
                    source_hash="manual-json",
                    sequence=idx,
                )
            transactions.append(Transaction(**payload))
        return transactions

    # Otherwise assume CSV.
    csv_stream = io.StringIO(raw_text)
    reader = csv.DictReader(csv_stream)
    if not reader.fieldnames:
        raise ValueError(i18n.t("bill_upload.manual_error_csv_header"))

    transactions: List[Transaction] = []
    for idx, row in enumerate(reader, start=1):
        if not row:
            continue
        currency = row.get("currency", "CNY").strip() or "CNY"
        txn_id = row.get("id", "").strip() or generate_transaction_id(
            merchant=row.get("merchant", "").strip(),
            date_value=row.get("date", "").strip(),
            amount=float(row.get("amount", 0)),
            currency=currency,
            source_hash="manual-csv",
            sequence=idx,
        )

        transactions.append(
            Transaction(
                id=txn_id,
                date=row.get("date", "").strip(),
                merchant=row.get("merchant", "").strip(),
                category=row.get("category", "").strip(),
                amount=float(row.get("amount", 0)),
                currency=currency,
                payment_method=row.get("payment_method") or None,
            )
        )
    if not transactions:
        raise ValueError(i18n.t("bill_upload.manual_error_no_rows"))
    return transactions


def parse_structured_file(filename: str, file_bytes: bytes, i18n: I18n) -> OCRParseResult:
    """先识别工作簿内容，兼容扩展名为 CSV 的 Excel 文件。"""
    try:
        transactions = _parse_excel_file(file_bytes, i18n)
        text = f"Excel file: {filename}"
    except ValueError as excel_exc:
        try:
            text = file_bytes.decode("utf-8")
            transactions = parse_manual_input(text, i18n)
        except Exception as exc:
            detail = str(excel_exc)
            if "缺少" in detail or "missing" in detail.lower():
                key = "bill_upload.excel_missing_columns_detail"
            elif "解析失败" in detail or "parse" in detail.lower():
                key = "bill_upload.excel_format_error_detail"
            else:
                key = "bill_upload.excel_generic_import_error"
            raise ValueError(i18n.t(key, filename=filename, detail=detail[:80])) from exc
    if not transactions:
        raise ValueError(i18n.t("bill_upload.manual_error_no_rows"))
    return OCRParseResult(filename=filename, text=text, transactions=transactions)
