"""
ClearFrame â€” local web back end
===============================
A small HTTP + SSE backend over run.py's pipeline:

  1. Serves the web app and its latest saved results.
  2. Runs the pipeline on /run and STREAMS its terminal output to the browser,
     line by line, then a structured summary and expandable category details.
  3. Generates alternate result views and streams country discussion rounds.

The front end lives entirely in ./static â€” no markup, CSS, or JS in this file.

Run:
    ./venv/bin/python app.py
    # then open http://localhost:8000

Only the Python standard library is used here, so there is nothing to install
beyond what run.py already needs. One run streams at a time (this is a local
debugging tool, not a multi-user server), guarded by a lock.
"""

import base64
import hmac
import json
import mimetypes
import os
import queue
import sys
import threading
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

import pandas as pd
from openai import OpenAI

from clearframe.memes import generate_meme_view, prepare_meme_input
from clearframe.comics import generate_comic_view
from clearframe.perspectives import generate_perspective_map
from clearframe.conversation import prepare_context, stream_round
from clearframe.prompts import CATEGORY_PLAIN_LABELS
from clearframe.report import REPORT_PATH, write_results_html
from run import run_clearframe_pipeline

# Bind config. Locally these default to localhost:8000. When hosted (e.g. on
# Render), set HOST=0.0.0.0 and the platform injects PORT, so the container
# accepts outside traffic.
HOST = os.environ.get("HOST", "127.0.0.1")
PORT = int(os.environ.get("PORT", "8000"))

# Optional shared-password gate. If CLEARFRAME_PASSWORD is set, every request
# must carry HTTP Basic Auth credentials whose password matches. This keeps a
# public URL from being an open door to your OpenAI spend. Unset = no auth
# (fine for purely local use). The username is not checked â€” any value works.
AUTH_PASSWORD = os.environ.get("CLEARFRAME_PASSWORD", "")

# Directory holding the front end (index.html, style.css, app.js).
STATIC_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "static")

# The latest successful Results-tab payload. This intentionally uses one fixed
# filename so a new run replaces the previous run instead of accumulating files.
RESULTS_JSON_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "results.json")
RESULTS_HTML_PATH = REPORT_PATH

# Only one pipeline run streams at a time. Redirecting sys.stdout is process
# global, so serialising runs keeps two concurrent runs from interleaving lines.
_run_lock = threading.Lock()


# â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
# STDOUT CAPTURE
# â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

class QueueWriter:
    """A stdout stand-in that pushes each completed line onto a queue."""

    def __init__(self, q: "queue.Queue[str]"):
        self.q = q
        self._buf = ""

    def write(self, s: str) -> int:
        self._buf += s
        while "\n" in self._buf:
            line, self._buf = self._buf.split("\n", 1)
            self.q.put(line)
        return len(s)

    def flush(self) -> None:
        if self._buf:
            self.q.put(self._buf)
            self._buf = ""


def _summarize_result(result: dict) -> dict:
    """Pull the user-facing, structured bits out of the pipeline result dict.

    Everything here is safe to show for validation: no raw category keys â€” just what print_user_results would show, as data.
    """
    synthesis = result.get("synthesis") or {}
    out = {
        "summary": (synthesis.get("summary") or "").strip(),
        "summary_supporting_articles": synthesis.get("summary_supporting_articles", []) or [],
        "structural_note": (synthesis.get("structural_note") or "").strip(),
        "stop_reason": str(result.get("stop_reason", "") or "").strip(),
        "categories": [],
        "analysis_articles": _analysis_articles(result),
    }

    categories = synthesis.get("categories") or {}
    if isinstance(categories, dict):
        for key, item in categories.items():
            if not isinstance(item, dict):
                continue
            out["categories"].append({
                "key": key,
                "label": CATEGORY_PLAIN_LABELS.get(key, key.replace("_", " ")),
                "paragraph": str(item.get("paragraph", "") or ""),
                "supporting_articles": item.get("supporting_articles", []) or [],
            })
    out["llm_analysis"] = _summarize_llm_analysis(result)
    return out


