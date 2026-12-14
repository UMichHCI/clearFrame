import json
import unittest
from types import SimpleNamespace
from unittest.mock import Mock

from clearframe.comics import generate_comic_view
from clearframe.config import MODEL_FULL, REASONING_CAPACITY, REASONING_EFFORT, STANDARD_TIER


def reply(obj):
    message = SimpleNamespace(content=json.dumps(obj), refusal=None)
    return SimpleNamespace(choices=[SimpleNamespace(finish_reason="stop", message=message)])


class ComicTests(unittest.TestCase):
    def setUp(self):
        self.data = {"summary": "Shipping delays", "categories": [{"paragraph": "Prices rose."}],
                     "analysis_articles": [{"title": "Costs", "body": "private body"}]}
        ids = ["overview", "finding-1"]
        self.plan = {"tension": "Costs", "recurring_prop": "ship", "cast": [],
                     "beats": [{"scene": "Ship", "change": "Prices", "transition": "Market", "item_ids": ids}]}
        self.panel = {"characters": [], "caption": "Shipping delays", "prop": "ship", "prop_label": "",
                      "setting": "coast", "shot": "wide", "item_ids": ids}
        self.comic = {"title": "Costs", "pages": [{"title": "At sea", "panels": [self.panel]}]}
        self.client = Mock()

    def generate(self):
        self.client.chat.completions.create.side_effect = [reply(self.plan), reply(self.comic)]
        return generate_comic_view(self.data, self.client)

    def test_two_requests_share_evidence(self):
        self.assertEqual(self.generate(), self.comic)
        first, second = self.client.chat.completions.create.call_args_list
        for call, budget in [(first, 3000), (second, 12000)]:
            args = call.kwargs
            self.assertEqual(args["model"], MODEL_FULL)
            self.assertEqual(args["reasoning_effort"], REASONING_EFFORT)
            self.assertEqual(args["service_tier"], STANDARD_TIER)
            self.assertEqual(args["max_completion_tokens"], REASONING_CAPACITY + budget)
            self.assertTrue(args["response_format"]["json_schema"]["strict"])
            self.assertNotIn("private body", args["messages"][1]["content"])
        evidence = json.loads(first.kwargs["messages"][1]["content"])
        self.assertEqual(json.loads(second.kwargs["messages"][1]["content"]), {**evidence, "plan": self.plan})

    def test_incomplete_plan_stops_before_storyboard(self):
        self.plan["beats"][0]["item_ids"] = ["overview"]
        with self.assertRaisesRegex(ValueError, "complete comparison"):
            self.generate()
        self.assertEqual(self.client.chat.completions.create.call_count, 1)

    def test_missing_finding_in_comic(self):
        self.panel["item_ids"] = ["overview"]
        with self.assertRaisesRegex(ValueError, "complete comparison"):
            self.generate()

    def test_reader_rejected(self):
        self.panel["characters"] = [{"name": "READER", "pose": "think", "line": ""}]
        with self.assertRaisesRegex(ValueError, "guide character"):
            self.generate()
