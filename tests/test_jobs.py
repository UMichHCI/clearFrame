import base64
import json
import os
import queue
import threading
import time
import unittest
from types import SimpleNamespace
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import app
import run
from clearframe.jobs import RequestError, Service, article_input
from clearframe.storage import AWSStore, LocalStore


ARTICLE = {"url": "https://example.org/news", "title": "Story", "text": "Private story. " * 30,
           "published": "2026-04-01T12:00:00Z"}
REPORT = {
    "summary": "The detailed report.", "quick_summary": "Short version.",
    "categories": [{"label": "Responsibility", "paragraph": "The U.S. Navy is named. More.",
                    "sentences": [{"parts": [{"text": "The U.S. Navy is named."}]}]}],
    "analysis_articles": [{"role": "source", "source_country": "US"}],
}


def wait(service, owner, rid):
    for _ in range(200):
        job = service.get(owner, rid)
        if job["status"] != "running":
            return job
        time.sleep(.02)
    raise AssertionError("Job did not finish")


class JobTests(unittest.TestCase):
    def setUp(self):
        env = patch.dict(os.environ, CLEARFRAME_DAILY_RUNS="5", CLEARFRAME_DAILY_USD="0",
                         CLEARFRAME_PAUSED="0", CLEARFRAME_CONCURRENCY="3")
        env.start()
        self.addCleanup(env.stop)
        self.store = LocalStore(":memory:")
        self.addCleanup(self.store.db.close)
        self.service = Service(self.store)

    def test_auth_job_quick_full_and_cached_reuse(self):
        server = app.ThreadingHTTPServer(("127.0.0.1", 0), app.Handler)
        self.addCleanup(server.server_close)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)

        def call(path, body=None, password="first"):
            token = base64.b64encode(("reader:" + password).encode()).decode()
            request = Request(f"http://127.0.0.1:{server.server_port}" + path,
                              data=json.dumps(body).encode() if body else None,
                              headers={"Authorization": "Basic " + token, "Content-Type": "application/json"})
            with urlopen(request) as response:
                return json.load(response)

        with patch("app.service", return_value=self.service), patch("app.AUTH_PASSWORD", "first"), \
                patch.dict(os.environ, OPENAI_API_KEY="server-key", CLEARFRAME_INVITES="second"), \
                patch("app.analyze", return_value={**REPORT, "llm_analysis": "private"}) as pipeline:
            rid = call("/api/analyze", ARTICLE)["job_id"]
            for _ in range(100):
                if call("/api/jobs/" + rid)["status"] == "complete":
                    break
                time.sleep(.02)
            path = "/api/reports/" + rid
            quick = call(path + "/quick")
            self.assertEqual(quick["summary"], "Short version.")
            self.assertNotIn("categories", quick)
            self.assertEqual(call(path), {**REPORT, "report_id": rid})
            self.assertEqual(call("/api/analyze", ARTICLE)["job_id"], rid)
            pipeline.assert_called_once()
            with self.assertRaises(HTTPError) as error:
                call(path, password="second")
            self.assertEqual(error.exception.code, 404)
            with self.assertRaises(HTTPError) as error:
                call("/api/analyze", {**ARTICLE, "api_key": "ignored"})
            self.assertEqual(error.exception.code, 400)

    def test_delete_requires_confirmation_and_scopes_to_authenticated_reader(self):
        server = app.ThreadingHTTPServer(("127.0.0.1", 0), app.Handler)
        self.addCleanup(server.server_close)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        url = f"http://127.0.0.1:{server.server_port}"

        def call(path, password, data=None):
            token = base64.b64encode(("reader:" + password).encode()).decode()
            request = Request(url + path, data=json.dumps(data).encode() if data is not None else None,
                              headers={"Authorization": "Basic " + token, "Content-Type": "application/json"})
            with urlopen(request) as response:
                return json.load(response)

        with patch("app.AUTH_PASSWORD", "first"), patch("app.service", return_value=self.service), \
                patch.dict(os.environ, OPENAI_API_KEY="test", CLEARFRAME_INVITES="second"), \
                patch("app.analyze", side_effect=lambda *args: REPORT.copy()):
            ids = [call("/api/analyze", password, ARTICLE)["job_id"] for password in ("first", "second")]
            for password, rid in zip(("first", "second"), ids):
                for _ in range(100):
                    if call("/api/jobs/" + rid, password)["status"] == "complete":
                        break
                    time.sleep(.01)
            with patch.dict(os.environ, OPENAI_API_KEY=""):
                for password, body, code in (("first", {}, 400), ("first", {"confirm":"true"}, 400),
                                             ("unknown", {"confirm":True}, 401)):
                    with self.assertRaises(HTTPError) as err:
                        call("/api/reports/delete", password, body)
                    self.assertEqual(err.exception.code, code)
                self.assertEqual(call("/api/reports/delete", "first", {"confirm":True}), {"deleted":1})
                self.assertEqual(call("/api/reports/delete", "first", {"confirm":True}), {"deleted":0})
            with self.assertRaises(HTTPError) as err:
                call("/api/reports/" + ids[0], "first")
            self.assertEqual(err.exception.code, 404)
            self.assertEqual(call("/api/reports/" + ids[1], "second")["summary"], REPORT["summary"])
            self.assertIsNone(self.store.get("files", ids[0]))
            new_id = call("/api/analyze", "first", ARTICLE)["job_id"]
            self.assertNotEqual(new_id, ids[0])
            for _ in range(100):
                if call("/api/jobs/" + new_id, "first")["status"] == "complete":
                    break
                time.sleep(.01)

    def test_delete_during_generation_does_not_recreate_files(self):
        release = threading.Event()
        def generate(*args):
            release.wait(5)
            return {"view": True}
        svc = Service(self.store, {"comic_view": generate})
        self.addCleanup(svc.view_pool.shutdown)
        self.addCleanup(release.set)
        svc.reserve("alice", "analyses")
        with self.assertRaises(RequestError) as err:
            svc.delete_reports("alice")
        self.assertEqual(err.exception.status, 409)
        svc.release("alice")
        ids = []
        for title in ("first", "second"):
            rid = svc.submit("alice", {"url":title}, lambda *args: REPORT.copy())
            ids.append(rid)
            self.assertEqual(wait(svc, "alice", rid)["pending_views"], ["comic_view"])
        self.assertEqual(svc.delete_reports("alice"), 2)
        release.set()
        for _ in range(200):
            if not svc.pending:
                break
            time.sleep(.01)
        self.assertFalse(svc.pending)
        for rid in ids:
            self.assertIsNone(self.store.get("files", rid))
            self.assertIsNone(self.store.get("reports", rid))
        self.assertEqual(svc._usage("alice")[1]["analyses"], 3)

    def test_web_run_uses_server_key_and_returns_private_link(self):
        server = app.ThreadingHTTPServer(("127.0.0.1", 0), app.Handler)
        self.addCleanup(server.server_close)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        request = Request(f"http://127.0.0.1:{server.server_port}/run",
                          data=json.dumps({"url": ARTICLE["url"]}).encode(),
                          headers={"Content-Type": "application/json"})
        raw = {"source_url": ARTICLE["url"], "synthesis": {"summary": "Summary", "quick_summary": "Short"}}
        with patch("app.AUTH_PASSWORD", ""), patch("app.HOST", "127.0.0.1"), \
                patch("app.service", return_value=self.service), patch("clearframe.jobs.validate_public_url"), \
                patch.dict(os.environ, OPENAI_API_KEY="server-key"), patch("app.OpenAI") as client, \
                patch("app.run_clearframe_pipeline", return_value=raw):
            with urlopen(request) as response:
                stream = response.read().decode()
        client.assert_called_once_with(api_key="server-key")
        self.assertNotIn("server-key", stream)
        frames = [json.loads(line[6:]) for line in stream.splitlines() if line.startswith("data: ")]
        self.assertEqual([f["type"] for f in frames], ["result", "done"])
        rid = frames[0]["data"]["report_id"]
        self.assertEqual(self.service.get("local", rid)["quick"]["summary"], "Short")

    def test_extension_skips_download_and_preserves_metadata(self):
        article = article_input(ARTICLE, True)["article"]
        with patch("run.get_article_text") as fetch, patch("run.make_query_plan", side_effect=ValueError()) as plan:
            run.run_clearframe_pipeline(ARTICLE["url"], client=object(), article=article, progress=lambda line: None)
        fetch.assert_not_called()
        self.assertEqual(plan.call_args.args[0], ARTICLE["text"].strip())
        self.assertEqual(plan.call_args.kwargs["publication_date"].month, 4)

    def test_text_is_available_during_parallel_generation_and_reopens_without_new_calls(self):
        started = queue.Queue()
        release = threading.Event()
        def generate(name):
            def build(data, meter):
                started.put(name)
                if not release.wait(5) or name == "comic_view":
                    raise ValueError()
                return {"name": name}
            return build

        keys = {"perspective_map", "comic_view", "meme_view"}
        svc = Service(self.store, {key: generate(key) for key in keys})
        self.addCleanup(svc.view_pool.shutdown)
        self.addCleanup(release.set)
        events = queue.Queue()
        def pipeline(article, progress, meter):
            progress("[2/9] Identify the story")
            progress("Private story text")
            return REPORT.copy()
        rid = svc.submit("alice", ARTICLE, pipeline, events)
        self.assertEqual(events.get(timeout=2)["type"], "line")
        result = events.get(timeout=2)["data"]
        self.assertEqual(set(result["pending_views"]), keys)
        self.assertEqual({started.get(timeout=2) for _ in keys}, keys)
        self.assertEqual(svc.get("alice", rid)["lines"], ["[2/9] Identify the story"])
        self.assertEqual(svc.get("alice", rid)["status"], "complete")
        self.assertEqual(svc.report(rid)["summary"], REPORT["summary"])
        self.assertEqual(svc.submit("alice", ARTICLE, pipeline), rid)
        release.set()
        for _ in range(200):
            if not svc.get("alice", rid)["pending_views"]:
                break
            time.sleep(.01)
        saved = svc.report(rid)
        self.assertNotIn("pending_views", saved)
        self.assertNotIn("comic_view", saved)
        for key in ("perspective_map", "meme_view"):
            self.assertEqual(saved[key], {"name": key})
        self.assertEqual(svc.submit("alice", ARTICLE, pipeline), rid)
        self.assertTrue(started.empty())

    def test_limits_spend_and_expiry(self):
        svc = self.service
        svc.limit = 1
        svc.reserve("a", "analyses")
        with self.assertRaises(RequestError):
            svc.reserve("a", "extras")
        svc.release("a")
        with self.assertRaises(RequestError):
            svc.reserve("a", "analyses")
        svc.rates, svc.budget = [2, 10], 100
        svc.meter("a")(SimpleNamespace(prompt_tokens=20, completion_tokens=6))
        with self.assertRaises(RequestError):
            svc.reserve("b", "analyses")
        self.store.put("reports", "old", {"expires_at": 1, "owner": "a"})
        with self.assertRaises(RequestError):
            svc.get("a", "old")

    def test_failure_hides_exceptions_and_releases_capacity(self):
        def fail(*args):
            raise RuntimeError("secret")
        rid = self.service.submit("a", {"url": "test"}, fail)
        result = wait(self.service, "a", rid)
        self.assertEqual(result["status"], "failed")
        self.assertNotIn("secret", str(result))
        self.assertNotIn("a", self.service.active)

    def test_aws_roundtrip(self):
        import boto3
        from moto import mock_aws
        with mock_aws(), patch.dict(os.environ, AWS_DEFAULT_REGION="us-east-1",
                                     CLEARFRAME_REPORTS_TABLE="Reports", CLEARFRAME_USAGE_TABLE="Usage",
                                     CLEARFRAME_BUCKET="clearframe-test-bucket"):
            db = boto3.client("dynamodb")
            for name in ("Reports", "Usage"):
                db.create_table(TableName=name, BillingMode="PAY_PER_REQUEST",
                                AttributeDefinitions=[{"AttributeName": "id", "AttributeType": "S"}],
                                KeySchema=[{"AttributeName": "id", "KeyType": "HASH"}])
            aws = AWSStore()
            aws.s3.create_bucket(Bucket=aws.bucket)
            svc = Service(aws)
            report = {**REPORT, "structural_note": "x" * 500000}
            rid = svc.submit("owner", article_input(ARTICLE, True), lambda *args: report.copy())
            job = wait(svc, "owner", rid)
            self.assertEqual(job["quick"]["countries"], 1)
            self.assertEqual(aws.load(rid)["structural_note"], report["structural_note"])
            self.assertEqual(svc._usage("owner")[1]["analyses"], 1)
            self.assertNotIn("Private story", str(job))
            other = svc.submit("other", ARTICLE, lambda *args: REPORT.copy())
            wait(svc, "other", other)
            self.assertEqual(svc.delete_reports("owner"), 1)
            self.assertIsNone(aws.get("reports", rid))
            self.assertIsNone(aws.get("reports", "cache:" + job["article_hash"]))
            self.assertEqual(svc._usage("owner")[1]["analyses"], 1)
            self.assertEqual(aws.load(other)["summary"], REPORT["summary"])
            objects = aws.s3.list_objects_v2(Bucket=aws.bucket)["Contents"]
            self.assertEqual([obj["Key"] for obj in objects], [f"reports/{other}.json"])
