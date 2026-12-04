"""Tests for utils/storage.py -- file-based persistence."""

from __future__ import annotations

import json

from utils.storage import (
    STORAGE_PREFIX,
    clear_all_storage,
    load_from_storage,
    save_to_storage,
)


def test_save_and_load_roundtrip():
    assert save_to_storage("monthly_budget", 4200.0) is True
    assert load_from_storage("monthly_budget") == 4200.0


def test_load_missing_key_returns_default():
    assert load_from_storage("nonexistent_key", default="fallback") == "fallback"


def test_load_missing_key_returns_none_by_default():
    assert load_from_storage("nonexistent_key") is None


def test_save_overwrites_existing_key():
    save_to_storage("trusted_merchants", ["A"])
    save_to_storage("trusted_merchants", ["A", "B"])
    assert load_from_storage("trusted_merchants") == ["A", "B"]


def test_keys_are_namespaced_on_disk(_isolated_storage):
    save_to_storage("chat_history", [{"role": "user", "content": "hi"}])
    raw = json.loads(_isolated_storage.storage_file.read_text(encoding="utf-8"))
    assert f"{STORAGE_PREFIX}chat_history" in raw


def test_clear_all_storage_removes_file(_isolated_storage):
    save_to_storage("monthly_budget", 1000.0)
    assert _isolated_storage.storage_file.exists()
    assert clear_all_storage() is True
    assert not _isolated_storage.storage_file.exists()
    assert load_from_storage("monthly_budget", default=0.0) == 0.0


def test_corrupted_json_file_loads_as_empty(_isolated_storage):
    _isolated_storage.storage_file.parent.mkdir(parents=True, exist_ok=True)
    _isolated_storage.storage_file.write_text("{not valid json", encoding="utf-8")
    assert load_from_storage("anything", default="safe") == "safe"


def test_empty_file_is_not_treated_as_corrupted(_isolated_storage):
    _isolated_storage.storage_file.parent.mkdir(parents=True, exist_ok=True)
    _isolated_storage.storage_file.write_text("", encoding="utf-8")
    assert load_from_storage("anything", default="safe") == "safe"
    # A genuinely empty file must still be writable afterwards.
    assert save_to_storage("anything", "value") is True
    assert load_from_storage("anything") == "value"


def test_backend_falls_back_to_workspace_when_home_unwritable(tmp_path, monkeypatch):
    """`_resolve_storage_file` should not raise even if the home directory
    is not writable -- it should fall back to a workspace-local path."""
    import utils.storage as storage_module

    monkeypatch.delenv("WEFINANCE_STORAGE_FILE", raising=False)
    unwritable_home = tmp_path / "unwritable_home"
    unwritable_home.mkdir()
    unwritable_home.chmod(0o400)
    monkeypatch.setattr(storage_module.Path, "home", lambda: unwritable_home)
    monkeypatch.chdir(tmp_path)

    try:
        resolved = storage_module._resolve_storage_file()
        assert resolved.parent.name == ".wefinance"
    finally:
        unwritable_home.chmod(0o700)


def test_failed_write_preserves_existing_data(_isolated_storage):
    assert save_to_storage("monthly_budget", 300)
    before = _isolated_storage.storage_file.read_bytes()
    assert save_to_storage("invalid", object()) is False
    assert save_to_storage("invalid_unicode", "\ud800") is False
    assert _isolated_storage.storage_file.read_bytes() == before


def test_unreadable_document_is_preserved_until_explicit_clear(_isolated_storage):
    path = _isolated_storage.storage_file
    path.write_text("{interrupted")
    assert save_to_storage("monthly_budget", 200) is False
    assert path.read_text() == "{interrupted"


def _write_fields(path, prefix):
    from utils.storage import FileStorageBackend

    backend = FileStorageBackend(path)
    return all(backend.save(f"{prefix}{i}", i) for i in range(12))


def test_session_threads_preserve_each_others_fields(_isolated_storage):
    from concurrent.futures import ThreadPoolExecutor

    path = _isolated_storage.storage_file
    with ThreadPoolExecutor(max_workers=2) as pool:
        first = pool.submit(_write_fields, path, "a")
        second = pool.submit(_write_fields, path, "b")
        assert first.result() and second.result()
    for prefix in ("a", "b"):
        assert [load_from_storage(f"{prefix}{i}") for i in range(12)] == list(range(12))


def test_clear_symlink_preserves_target(tmp_path):
    from utils.storage import FileStorageBackend

    target = tmp_path / "ledger.json"
    target.write_text("{}")
    link = tmp_path / "current.json"
    link.symlink_to(target)
    backend = FileStorageBackend(link)
    assert backend.save("monthly_budget", 200)
    assert link.is_symlink()
    assert backend.clear()
    assert not link.is_symlink()
    assert json.loads(target.read_text()) == {"wefinance_monthly_budget": 200}


def test_readonly_file_stays_readonly(_isolated_storage):
    path = _isolated_storage.storage_file
    path.write_text("{}")
    path.chmod(0o400)
    try:
        import os

        import pytest
        if os.access(path, os.W_OK):
            pytest.skip("当前用户可以写入只读文件")
        assert _isolated_storage.save("new", 1) is False
        assert path.read_text() == "{}"
    finally:
        path.chmod(0o600)
