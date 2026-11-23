import json
import unittest
from threading import Barrier
from unittest.mock import patch

from clearframe.perspectives import CATEGORY_QUESTIONS, generate_perspective_map


def results(category_keys):
    articles = [
        {"url": "https://example.com/source", "role": "source", "source_country": "United States"},
        {"url": "https://example.com/france", "role": "comparison", "source_country": "France"},
        {"url": "https://example.com/germany", "role": "comparison", "source_country": "Germany"},
        {"url": "https://example.com/france-second", "role": "comparison", "source_country": "France"},
    ]
    return {
        "summary": "The stories disagree about who should have acted.",
        "analysis_articles": articles,
        "categories": [
            {"key": key, "paragraph": "The articles attribute responsibility differently.", "supporting_articles": articles[:3]}
            for key in category_keys
        ],
        "llm_analysis": {
            "pair_extractions": [{
                "article_reference": articles[1],
                "category_answers": {key: {"difference": key} for key in category_keys},
            }],
        },
    }


def model_response():
    return {
        "question": "Who should have acted to prevent the closure?",
        "turns": [
            {"speaker_id": "source", "text": "We hold the port authority responsible for the closure.",
             "article_ids": ["article-1"], "reply_to": None, "relation": None, "comparison": ""},
            {"speaker_id": "country-1", "text": "We agree it ordered the closure, but blame the companies for ignoring warnings.",
             "article_ids": ["article-2"], "reply_to": 1, "relation": "contrast", "comparison": "Who caused the closure"},
            {"speaker_id": "country-2", "text": "We agree the warnings matter. Who could still let the ships sail?",
             "article_ids": ["article-3"], "reply_to": 2, "relation": "reply", "comparison": ""},
            {"speaker_id": "source", "text": "We still hold the authority responsible, especially once it knew about the warnings.",
             "article_ids": ["article-1"], "reply_to": 3, "relation": "reply", "comparison": ""},
        ],
    }


class MapConversationTests(unittest.TestCase):
    def test_all_questions_start_together_and_share_the_article_roster(self):
        barrier = Barrier(1 + len(CATEGORY_QUESTIONS), timeout=5)
        seen = {}

        def generate(_client, *, user, **_options):
            payload = json.loads(user)
            seen[payload["topic"]["id"]] = payload
            barrier.wait()
            return json.dumps(model_response())

        with patch("clearframe.perspectives.api_chat", side_effect=generate):
            view = generate_perspective_map(results(CATEGORY_QUESTIONS), object())

        self.assertEqual(view["version"], 3)
        self.assertEqual(len(seen), 7)
        self.assertEqual([speaker["country"] for speaker in view["speakers"]], ["United States", "France", "Germany"])
        self.assertEqual(view["speakers"][1]["article_ids"], ["article-2", "article-4"])
        self.assertEqual([question["question"] for question in view["questions"]],
                         [model_response()["question"], *CATEGORY_QUESTIONS.values()])
        self.assertEqual(len(seen["overview"]["findings"]), 6)
        self.assertEqual(set(seen["finding-2"]["pair_evidence"][0]["category_answers"]), {"agency_attribution"})
        for question in view["questions"]:
            self.assertEqual([turn["speaker_id"] for turn in question["turns"]],
                             ["source", "country-1", "country-2", "source"])
            self.assertEqual([turn["reply_to"] for turn in question["turns"]], [None, 1, 2, 3])

    def test_failed_request_can_be_retried_without_regenerating_the_others(self):
        data = results(["agency_attribution"])

        def fail_category(_client, *, user, **_options):
            if json.loads(user)["topic"]["id"] == "finding-1":
                raise RuntimeError("The model did not return a conversation")
            return json.dumps(model_response())

        with patch("clearframe.perspectives.api_chat", side_effect=fail_category):
            view = generate_perspective_map(data, object())
        self.assertEqual(len(view["questions"][0]["turns"]), 4)
        self.assertEqual(view["questions"][1], {"id": "finding-1", "question": "Who gets blamed?", "turns": []})

        with patch("clearframe.perspectives.api_chat", return_value=json.dumps(model_response())) as api:
            retried = generate_perspective_map(data, object(), ["finding-1"])
        api.assert_called_once()
        self.assertEqual(retried["questions"][0]["id"], "finding-1")
        self.assertEqual(len(retried["questions"][0]["turns"]), 4)
        self.assertEqual(retried["article_references"], view["article_references"])

    def test_model_wording_is_displayed_and_replies_can_skip_turns(self):
        draft = model_response()
        draft["turns"][0]["text"] = "The port authority is responsible for the closure."
        draft["turns"][1]["text"] = "We describe the geopolitical dispute over the closure."
        draft["turns"][2]["text"] = (
            "We agree the warning gave the office enough time to tell each ship owner to wait for a new safety check."
        )
        draft["turns"][2]["reply_to"] = 1
        draft["turns"][3]["reply_to"] = 2
        with patch("clearframe.perspectives.api_chat", return_value=json.dumps(draft)) as api:
            view = generate_perspective_map(results([]), object())
        api.assert_called_once()
        self.assertEqual(api.call_args.kwargs["model"], "gpt-6.1-sol")
        self.assertEqual(view["questions"][0]["turns"], draft["turns"])

    def test_bad_citations_and_reply_metadata_keep_the_turn_text(self):
        draft = model_response()
        draft["turns"][1]["article_ids"] = ["article-1", "article-2"]
        draft["turns"][1]["reply_to"] = 4
        draft["turns"].pop(2)
        draft["turns"][2]["reply_to"] = 2
        with patch("clearframe.perspectives.api_chat", return_value=json.dumps(draft)):
            view = generate_perspective_map(results([]), object())
        turns = view["questions"][0]["turns"]
        self.assertEqual([turn["text"] for turn in turns], [turn["text"] for turn in draft["turns"]])
        self.assertEqual(turns[1]["article_ids"], ["article-2"])
        self.assertIsNone(turns[1]["reply_to"])
        self.assertEqual(turns[2]["reply_to"], 2)

    def test_annotations_attach_to_the_spoken_lines_by_turn_number(self):
        expected = model_response()
        expected["turns"][2]["reply_to"] = 1
        expected["turns"][3]["reply_to"] = 2
        scene = {
            "question": expected["question"],
            "turns": [{key: turn[key] for key in ("speaker_id", "text")} for turn in expected["turns"]],
            "annotations": [
                {"turn": number, **{key: turn[key] for key in ("article_ids", "reply_to", "relation", "comparison")}}
                for number, turn in reversed(list(enumerate(expected["turns"], 1)))
            ],
        }
        with patch("clearframe.perspectives.api_chat", return_value=json.dumps(scene)) as api:
            view = generate_perspective_map(results([]), object())
        api.assert_called_once()
        self.assertEqual(view["questions"][0]["turns"], expected["turns"])
