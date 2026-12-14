"""Run jobs on one web service instance, with isolated progress and daily usage."""
import hashlib
import json
import math
import os
import re
import secrets
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from urllib.parse import urlsplit

from .storage import make_store
from .stage1_fetch import validate_public_url


class RequestError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def article_input(body, require_text):
    url = body.get("url")
    try:
        parsed = urlsplit(url if isinstance(url, str) else "")
        if (parsed.scheme not in ("https", "http") or not parsed.hostname or parsed.username is not None
                or parsed.port not in (None, 80, 443) or len(url) > 4096 or "\\" in url):
            raise ValueError()
        if not require_text:
            validate_public_url(url)
    except (ValueError, OSError, UnicodeError):
        raise RequestError("Enter a valid public article URL.") from None
    if not require_text:
        return {"url": url}
    text, title = body.get("text"), body.get("title", "")
    if not isinstance(text, str) or not 200 <= len(text.strip()) <= 100000:
        raise RequestError("Could not read a complete article. Open the full story and retry.")
    if not isinstance(title, str) or len(title) > 500:
        raise RequestError("Invalid article title.")
    date = body.get("published")
    if date:
        try:
            date = datetime.fromisoformat(date)
            date = date.astimezone(timezone.utc) if date.tzinfo else date.replace(tzinfo=timezone.utc)
        except (TypeError, ValueError):
            raise RequestError("Invalid publication date.") from None
    return {"url": url, "article": (text.strip()[:8000], date or None, title.strip())}


def quick_view(data):
    articles = data.get("analysis_articles", [])
    return {"summary": data.get("quick_summary") or data.get("summary", ""),
            "stop_reason": data.get("stop_reason", ""),
            "articles": sum(a.get("role") != "source" for a in articles),
            "countries": len({a.get("source_country") for a in articles if a.get("source_country")})}


