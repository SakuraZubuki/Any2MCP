# /// script
# requires-python = ">=3.11"
# dependencies = ["fastapi==0.115.12", "pydantic==2.11.5", "uvicorn==0.34.2"]
# ///
"""Exercise real loopback FastAPI endpoints with imported and learned MCP bindings."""
import json
import socket
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path
from urllib.request import ProxyHandler, build_opener

import uvicorn

ROOT = Path(__file__).resolve().parents[1]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT))
from examples.spec.app import app


def exercise(origin, work):
    folder = work / "tools"
    document = work / "openapi.json"
    sample_file = work / "examples.json"

    def run(*args):
        proc = subprocess.run(
            ["node", "dist/cli.js", *args, "--tools", str(folder)],
            cwd=ROOT, text=True, capture_output=True, timeout=30,
        )
        if proc.returncode:
            raise RuntimeError(proc.stderr[-300:])
        return json.loads(proc.stdout)

    def call(tool, **fields):
        return run(
            "call", tool, json.dumps(fields), "--allow-origin", origin, "--only", tool
        )

    with build_opener(ProxyHandler({})).open(origin + "/openapi.json", timeout=5) as page:
        document.write_bytes(page.read())
    assert json.loads(document.read_text()) == json.loads(
        (ROOT / "examples/spec/fastapi.json").read_text()
    )
    imported = run("import-spec", str(document), "--origin", origin)
    summary = imported["report"]["summary"]
    assert summary == {"accepted": 2, "rejected": 1, "skipped": 0}
    assert any(op.get("operation") == "recent_exhibits" and op["status"] == "rejected"
               for op in imported["report"]["operations"])

    titles = {"en": ["River light", "Cloud study", "Summer"],
              "zh": ["江上微光", "云间习作", "盛夏"]}
    for language, entries in titles.items():
        for number, title in enumerate(entries, 1):
            info = call("exhibit_info", number=str(number), language=language)
            assert info == {
                "title": title, "gallery_level": str(number),
                "gallery_name": "East" if language == "en" else "东馆",
                "on_view": "false" if number == 3 else "true",
            }
    linked = run(
        "pipe", "exhibit_info.gallery_name", "find_label.term",
        '{"number":"3","language":"zh"}', "--allow-origin", origin,
        "--only", "exhibit_info", "--only", "find_label",
    )
    assert linked == {"name": "东馆", "level": "2"}

    # The expected rows are supplied by the reviewer, independent of the live route.
    expected = [{"work": name, "floor": index, "visible": index < 3}
                for index, name in enumerate(titles["en"], 1)]
    samples = [{"input": {"amount": str(n)}, "query": {"limit": str(n)},
                "output": expected[:n]} for n in (1, 3, 2)]
    sample_file.write_text(json.dumps({"version": 1, "examples": samples}))
    learned = run("learn-json", origin + "/recent", "--examples", str(sample_file),
                  "--name", "recent_exhibits", "--confirm-read")
    assert learned["heldOut"] == 1 and learned["training"] == 2
    value = call("recent_exhibits", amount="2")
    assert json.loads(value["rows"]) == expected[:2] and value["count"] == "2"
    assert all(value[key] == "" for key in expected[0])
    assert run("catalog")["providers"] == {"spec": 2, "json": 1}
    try:
        run("list")
    except RuntimeError as exc:
        assert "No tools authorized" in str(exc)
    else:
        raise AssertionError("The server opened with no granted origins")
    print(json.dumps({"document": summary, "documentedInputs": 6,
                      "joinedOperations": 2, "observedArray": "recent_exhibits",
                      "heldOutRows": 2, "toolsCalled": 3, "grantedByDefault": 0}))


def main():
    if not __debug__:
        raise RuntimeError("Enable assertions for this benchmark.")
    with socket.socket() as sock, tempfile.TemporaryDirectory(prefix="any2mcp-api-") as folder:
        sock.bind(("127.0.0.1", 0))
        origin = "http://127.0.0.1:" + str(sock.getsockname()[1])
        config = uvicorn.Config(app, host="127.0.0.1", access_log=False, log_level="warning")
        server = uvicorn.Server(config)
        thread = threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
        thread.start()
        try:
            deadline = time.monotonic() + 10
            while not server.started:
                if time.monotonic() > deadline or not thread.is_alive():
                    raise RuntimeError("FastAPI did not start")
                time.sleep(0.02)
            exercise(origin, Path(folder))
        finally:
            server.should_exit = True
            thread.join(timeout=10)
            if thread.is_alive():
                raise RuntimeError("FastAPI failed to shut down")


if __name__ == "__main__":
    main()
