"""Streamlit page for uploading and parsing financial documents."""

from __future__ import annotations

from datetime import date
from pathlib import Path
from typing import Iterable, List

import pandas as pd
import streamlit as st

from models.entities import OCRParseResult, SpendingInsight, Transaction
from modules.analysis import generate_insights
from modules.bill_import import parse_manual_input, parse_structured_file
from services.ocr_service import MAX_FILE_SIZE_BYTES, MAX_FILE_SIZE_MB, OCRService
from utils.error_handling import UserFacingError
from utils.session import (
    append_import_transactions,
    get_i18n,
    get_transactions,
    set_analysis_summary,
    set_transactions,
)
from utils.transactions import generate_transaction_id
from utils.ui_components import (
    render_financial_health_card,
    responsive_width_kwargs,
)

STRUCTURED_FILE_EXTENSIONS = {".csv", ".xlsx", ".xls"}


def _is_structured_file(filename: str) -> bool:
    """判断是否为可直接导入的结构化文件（CSV或Excel）。"""

    suffix = Path(filename or "").suffix.lower()
    return suffix in STRUCTURED_FILE_EXTENSIONS


def _save_import_insights(transactions: List[Transaction], locale: str) -> list[SpendingInsight]:
    """以当前界面语言生成本次导入的摘要并保存展示副本。"""
    insights = generate_insights(transactions, locale=locale)
    set_analysis_summary(insight.model_dump() for insight in insights)
    return insights


def _render_manual_entry(i18n) -> None:
    """Render manual entry options for users who bypass OCR."""

    def _finalize_manual_transactions(transactions: List[Transaction]) -> None:
        """Persist manual transactions and surface insights."""
        set_transactions(transactions)
        st.session_state.pop("import_summary_context", None)
        st.session_state["ocr_raw_text"] = ""
        st.session_state["ocr_results"] = []
        st.session_state["uploaded_files_count"] = 0

        insights = _save_import_insights(transactions, i18n.locale)

        st.success(i18n.t("bill_upload.manual_success", count=len(transactions)))
        st.session_state.setdefault("manual_entries", [])
        st.session_state["manual_table_entries"] = []
        st.session_state["show_manual_entry"] = False
        _render_analysis(transactions, insights, [], i18n)

    st.subheader(i18n.t("bill_upload.manual_header"))
    st.caption(i18n.t("bill_upload.manual_subtitle"))

    tab_json, tab_table = st.tabs(
        [
            i18n.t("bill_upload.manual_tab_json"),
            i18n.t("bill_upload.manual_tab_table"),
        ]
    )

    with tab_json:
        st.caption(i18n.t("bill_upload.manual_json_desc"))
        st.code(i18n.t("bill_upload.manual_hint"), language="json")
        manual_input = st.text_area(
            i18n.t("bill_upload.manual_textarea_label"),
            placeholder=i18n.t("bill_upload.manual_placeholder"),
            height=200,
            key="manual_json_input",
        )
        if st.button(
            i18n.t("bill_upload.manual_json_button"), key="manual_json_submit"
        ):
            try:
                transactions = parse_manual_input(manual_input, i18n)
            except Exception as exc:  # pylint: disable=broad-except
                st.error(i18n.t("bill_upload.manual_invalid") + f" ({exc})")
            else:
                _finalize_manual_transactions(transactions)
                return

        csv_file = st.file_uploader(
            i18n.t("bill_upload.manual_csv_label"),
            type=["csv"],
            help=i18n.t("bill_upload.manual_csv_help"),
            key="manual_csv_upload",
        )
        if csv_file is not None:
            try:
                text = csv_file.read().decode("utf-8")
                transactions = parse_manual_input(text, i18n)
            except Exception as exc:  # pylint: disable=broad-except
                st.error(i18n.t("bill_upload.manual_csv_error", error=exc))
            else:
                _finalize_manual_transactions(transactions)
                return

    with tab_table:
        st.caption(i18n.t("bill_upload.manual_table_hint"))
        table_entries = st.session_state.get("manual_table_entries") or [
            {
                "date": date.today(),
                "merchant": "",
                "category": "",
                "amount": 0.0,
            }
        ]

        table_df = st.data_editor(
            pd.DataFrame(table_entries),
            **responsive_width_kwargs(st.data_editor),
            hide_index=True,
            num_rows="dynamic",
            column_config={
                "date": st.column_config.DateColumn(
                    i18n.t("bill_upload.manual_form_date")
                ),
                "merchant": st.column_config.TextColumn(
                    i18n.t("bill_upload.manual_form_merchant")
                ),
                "category": st.column_config.TextColumn(
                    i18n.t("bill_upload.manual_form_category")
                ),
                "amount": st.column_config.NumberColumn(
                    i18n.t("bill_upload.manual_form_amount"),
                    min_value=0.0,
                    step=0.1,
                ),
            },
            key="manual_table_editor",
        )
        current_rows = table_df.to_dict("records")
        st.session_state["manual_table_entries"] = current_rows

        if st.button(
            i18n.t("bill_upload.manual_table_submit"),
            key="manual_table_submit",
        ):
            transactions: List[Transaction] = []
            for idx, row in enumerate(current_rows, start=1):
                date_raw = row.get("date")
                if not date_raw:
                    continue
                if hasattr(date_raw, "isoformat"):
                    date_val = date_raw.isoformat()
                else:
                    date_val = str(date_raw).strip()

                merchant = str(row.get("merchant") or "").strip()
                category = str(row.get("category") or "").strip()
                if not (date_val and merchant and category):
                    continue

                try:
                    amount = float(row.get("amount") or 0.0)
                except (TypeError, ValueError):
                    st.warning(
                        i18n.t(
                            "bill_upload.manual_table_invalid_amount",
                            row=idx,
                        )
                    )
                    return

                txn_id = generate_transaction_id(
                    merchant=merchant,
                    date_value=date_val,
                    amount=amount,
                    currency="CNY",
                    source_hash="manual-table",
                    sequence=idx,
                )

                transactions.append(
                    Transaction(
                        id=txn_id,
                        date=date_val,
                        merchant=merchant,
                        category=category,
                        amount=amount,
                        currency="CNY",
                        payment_method=None,
                    )
                )

            if not transactions:
                st.warning(i18n.t("bill_upload.manual_table_warning"))
                return

            _finalize_manual_transactions(transactions)
            return


