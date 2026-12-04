"""从 Streamlit 入口验证结构化导入、消费洞察和顾问对话。"""

import io
from pathlib import Path

import streamlit as st
from streamlit.testing.v1 import AppTest

APP_PATH = Path(__file__).resolve().parents[1] / "app.py"


def test_csv_upload_reaches_insights_and_chat_without_model_key(monkeypatch):
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    app = AppTest.from_file(str(APP_PATH), default_timeout=30).run()

    def open_page(name):
        app.session_state["selected_page"] = name
        app.run()
        assert not app.exception
        assert not app.error

    # 新控件有独立身份，旧版页面留在浏览器中的选择不会自动再次入账。
    uploader = app.get("file_uploader")[0]
    assert uploader.proto.id.endswith("-bill_import_files")
    selection = ["first-selection"]

    def csv_file(upload_id):
        file = io.BytesIO(b"date,merchant,category,amount\n2025-01-02,Cafe,Dining,12.50\n")
        file.name = "sample.csv"
        file.file_id = upload_id
        return file

    # AppTest 尚不能输入上传文件；从控件返回值起走真实页面流程。
    with monkeypatch.context() as upload:
        upload.setattr(st, "file_uploader", lambda *a, **kw: [csv_file(key) for key in selection])
        open_page("bill_upload")
        app.run()
        assert len(app.session_state["transactions"]) == 1
        # 相同内容的新上传仍然入账，已有文件不被重复追加。
        selection.append("second-selection")
        app.run()
        assert len(app.session_state["transactions"]) == 2
        selection.pop(0)
        app.run()
        assert len(app.session_state["transactions"]) == 2
    assert app.session_state["transactions"][0]["merchant"] == "Cafe"
    assert "$" in app.session_state["analysis_summary"][0]["detail"]
    open_page("spending_insights")
    assert app.session_state["analysis_summary"]
    open_page("advisor_chat")
    app.chat_input[0].set_value("Where did I spend the most?").run()
    assert not app.exception and not app.error
    assert app.session_state["chat_history"][-1]["role"] == "assistant"
    assert "Dining" in app.session_state["chat_history"][-1]["content"]


def test_partial_ocr_and_failed_save_retry_only_unfinished_work(monkeypatch, _isolated_storage):
    from collections import Counter

    from models.entities import OCRParseResult, Transaction
    from services.ocr_service import OCRService
    from utils.error_handling import UserFacingError

    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    calls = Counter()

    def uploads(*args, **kwargs):
        files = []
        for name in ("a.png", "b.pdf", "c.png"):
            file = io.BytesIO(b"fixture")
            file.name = file.file_id = name
            files.append(file)
        return files

    def recognize(_self, files):
        name = files[0].name
        calls[name] += 1
        if name == "b.pdf" and calls[name] == 1:
            raise UserFacingError("Temporary OCR failure")
        txn = Transaction(id=name, date="2025-01-01", merchant=name, category="Food", amount=1)
        return [OCRParseResult(filename=name, text=name, transactions=[txn])]

    monkeypatch.setattr(st, "file_uploader", uploads)
    monkeypatch.setattr(OCRService, "__init__", lambda self: None)
    monkeypatch.setattr(OCRService, "process_files", recognize)
    app = AppTest.from_file(str(APP_PATH), default_timeout=30).run()
    assert not app.exception
    assert [txn["id"] for txn in _isolated_storage.load("transactions")] == ["a.png", "c.png"]
    with monkeypatch.context() as failing:
        failing.setattr(_isolated_storage, "save", lambda *args: False)
        app.run()
        assert app.button(key="retry_import_save")
        assert len(app.session_state["transactions"]) == 2
    app.button(key="retry_import_save").click().run()
    assert not app.exception and not app.error
    assert [txn["id"] for txn in _isolated_storage.load("transactions")] == ["a.png", "c.png", "b.pdf"]
    assert calls == {"a.png": 1, "b.pdf": 2, "c.png": 1}


def test_chat_uses_prior_turns_and_only_caches_completed_streams(monkeypatch):
    from modules.chat_manager import ChatManager

    contexts = []

    def stream(manager, prompt, stream):
        contexts.append(list(manager.get_context()))
        yield str(len(contexts))
        if len(contexts) == 1:
            raise RuntimeError("interrupted")

    monkeypatch.setattr(ChatManager, "generate_response", stream)
    app = AppTest.from_file(str(APP_PATH), default_timeout=30).run()
    app.session_state["selected_page"] = "advisor_chat"
    app.run()
    for index in range(3):
        app.chat_input[0].set_value("Tell me more").run()
        assert not app.exception
        assert [m["content"] for m in contexts[index]] == [
            item for n in range(1, index + 1) for item in ("Tell me more", str(n))
        ]
        assert len(app.session_state["chat_cache"]) == index
    assert len(app.session_state["chat_history"]) == 6


def test_investment_questionnaire_stays_stable_while_answering(monkeypatch, sample_transactions):
    from services.recommendation_service import RecommendationService

    calls = []

    def questions(self, transactions, budget, locale):
        calls.append(budget)
        return [{"id": "q", "question": f"Round {len(calls)}",
                 "options": [{"label": label, "score": score}
                             for score, label in enumerate(("Low", "Medium", "High"), 1)]}]

    monkeypatch.setattr(RecommendationService, "generate_personalized_questions", questions)
    app = AppTest.from_file(str(APP_PATH), default_timeout=30).run()
    app.session_state["transactions"] = [t.model_dump(mode="json") for t in sample_transactions]
    app.session_state["selected_page"] = "investment_recs"
    app.run()
    question = app.radio(key="risk_advanced_q_0")
    question.set_value("High").run()
    assert not app.exception
    assert app.radio(key="risk_advanced_q_0").label == "Round 1"
    assert app.radio(key="risk_advanced_q_0").value == "High"
    assert len(calls) == 1
    app.session_state["transactions"] = [sample_transactions[0].model_dump(mode="json")]
    app.run()
    assert app.radio(key="risk_advanced_q_0").label == "Round 2"