class Service:
    def __init__(self, store=None, generators=None):
        self.store = store or make_store()
        self.lock = threading.RLock()
        self.active = set()
        self.progress = {}
        self.pending = {}
        self.generators = generators or {}
        self.limit = int(os.getenv("CLEARFRAME_DAILY_RUNS", "5"))
        self.parallel = int(os.getenv("CLEARFRAME_CONCURRENCY", "3"))
        self.view_pool = ThreadPoolExecutor(max_workers=max(1, self.parallel * len(self.generators)))
        self.budget = int(float(os.getenv("CLEARFRAME_DAILY_USD", "0")) * 1_000_000)
        self.rates = [float(os.getenv("CLEARFRAME_" + kind + "_PER_MILLION", "0"))
                      for kind in ("INPUT", "OUTPUT")]
        if not all(math.isfinite(rate) and rate >= 0 for rate in self.rates) or self.budget < 0:
            raise ValueError("Token prices and spending threshold must be finite and nonnegative.")
        if self.budget and min(self.rates) <= 0:
            raise ValueError("Configure both token prices for dollar limits.")

    def get(self, owner, rid):
        with self.lock:
            job = self.store.get("reports", rid)
            if not job or job.get("owner") != owner:
                raise RequestError("Report unavailable or expired.", 404)
            if rid in self.progress:
                # Do not advertise completion until the worker has released its slot.
                progress = self.progress[rid]
                job.update(status="running", step=progress["step"], lines=progress["lines"].copy())
            elif job["status"] == "running":
                job["status"] = "failed"
            job["pending_views"] = sorted(self.pending.get(rid, ()))
            return job

    def report(self, rid):
        # Snapshot before loading. A concurrent save can only make this list shorter.
        with self.lock:
            pending = sorted(self.pending.get(rid, ()))
        data = self.store.load(rid)
        if pending:
            data["pending_views"] = pending
        return data

    def _usage(self, owner):
        day = datetime.now(timezone.utc).date().isoformat()
        key = day + ":" + owner
        return key, self.store.get("usage", key) or {
            "expires_at": int(time.time()) + 31 * 86400, "analyses": 0, "extras": 0,
            "input_tokens": 0, "output_tokens": 0, "cost_micros": 0}

    def check_budget(self):
        if os.getenv("CLEARFRAME_PAUSED") == "1":
            raise RequestError("Generation is paused.", 503)
        if self.budget and self._usage("total")[1]["cost_micros"] >= self.budget:
            raise RequestError("Daily spending threshold reached.", 429)

    def meter(self, owner):
        def record(usage=None):
            with self.lock:
                if usage is None:
                    self.check_budget()
                    return
                inputs, outputs = usage.prompt_tokens, usage.completion_tokens
                cost = math.ceil(inputs * self.rates[0] + outputs * self.rates[1])
                for account in ("total", owner):
                    key, row = self._usage(account)
                    row["input_tokens"] += inputs
                    row["output_tokens"] += outputs
                    row["cost_micros"] += cost
                    self.store.put("usage", key, row)
        return record

    def reserve(self, owner, kind):
        with self.lock:
            self.check_budget()
            if owner in self.active or len(self.active) >= self.parallel:
                raise RequestError("Another request is running. Try again shortly.", 429)
            key, row = self._usage(owner)
            if row[kind] >= (self.limit if kind == "analyses" else self.limit * 3):
                raise RequestError("Daily request limit reached. Try again tomorrow.", 429)
            row[kind] += 1
            self.store.put("usage", key, row)
            self.active.add(owner)

    def release(self, owner):
        with self.lock:
            self.active.discard(owner)

    def delete_reports(self, owner):
        with self.lock:
            if owner in self.active:
                raise RequestError("Wait for your current request to finish, then try again.", 409)
            return len(self.store.delete_reports(owner))

    def submit(self, owner, article, pipeline, events=None):
        digest = hashlib.sha256(json.dumps([owner, article], default=str).encode()).hexdigest()
        with self.lock:
            cached = self.store.get("reports", "cache:" + digest)
            if cached:
                previous = self.get(owner, cached["rid"])
                if previous["status"] == "complete":
                    if events:
                        events.put({"type": "result", "data": self.report(cached["rid"])})
                    return cached["rid"]
            rid = secrets.token_hex(24)
            self.reserve(owner, "analyses")
            now = int(time.time())
            job = {"owner": owner, "created_at": now, "expires_at": now + 30 * 86400,
                   "status": "running", "article_hash": digest, "url": article["url"]}
            self.progress[rid] = {"step": 1, "lines": []}
            try:
                self.store.put("reports", rid, job)
                threading.Thread(target=self._run, args=(rid, job, article, pipeline, events), daemon=True).start()
            except Exception:
                self.progress.pop(rid)
                self.release(owner)
                raise
            return rid

    def _run(self, rid, job, article, pipeline, events):
        def progress(line):
            stage = re.match(r"\s*\[([1-9])/9\]", line)
            if not stage and not re.match(
                r"\s*(Extracted \d+ characters|Metadata deduplication kept \d+/\d+|GDELT returned \d+ articles"
                r"|Removed \d+ near-duplicate|\d+/\d+ candidate\(s\) passed|Selected \d+/\d+ relevant"
                r"|Produced \d+ category paragraph)", line
            ):
                return
            line = line.strip()
            with self.lock:
                if stage:
                    self.progress[rid]["step"] = int(stage[1])
                self.progress[rid]["lines"].append(line)
            if events:
                events.put({"type": "line", "text": line})

        views = {}
        try:
            data = pipeline(article, progress, self.meter(job["owner"]))
            data.pop("llm_analysis", None)
            data["report_id"] = rid
            self.store.save(rid, data, job["expires_at"])
            job.update(status="complete", quick=quick_view(data), lines=self.progress[rid]["lines"])
            self.store.put("reports", rid, job)
        except Exception:
            event = {"type": "error", "text": "Analysis failed. Check the article and service configuration."}
            try:
                self.store.put("reports", rid, {**job, "status": "failed"})
            except Exception:
                print("ClearFrame could not record the failed job.")
        else:
            event = {"type": "result", "data": data}
            if data.get("summary") and not data.get("stop_reason"):
                if self.generators:
                    views = self.generators
                    with self.lock:
                        self.pending[rid] = set(views)
                    event["data"] = {**data, "pending_views": sorted(views)}
                try:
                    self.store.put("reports", "cache:" + job["article_hash"],
                                   {"rid": rid, "expires_at": int(time.time()) + 3600})
                except Exception:
                    # An optional cache write must never invalidate a saved report.
                    print("ClearFrame could not cache the completed comparison.")
        finally:
            with self.lock:
                self.progress.pop(rid)
                self.release(job["owner"])
        if events:
            events.put(event)
        if views:
            self._generate_views(rid, job, data, views)

    def _generate_views(self, rid, job, data, views):
        # Keep the text available immediately. Only this coordinator writes the
        # combined report, so a later completion cannot overwrite a sibling.
        saved = data
        try:
            futures = {self.view_pool.submit(generate, data, self.meter(job["owner"])): name
                       for name, generate in views.items()}
            for future in as_completed(futures):
                name = futures[future]
                try:
                    updated = {**saved, name: future.result()}
                    # A reader can clear their history while these calls are in flight.
                    with self.lock:
                        if not self.store.get("reports", rid):
                            return
                        self.store.save(rid, updated, job["expires_at"])
                        saved = updated
                except Exception:
                    print(f"ClearFrame could not prepare {name}. Manual generation is available.")
                finally:
                    with self.lock:
                        self.pending[rid].discard(name)
        finally:
            with self.lock:
                self.pending.pop(rid, None)