def _render_analysis(
    transactions: Iterable[Transaction],
    insights,
    serialized_results: List[dict],
    i18n,
) -> None:
    """Display analysis summary, insights, and raw text sections."""
    table_rows = [txn.model_dump() for txn in transactions]
    st.subheader(i18n.t("bill_upload.summary_header"))
    if table_rows:
        df = pd.DataFrame(table_rows)
        st.dataframe(df, **responsive_width_kwargs(st.dataframe))
    else:
        st.info(i18n.t("common.no_data"))

    if insights:
        st.subheader(i18n.t("bill_upload.insight_header"))
        for insight in insights:
            st.success(f"{insight.title}：{insight.detail}")

    st.subheader(i18n.t("bill_upload.ocr_header"))
    if serialized_results:
        for result in serialized_results:
            filename = result.get("filename", i18n.t("bill_upload.default_filename"))
            text = result.get("text", "")
            with st.expander(filename):
                st.text(text or i18n.t("bill_upload.no_text"))
    else:
        st.info(i18n.t("bill_upload.no_text"))


def _render_ocr_failure(err: UserFacingError, i18n) -> None:
    st.error(f"❌ {err.message}")
    if err.suggestion:
        st.info(f"💡 {err.suggestion}")
    st.markdown("---")
    st.markdown(f"**{i18n.t('bill_upload.fallback_option')}**")

    # 3-option guidance for upload failure
    col1, col2, col3 = st.columns(3)

    with col1:
        st.markdown(f"### {i18n.t('bill_upload.fallback_option_1_title')}")
        st.caption(i18n.t("bill_upload.fallback_option_1_desc"))
        if st.button(
            i18n.t("bill_upload.fallback_option_1_title"),
            key="fallback_reupload",
            **responsive_width_kwargs(st.button),
        ):
            # Clear state and force re-render uploader
            st.session_state["show_manual_entry"] = False
            st.session_state.pop("uploaded_files_count", None)
            st.rerun()

    with col2:
        st.markdown(f"### {i18n.t('bill_upload.fallback_option_2_title')}")
        st.caption(i18n.t("bill_upload.fallback_option_2_desc"))
        if st.button(
            i18n.t("bill_upload.fallback_option_2_title"),
            key="fallback_manual",
            type="primary",
            **responsive_width_kwargs(st.button),
        ):
            st.session_state["show_manual_entry"] = True
            st.rerun()

    with col3:
        st.markdown(f"### {i18n.t('bill_upload.fallback_option_3_title')}")
        st.caption(i18n.t("bill_upload.fallback_option_3_desc"))
        st.caption(i18n.t("bill_upload.upload_excel_csv_hint"))

    if st.session_state.get("show_manual_entry"):
        st.markdown("---")
        _render_manual_entry(i18n)