def _analysis_articles(result: dict) -> list[dict]:
    """Return the source and every comparison article sent to pair analysis."""
    articles: list[dict] = []
    seen: set[str] = set()

    source_url = str(result.get("source_url", "") or "").strip()
    if source_url:
        plan = result.get("plan") or {}
        source_country = str(plan.get("original_source_country", "") or "") if isinstance(plan, dict) else ""
        articles.append({
            "title": str(result.get("source_title", "") or "Your source article"),
            "outlet": "",
            "source_country": source_country,
            "url": source_url,
            "role": "source",
        })
        seen.add(source_url)

    pair_analyses = result.get("pair_analyses") or []
    if not isinstance(pair_analyses, list):
        return articles

    for pair in pair_analyses:
        if not isinstance(pair, dict):
            continue
        reference = pair.get("article_reference") or {}
        if not isinstance(reference, dict):
            continue
        url = str(reference.get("url", "") or "").strip()
        identity = url or "|".join([
            str(reference.get("title", "") or "").strip(),
            str(reference.get("outlet", "") or "").strip(),
        ])
        if not identity or identity in seen:
            continue
        seen.add(identity)
        articles.append({
            "title": str(reference.get("title", "") or "Untitled"),
            "outlet": str(reference.get("outlet", "") or ""),
            "source_country": str(reference.get("source_country", "") or ""),
            "url": url,
            "role": "comparison",
        })

    return articles


def _summarize_llm_analysis(result: dict) -> dict:
    """Structured LLM outputs for inspection. Raw article bodies are omitted."""
    synthesis = result.get("synthesis") or {}
    pair_analyses = result.get("pair_analyses") or []

    return {
        "source_extraction": result.get("source_analysis") or {},
        "pair_extractions": _strip_source_from_pair_extractions(pair_analyses),
        "category_synthesis": {
            "summary": (synthesis.get("summary") or "").strip(),
            "summary_supporting_articles": synthesis.get("summary_supporting_articles", []) or [],
            "categories": synthesis.get("categories") or {},
            "category_decisions": synthesis.get("category_decisions") or {},
        },
    }


def _write_results_json(result_summary: dict) -> None:
    """Refresh the JSON snapshot and standalone HTML from the same Results-tab data."""
    results_tab_data = {
        key: value
        for key, value in result_summary.items()
        if key != "llm_analysis"
    }
    with open(RESULTS_JSON_PATH, "w", encoding="utf-8") as results_file:
        json.dump(results_tab_data, results_file, ensure_ascii=False, indent=2)
        results_file.write("\n")
    write_results_html(results_tab_data, RESULTS_HTML_PATH)


def _strip_source_from_pair_extractions(pair_analyses) -> list[dict]:
    if not isinstance(pair_analyses, list):
        return []

    stripped: list[dict] = []
    for pair in pair_analyses:
        if not isinstance(pair, dict):
            continue
        category_answers = {}
        answers = pair.get("category_answers") or {}
        if isinstance(answers, dict):
            for category, answer in answers.items():
                if not isinstance(answer, dict):
                    continue
                cleaned = {
                    "comparison_article": answer.get("comparison_article", {}),
                    "meaningful_difference": answer.get("meaningful_difference", False),
                    "difference": answer.get("difference", ""),
                    "source_basis": answer.get("source_basis", []),
                    "comparison_basis": answer.get("comparison_basis", []),
                }
                category_answers[category] = cleaned

        stripped.append({
            "row_index": pair.get("row_index"),
            "article_reference": pair.get("article_reference") or {},
            "category_answers": category_answers,
        })
    return stripped


def stream_pipeline(url: str, api_key: str, sink: "queue.Queue[dict]") -> None:
    """Run the pipeline, forwarding every printed line to `sink` as an event.

    `api_key` is the caller's own OpenAI key â€” each visitor brings their own, so
    runs bill the visitor, not the host. It is passed straight to the pipeline
    and never stored or logged.

    Events pushed to the sink are dicts with a `type`:
      {"type": "line",   "text": str}     one line of terminal output
      {"type": "result", "data": dict}    structured summary for the Results tab
      {"type": "error",  "text": str}     the run raised
      {"type": "done"}                     stream complete
    """
    line_q: "queue.Queue[str]" = queue.Queue()
    holder: dict = {}

    def worker():
        writer = QueueWriter(line_q)
        old_stdout = sys.stdout
        sys.stdout = writer
        try:
            holder["result"] = run_clearframe_pipeline(source_url=url, api_key=api_key)
        except Exception as e:  # surfaced to the browser, not swallowed
            holder["error"] = f"{e.__class__.__name__}: {e}"
            holder["traceback"] = traceback.format_exc()
        finally:
            writer.flush()
            sys.stdout = old_stdout
            line_q.put(None)  # sentinel: worker finished

    t = threading.Thread(target=worker, daemon=True)
    t.start()

    while True:
        line = line_q.get()
        if line is None:
            break
        sink.put({"type": "line", "text": line})

    if "error" in holder:
        sink.put({"type": "line", "text": ""})
        sink.put({"type": "line", "text": "â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ PIPELINE ERROR â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€"})
        for tb_line in (holder.get("traceback", "")).splitlines():
            sink.put({"type": "line", "text": tb_line})
        sink.put({"type": "error", "text": holder["error"]})
    else:
        result_summary = _summarize_result(holder.get("result", {}))
        try:
            _write_results_json(result_summary)
        except OSError:
            sink.put({"type": "line", "text": "Could not save a local copy. Your results are still available in this page."})
        sink.put({"type": "result", "data": result_summary})

    sink.put({"type": "done"})


