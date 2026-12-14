import io
import threading
import unittest
from contextlib import redirect_stdout
from unittest.mock import Mock, patch

import pandas as pd
import requests

from clearframe import stage6_fulltext as fetch


class CandidateDownloadTests(unittest.TestCase):
    def test_limits_and_local_first_order(self):
        self.assertEqual((fetch.MAX_DOWNLOADS, fetch.MAX_PER_DOMAIN), (100, 2))
        domains = ["a.org", "www.a.org", "a.org", "b.org", "c.org"]
        frame = pd.DataFrame({
            "url": [f"https://{host}/{i}" for i, host in enumerate(domains)],
            "domain": domains,
            "sourcecountry": ["UK", "US", "US", "UK", "UK"],
        })
        first = []
        lock = threading.Lock()
        ready = threading.Event()

        def download(url, **kwargs):
            with lock:
                first.append(int(url[-1]))
                if len(first) == 3:
                    ready.set()
            if not ready.wait(5):
                raise TimeoutError("Independent downloads did not overlap")
            return url, None, ""

        output = io.StringIO()
        with patch.object(fetch, "MAX_DOWNLOADS", 3), patch.object(
            fetch, "get_article_text", side_effect=download
        ), redirect_stdout(output):
            result = fetch.fetch_candidate_texts(frame, list(range(5)), "US")
        self.assertCountEqual(first[:3], [1, 2, 3])
        self.assertEqual(result.row_index.tolist(), [1, 2, 0, 3, 4])
        self.assertEqual(result.article_text.tolist(), result.url.tolist())
        self.assertEqual(output.getvalue(), "")

    def test_one_warning_per_failure_and_no_success_logs(self):
        urls = ["https://example.org/" + path for path in ("ok", "empty", "timeout")]
        frame = pd.DataFrame({"url": urls})

        def request(url, **kwargs):
            if url == urls[2]:
                raise requests.Timeout("timed out")
            return Mock(text=url)

        output = io.StringIO()
        with patch("clearframe.stage1_fetch.validate_public_url"), patch("clearframe.stage1_fetch.requests.get", side_effect=request), patch(
            "clearframe.stage1_fetch.trafilatura.extract",
            side_effect=lambda html, **kw: "body" if html == urls[0] else " ",
        ), redirect_stdout(output):
            result = fetch.fetch_candidate_texts(frame, [0, 1, 2], "US")
        self.assertEqual(result.row_index.tolist(), [0])
        log = output.getvalue()
        self.assertEqual(len(log.splitlines()), 2)
        self.assertNotIn(urls[0], log)
        for url in urls[1:]:
            self.assertEqual(log.count(url), 1)