def render() -> None:
    """Render the bill upload workflow."""
    i18n = get_i18n()
    st.title(i18n.t("bill_upload.title"))
    st.write(i18n.t("bill_upload.subtitle"))

    # 显示财务健康卡片（整合预算与支出）
    transactions = get_transactions()
    if transactions:
        render_financial_health_card(transactions)

    uploaded_files = st.file_uploader(
        i18n.t("bill_upload.uploader_help", size=MAX_FILE_SIZE_MB),
        type=["png", "jpg", "jpeg", "pdf", "csv", "xlsx", "xls"],
        accept_multiple_files=True,
        key="bill_import_files",
    )

    if not uploaded_files:
        st.session_state.pop("parsed_uploads", None)
        st.session_state.pop("posted_upload_ids", None)
        st.session_state.pop("import_summary_context", None)
        st.info(i18n.t("bill_upload.empty"))
        return

    manual_mode = bool(st.session_state.get("show_manual_entry", False))
    # file_id 标识一次上传操作；同一文件再次主动上传会有新 ID。
    previous = st.session_state.get("parsed_uploads", {})
    selected: dict[str, list[OCRParseResult]] = {
        f.file_id: previous[f.file_id] for f in uploaded_files if f.file_id in previous
    }
    committed = st.session_state.get("posted_upload_ids", set()).intersection(selected)
    st.session_state["posted_upload_ids"] = committed
    structured_count = 0
    ocr_ready_files = []

    for uploaded_file in uploaded_files:
        if uploaded_file.file_id in selected:
            continue
        filename = getattr(
            uploaded_file,
            "name",
            i18n.t("common.unnamed_file"),
        )
        file_size = getattr(uploaded_file, "size", None)
        if file_size and file_size > MAX_FILE_SIZE_BYTES:
            st.error(
                i18n.t(
                    "bill_upload.file_too_large",
                    filename=filename,
                    size=MAX_FILE_SIZE_MB,
                )
            )
            manual_mode = True
            st.session_state["show_manual_entry"] = True
            continue

        if _is_structured_file(filename):
            try:
                file_bytes = uploaded_file.read()
                if len(file_bytes) > MAX_FILE_SIZE_BYTES:
                    raise ValueError(
                        i18n.t(
                            "bill_upload.file_too_large",
                            filename=filename,
                            size=MAX_FILE_SIZE_MB,
                        )
                    )

                result = parse_structured_file(filename, file_bytes, i18n)
            except Exception as exc:  # pylint: disable=broad-except
                st.error(
                    i18n.t(
                        "bill_upload.csv_import_error",
                        filename=filename,
                        error=str(exc),
                    )
                )
                manual_mode = True
                st.session_state["show_manual_entry"] = True
            else:
                selected[uploaded_file.file_id] = [result]
                structured_count += 1
                st.success(
                    i18n.t(
                        "bill_upload.csv_import_success",
                        filename=filename,
                        count=len(result.transactions),
                    )
                )
            continue

        uploaded_file.seek(0)
        ocr_ready_files.append(uploaded_file)

    if not ocr_ready_files and not selected:
        st.warning(i18n.t("bill_upload.warning_no_txn"))
        manual_mode = True
        st.session_state["show_manual_entry"] = True
        if manual_mode:
            _render_manual_entry(i18n)
        return

    ocr_error = None
    try:
        if ocr_ready_files:
            ocr_service = OCRService()
            total_files = len(ocr_ready_files)
            with st.status(
                i18n.t("bill_upload.processing_status"), expanded=True
            ) as status:
                for idx, uploaded_file in enumerate(ocr_ready_files, 1):
                    filename = getattr(
                        uploaded_file,
                        "name",
                        i18n.t("common.unnamed_file"),
                    )
                    st.write(
                        "📄 "
                        + i18n.t(
                            "bill_upload.processing_file",
                            current=idx,
                            total=total_files,
                            filename=filename,
                        )
                    )
                    try:
                        file_results = ocr_service.process_files([uploaded_file])
                        selected[uploaded_file.file_id] = file_results
                        if file_results and file_results[0].transactions:
                            txn_list = file_results[0].transactions
                            st.success(
                                i18n.t(
                                    "bill_upload.recognized_count",
                                    count=len(txn_list),
                                )
                            )
                            for txn in txn_list[:3]:
                                st.caption(
                                    i18n.t(
                                        "bill_upload.transaction_preview",
                                        date=txn.date,
                                        merchant=txn.merchant,
                                        amount=f"{txn.amount:.2f}",
                                        currency=i18n.currency_symbol,
                                    )
                                )
                            if len(txn_list) > 3:
                                st.caption(
                                    i18n.t(
                                        "bill_upload.and_more",
                                        count=len(txn_list) - 3,
                                    )
                                )
                        else:
                            st.warning(i18n.t("bill_upload.no_transactions_in_file"))
                            manual_mode = True
                            st.session_state["show_manual_entry"] = True
                    except UserFacingError as err:
                        ocr_error = err
                        st.warning(i18n.t("bill_upload.file_process_error", filename=filename, error=err.message))
                    except Exception as exc:  # pylint: disable=broad-except
                        st.error(
                            i18n.t(
                                "bill_upload.file_process_error",
                                filename=filename,
                                error=str(exc),
                            )
                        )
                        manual_mode = True
                        st.session_state["show_manual_entry"] = True
                processed_total = structured_count + total_files
                status.update(
                    label=i18n.t(
                        "bill_upload.all_files_processed",
                        total=processed_total,
                        transactions=sum(len(r.transactions) for batch in selected.values() for r in batch),
                    ),
                    state="complete",
                    expanded=False,
                )
    except UserFacingError as err:
        ocr_error = err
    except ValueError as err:
        ocr_error = UserFacingError(str(err))

    parsed = {key: batch for key, batch in selected.items() if any(r.transactions for r in batch)}
    st.session_state["parsed_uploads"] = parsed
    results = [result for batch in selected.values() for result in batch]
    transactions = [txn for result in results for txn in result.transactions]
    if transactions:
        st.success(i18n.t("bill_upload.ocr_success", count=len(transactions)))
        new_transactions = [
            txn for upload_id, batch in selected.items() if upload_id not in committed
            for result in batch for txn in result.transactions
        ]
        if new_transactions and not append_import_transactions(new_transactions):
            st.error(i18n.t("bill_upload.save_failed"))
            st.button(i18n.t("bill_upload.retry_save"), key="retry_import_save")
            return
        st.session_state["posted_upload_ids"] = set(parsed)
        serialized_results = [result.model_dump() for result in results]
        st.session_state["ocr_raw_text"] = "\n\n".join(result.text for result in results)
        st.session_state["ocr_results"] = serialized_results
        st.session_state["uploaded_files_count"] = len(results)
        context = (tuple(parsed), i18n.locale)
        if not new_transactions and st.session_state.get("import_summary_context") == context:
            insights = [SpendingInsight(**item) for item in st.session_state["analysis_summary"]]
        else:
            insights = _save_import_insights(transactions, i18n.locale)
            st.session_state["import_summary_context"] = context
        st.success(i18n.t("bill_upload.success", count=len(transactions)))
        if ocr_error is None:
            st.session_state["show_manual_entry"] = False
        _render_analysis(transactions, insights, serialized_results, i18n)
    elif ocr_error is None:
        if not results:
            st.warning(i18n.t("bill_upload.warning_no_txn"))
        manual_mode = True
        st.session_state["show_manual_entry"] = True

    if ocr_error:
        _render_ocr_failure(ocr_error, i18n)
    elif manual_mode:
        _render_manual_entry(i18n)


if __name__ == "__main__":  # pragma: no cover - streamlit entry point
    render()