# â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
# HTTP HANDLER
# â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

class Handler(BaseHTTPRequestHandler):
    # Quieter logging â€” the pipeline's own output is what matters.
    def log_message(self, fmt, *args):
        pass

    def _authorized(self) -> bool:
        """True if auth is disabled or the request's Basic-Auth password matches."""
        if not AUTH_PASSWORD:
            return True
        header = self.headers.get("Authorization", "")
        if not header.startswith("Basic "):
            return False
        try:
            decoded = base64.b64decode(header[len("Basic "):]).decode("utf-8")
        except Exception:
            return False
        _, _, password = decoded.partition(":")
        return hmac.compare_digest(password, AUTH_PASSWORD)

    def _require_auth(self):
        """Send a 401 that makes the browser prompt for the shared password."""
        self.send_response(401)
        self.send_header("WWW-Authenticate", 'Basic realm="ClearFrame"')
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        if not self._authorized():
            self._require_auth()
            return
        parsed = urlparse(self.path)
        if parsed.path in {"/", "/results", "/results/"}:
            self._send_static("index.html")
        elif parsed.path == "/api/results":
            self._send_saved_results()
        elif parsed.path.startswith("/static/"):
            self._send_static(parsed.path[len("/static/"):])
        else:
            self.send_error(404, "Not found")

    def do_POST(self):
        if not self._authorized():
            self._require_auth()
            return
        parsed = urlparse(self.path)
        if parsed.path == "/run":
            self._handle_run(self._read_json_body())
        elif parsed.path in {"/memes", "/perspectives", "/conversation", "/comic"}:
            try:
                length = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                length = 0
            if length > 1_000_000:
                message = "This conversation is too large. Start a new conversation to continue." if parsed.path == "/conversation" else "This results file is too large to generate a view."
                self._send_json({"error": message}, 413)
            else:
                body = self._read_json_body()
                if parsed.path == "/conversation":
                    self._handle_conversation(body)
                elif parsed.path == "/perspectives":
                    self._handle_perspectives(body)
                elif parsed.path == "/comic":
                    self._handle_comic(body)
                else:
                    self._handle_memes(body)
        else:
            self.send_error(404, "Not found")

    def _read_json_body(self) -> dict:
        """Parse the request body as JSON, returning {} on any problem.

        The body carries the visitor's URL and their own OpenAI key. It goes in
        a POST body (not the URL query) precisely so the key never lands in
        access logs or browser history.
        """
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            return {}
        if length <= 0:
            return {}
        try:
            body = json.loads(self.rfile.read(length).decode("utf-8"))
            return body if isinstance(body, dict) else {}
        except Exception:
            return {}

    def _send_static(self, rel_path: str):
        """Serve a file from ./static, guarding against path traversal."""
        safe = os.path.normpath(rel_path).lstrip("/\\")
        full = os.path.join(STATIC_DIR, safe)
        if not full.startswith(STATIC_DIR) or not os.path.isfile(full):
            self.send_error(404, "Not found")
            return
        ctype = mimetypes.guess_type(full)[0] or "application/octet-stream"
        if ctype.startswith("text/"):
            ctype += "; charset=utf-8"
        with open(full, "rb") as f:
            data = f.read()
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _send_saved_results(self):
        """Restore the last comparison in the app without loading the HTML export."""
        status = 200
        try:
            with open(RESULTS_JSON_PATH, encoding="utf-8") as results_file:
                data = json.load(results_file)
        except FileNotFoundError:
            data = None
        except (OSError, ValueError):
            status = 503
            data = {"error": "Saved results are temporarily unavailable. Please reload to try again."}
        payload = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def _send_json(self, data, status=200):
        payload = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def _handle_memes(self, body):
        api_key = body.get("api_key")
        if not isinstance(api_key, str) or not api_key.strip():
            self._send_json({"error": "Enter your OpenAI key to make memes."}, 400)
            return
        data = body.get("results")
        try:
            prepared = prepare_meme_input(data)
            if not prepared["items"]:
                raise ValueError("This comparison has no summaries to turn into memes.")
        except ValueError as error:
            self._send_json({"error": str(error)}, 400)
            return
        try:
            with OpenAI(api_key=api_key.strip(), timeout=90, max_retries=0) as client:
                view = generate_meme_view(data, client)
        except Exception:
            # Upstream exceptions can contain credentials or request details.
            self._send_json({"error": "Could not make memes. Check your OpenAI key and account, then try again. Your full results are still available."}, 502)
            return
        self._send_json({"meme_view": view})

    def _handle_comic(self, body):
        api_key = body.get("api_key")
        if not isinstance(api_key, str) or not api_key.strip():
            self._send_json({"error": "Enter your OpenAI key to make a comic."}, 400)
            return
        try:
            with OpenAI(api_key=api_key.strip(), timeout=180, max_retries=0) as client:
                view = generate_comic_view(body.get("results") or {}, client)
        except Exception:
            self._send_json({"error": "Could not make the comic. Check your connection and OpenAI key, then try again."}, 502)
            return
        self._send_json({"comic_view": view})

    def _handle_perspectives(self, body):
        api_key = body.get("api_key")
        if not isinstance(api_key, str) or not api_key.strip():
            self._send_json({"error": "Enter your OpenAI key to make a perspective map."}, 400)
            return
        try:
            with OpenAI(api_key=api_key.strip(), timeout=90, max_retries=0) as client:
                perspective_map = generate_perspective_map(body.get("results") or {}, client)
        except Exception:
            self._send_json({"error": "Could not make the perspective map. Check your connection and OpenAI key, then try again. Your full results are still available."}, 502)
            return
        self._send_json({"perspective_map": perspective_map})

    def _handle_conversation(self, body):
        api_key = body.get("api_key")
        if not isinstance(api_key, str) or not api_key.strip():
            self._send_json({"error": "Enter your OpenAI key to join the conversation."}, 400)
            return
        question, rounds = body.get("question"), body.get("rounds", [])
        if not isinstance(question, str) or not question.strip() or len(question) > 10000:
            self._send_json({"error": "Enter a question of up to 10,000 characters."}, 400)
            return
        if not isinstance(rounds, list):
            self._send_json({"error": "This conversation could not be read. Start a new conversation."}, 400)
            return
        try:
            context, countries, references = prepare_context(body.get("results") or {})
        except (ValueError, TypeError, AttributeError, KeyError):
            self._send_json({"error": "These results do not contain readable country context for a conversation."}, 400)
            return
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Accel-Buffering", "no")
        self.send_header("Connection", "close")
        self.end_headers()
        self.close_connection = True
        events = None
        try:
            with OpenAI(api_key=api_key.strip(), timeout=45, max_retries=0) as client:
                events = stream_round(context, countries, references, question.strip(), rounds, client)
                for event in events:
                    self._sse(event)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass
        except Exception:
            try:
                self._sse({"type": "error", "text": "The conversation was interrupted. Completed replies are still available."})
            except OSError:
                pass
        finally:
            if events is not None:
                events.close()

    def _sse(self, event: dict):
        payload = f"data: {json.dumps(event)}\n\n".encode("utf-8")
        self.wfile.write(payload)
        self.wfile.flush()

    def _handle_run(self, body: dict):
        url = str(body.get("url", "")).strip()
        api_key = str(body.get("api_key", "")).strip()
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "keep-alive")
        self.end_headers()

        if not url:
            self._sse({"type": "error", "text": "No URL provided."})
            self._sse({"type": "done"})
            return

        if not api_key:
            self._sse({"type": "error",
                       "text": "No OpenAI API key provided. Enter your own key above to run."})
            self._sse({"type": "done"})
            return

        if not _run_lock.acquire(blocking=False):
            self._sse({"type": "error",
                       "text": "Another run is in progress. Wait for it to finish."})
            self._sse({"type": "done"})
            return

        sink: "queue.Queue[dict]" = queue.Queue()
        producer = threading.Thread(target=stream_pipeline, args=(url, api_key, sink), daemon=True)
        producer.start()
        try:
            while True:
                event = sink.get()
                try:
                    self._sse(event)
                except (BrokenPipeError, ConnectionResetError):
                    break  # browser navigated away / closed the tab
                if event.get("type") == "done":
                    break
        finally:
            _run_lock.release()


def main():
    ThreadingHTTPServer.allow_reuse_address = True  # avoid stale-socket errors on restart
    try:
        server = ThreadingHTTPServer((HOST, PORT), Handler)
    except OSError as e:
        if e.errno == 48:  # EADDRINUSE
            print(f"Port {PORT} is already in use â€” ClearFrame is probably already running.")
            print(f"  â€¢ Just open http://{HOST}:{PORT} in your browser, or")
            print(f"  â€¢ Free the port with:  lsof -ti :{PORT} | xargs kill -9")
            return
        raise
    print(f"ClearFrame UI running at http://{HOST}:{PORT}")
    print("Press Ctrl+C to stop.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down.")
        server.shutdown()


if __name__ == "__main__":
    main()

