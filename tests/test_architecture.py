"""自托管 Python 入口的静态导入边界，包含函数内和可选导入。"""

import ast
import json
import re
from graphlib import TopologicalSorter
from importlib.util import resolve_name
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PACKAGES = ("pages", "modules", "models", "services", "utils")


def _imports(path, module, files):
    package = module if path.name == "__init__.py" else module.rpartition(".")[0]
    for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
        if isinstance(node, ast.Import):
            yield from (alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom):
            base = resolve_name("." * node.level + (node.module or ""), package)
            for alias in node.names:
                child = f"{base}.{alias.name}"
                yield child if child in files else base


def test_runtime_import_boundaries():
    files = {"app": ROOT / "app.py"}
    for package in PACKAGES:
        for path in (ROOT / package).rglob("*.py"):
            relative = path.relative_to(ROOT).with_suffix("")
            name = ".".join(relative.parts).removesuffix(".__init__")
            files[name] = path

    graph = {}
    for module, path in files.items():
        imports = set(_imports(path, module, files))
        roots = {name.split(".")[0] for name in imports}
        package = module.split(".")[0]
        if package in {"modules", "services", "utils", "models"}:
            assert not roots & {"app", "pages"}, f"{module} 反向依赖页面"
        if package == "pages" or module == "modules.analysis":
            assert not roots & {"openai", "langchain_openai"}, f"{module} 直接访问模型 SDK"
        if package == "models" or module in {"modules.bill_import", "modules.ledger"}:
            assert not roots & {"app", "pages", "services", "streamlit", "openai"}
            assert not imports & {"utils.storage", "utils.session"}, module

        # from pkg import child 指向实际子模块；包导出的普通符号指向包本身。
        graph[module] = imports.intersection(files)

    # CycleError 包含造成循环的实际路径。
    tuple(TopologicalSorter(graph).static_order())


def test_model_requests_set_a_transport_timeout():
    for package in ("modules", "services"):
        for path in (ROOT / package).rglob("*.py"):
            for call in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
                if not isinstance(call, ast.Call):
                    continue
                target = ast.unparse(call.func)
                if target == "ChatOpenAI":
                    names = {"timeout", "request_timeout"}
                elif target.endswith(".chat.completions.create"):
                    names = {"timeout"}
                else:
                    continue
                bounded = any(
                    arg.arg in names
                    and not (isinstance(arg.value, ast.Constant) and not arg.value.value)
                    for arg in call.keywords
                )
                assert bounded, f"{path.name}:{call.lineno} 缺少请求超时"


def test_anna_packaged_tools_match_required_host_ids():
    app_dir = ROOT / "anna_app"
    store = json.loads((app_dir / "app.json").read_text())
    manifest = json.loads((app_dir / "manifest.json").read_text())
    role_contracts = {
        "ocr": ("bill-scanner", "extract_transactions"),
        "chat": ("advisor-chat", "ask_advisor"),
        "recommend": ("investment-recommendations", "generate_recommendations"),
    }
    required = [tool["tool_id"] for tool in manifest["required_executas"]]
    aliases = store["bundled_executas"]
    assert sorted(required) == sorted("bundled:" + alias for alias in aliases)
    expected_ids = {}
    for role, (alias, _) in role_contracts.items():
        definition = json.loads((app_dir / aliases[alias]["path"] / "executa.json").read_text())
        expected_ids[role] = definition["tool_id"]
    assert len(set(expected_ids.values())) == len(expected_ids)

    script = (app_dir / "bundle" / "ai-bridge.js").read_text()
    definitions = re.search(r"const\s+DEFAULT_TOOL_IDS\s*=\s*\{([^}]+)\}", script)
    assert definitions is not None
    ids = re.findall(r"""(\w+)\s*:\s*["']([^"']+)["']""", definitions[1])
    assert sorted(ids) == sorted(expected_ids.items())
    calls = re.findall(
        r"""tool_id\s*:\s*toolIds\(\)\.(\w+)\s*,\s*method\s*:\s*["']([^"']+)["']""",
        script,
    )
    assert set(calls) == {(role, method) for role, (_, method) in role_contracts.items()}
