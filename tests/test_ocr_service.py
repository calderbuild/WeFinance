"""验证文件适配器与 Vision 客户端之间的文件、分页和错误协议。"""

from io import BytesIO
from unittest.mock import Mock, call

import pytest

from services import ocr_service
from utils.error_handling import UserFacingError


@pytest.fixture
def adapter(monkeypatch):
    vision = Mock()
    monkeypatch.setattr(ocr_service, "VisionOCRService", lambda: vision)
    return ocr_service.OCRService(), vision.extract_transactions_from_image


def upload(name, data, mime=None):
    file = BytesIO(data)
    file.name, file.type = name, mime
    return file


def test_pdf_and_image_preserve_page_order_and_text(adapter, sample_transactions, monkeypatch):
    service, extract = adapter
    one, two = sample_transactions[:2]
    render = Mock(return_value=[b"first", b"second"])
    monkeypatch.setattr(ocr_service, "_convert_pdf_to_images", render)
    extract.side_effect = [[one], [two], [one], [one, two]]
    outcomes = service.process_files([
        upload("empty.png", b""), upload("receipt", b"pdf", "application/pdf"),
        upload("other.png", b"png"),
    ])
    assert [result.filename for result in outcomes] == ["receipt", "other.png"]
    assert outcomes[0].transactions == [one, two]
    assert outcomes[1].transactions == [one]
    assert outcomes[0].text == service.extract_text(b"both")
    assert outcomes[0].text.splitlines()[0] == f"{one.date} | {one.merchant} | {one.category} | ¥{one.amount}"
    render.assert_called_once_with(b"pdf", "receipt")
    assert extract.call_args_list == [call(b"first"), call(b"second"), call(b"png"), call(b"both")]


def test_adapter_preserves_empty_and_failure_contracts(adapter, monkeypatch):
    service, extract = adapter
    extract.side_effect = [RuntimeError("broken"), [], [], ValueError("invalid")]
    bad, empty = service.process_files([upload("bad", b"1"), upload("empty", b"2")])
    assert "broken" in bad.text and not bad.transactions
    assert empty.text == "" and empty.transactions == []
    assert service.extract_text(b"empty")
    with pytest.raises(RuntimeError) as wrapped:
        service.extract_text(b"invalid")
    assert isinstance(wrapped.value.__cause__, ValueError)
    error = UserFacingError("model unavailable")
    extract.side_effect = error
    with pytest.raises(UserFacingError) as caught:
        service.process_files([upload("failed", b"3")])
    assert caught.value is error
    monkeypatch.setattr(ocr_service, "MAX_FILE_SIZE_BYTES", 1)
    with pytest.raises(UserFacingError) as oversized:
        service.process_files([upload("large", b"12")])
    assert oversized.value.suggestion


def test_pdf_without_renderer_returns_actionable_error(monkeypatch):
    monkeypatch.setattr(ocr_service, "pdfium", None)
    with pytest.raises(UserFacingError) as caught:
        ocr_service._convert_pdf_to_images(b"pdf", "file.pdf")
    assert caught.value.suggestion
    assert "file.pdf" in caught.value.message


def test_installed_pdf_renderer_produces_two_png_pages():
    pytest.importorskip("pypdfium2")
    from PIL import Image

    with BytesIO() as pdf, Image.new("RGB", (12, 12), "white") as page:
        page.save(pdf, format="PDF", save_all=True, append_images=[page])
        images = ocr_service._convert_pdf_to_images(pdf.getvalue(), "two.pdf")
    assert len(images) == 2
    assert all(data.startswith(bytes.fromhex("89504e47")) for data in images)


@pytest.mark.parametrize("pages", [[], [None]])
def test_render_failures_close_document(monkeypatch, pages):
    from unittest.mock import MagicMock

    document = MagicMock()
    document.__len__.return_value = len(pages)
    document.__iter__.return_value = iter(pages)
    renderer = Mock()
    renderer.PdfDocument.return_value = document
    monkeypatch.setattr(ocr_service, "pdfium", renderer)
    with pytest.raises((UserFacingError, AttributeError)):
        ocr_service._convert_pdf_to_images(b"document", "damaged.pdf")
    document.close.assert_called_once()
