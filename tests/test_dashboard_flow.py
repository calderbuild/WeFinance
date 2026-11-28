"""从 Streamlit 入口验证结构化导入、消费洞察和顾问对话。"""

import io

import streamlit as st
from streamlit.testing.v1 import AppTest


def test_csv_upload_reaches_insights_and_chat_without_model_key(monkeypatch):
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    app = AppTest.from_file("app.py", default_timeout=30).run()

    def open_page(name):
        app.session_state["selected_page"] = name
        app.run()
        assert not app.exception
        assert not app.error

    def upload_csv(*args, **kwargs):
        file = io.BytesIO(b"date,merchant,category,amount\n2025-01-02,Cafe,Dining,12.50\n")
        file.name = "sample.csv"
        return [file]

    # AppTest 尚不能输入上传文件；从控件返回值起走真实页面流程。
    with monkeypatch.context() as upload:
        upload.setattr(st, "file_uploader", upload_csv)
        open_page("bill_upload")
    assert app.session_state["transactions"][0]["merchant"] == "Cafe"
    assert "$" in app.session_state["analysis_summary"][0]["detail"]
    open_page("spending_insights")
    assert app.session_state["analysis_summary"]
    open_page("advisor_chat")
    app.chat_input[0].set_value("Where did I spend the most?").run()
    assert not app.exception and not app.error
    assert app.session_state["chat_history"][-1]["role"] == "assistant"
    assert "Dining" in app.session_state["chat_history"][-1]["content"]
