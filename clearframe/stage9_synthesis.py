import json

from concurrent.futures import ThreadPoolExecutor, as_completed
import re

from openai import OpenAI

from .config import FAST_TIER, MODEL_FULL, STRUCTURAL_NOTE
from .llm import api_chat, extract_json
from .prompts import (
    CATEGORY_SYNTHESIS_GUIDES,
    CATEGORY_SYNTHESIS_SYSTEM,
    CHOMSKY_CATEGORIES,
    OVERALL_SUMMARY_SYSTEM,
)


CATEGORY_SYNTHESIS_MAX_WORKERS = 6


def synthesize_category_paragraphs(pair_analyses: list[dict], base_text: str,
                                   client: OpenAI, source_reference: dict | None = None) -> dict:
    """Synthesize every eligible category independently and record all decisions."""
    decisions = _empty_category_decisions("No meaningful pair evidence was found.")
    eligible = {
        category: _meaningful_extractions(pair_analyses, category)
        for category in CHOMSKY_CATEGORIES
    }
    eligible = {category: rows for category, rows in eligible.items() if rows}

    if eligible:
        label = "category" if len(eligible) == 1 else "categories"
        print(f"      Synthesizing {len(eligible)} eligible {label} independently...")
        worker_count = min(CATEGORY_SYNTHESIS_MAX_WORKERS, len(eligible))
        with ThreadPoolExecutor(max_workers=worker_count) as executor:
            futures = {
                executor.submit(
                    _synthesize_one_category, category, rows, base_text, client, source_reference
                ): category
                for category, rows in eligible.items()
            }
            for future in as_completed(futures):
                category = futures[future]
                try:
                    decisions[category] = future.result()
                except Exception as exc:
                    print(f"      [WARNING] {category} synthesis failed: {exc}")
                    decisions[category] = _excluded_decision(f"Synthesis failed: {exc}")

    cleaned_categories = {
        category: {
            "doctrinal_claim": decision["doctrinal_claim"],
            "paragraph": decision["paragraph"],
            "examples": decision["examples"],
            "supporting_articles": decision["supporting_articles"],
            **({"sentences": decision["sentences"]} if "sentences" in decision else {}),
        }
        for category, decision in decisions.items()
        if decision["include"]
    }
    overall = synthesize_overall_summary(cleaned_categories, client, source_reference)

    return {
        "summary": overall.get("summary", ""),
        "summary_supporting_articles": overall.get("supporting_articles", []),
        **({"quick_summary": overall["quick_summary"]} if overall.get("quick_summary") else {}),
        **({"summary_sentences": overall["sentences"]} if "sentences" in overall else {}),
        "categories": cleaned_categories,
        "category_decisions": decisions,
        "structural_note": STRUCTURAL_NOTE,
    }


def _meaningful_extractions(pair_analyses: list[dict], category: str) -> list[dict]:
    rows = []
    for pair in pair_analyses or []:
        if not isinstance(pair, dict):
            continue
        answers = pair.get("category_answers", {})
        answer = answers.get(category) if isinstance(answers, dict) else None
        if not isinstance(answer, dict) or not _as_bool(answer.get("meaningful_difference")):
            continue
        rows.append({
            "row_index": pair.get("row_index"),
            "article_reference": pair.get("article_reference", {}),
            "category_answer": answer,
        })
    return rows


def _synthesize_one_category(category: str, pair_extractions: list[dict],
                             base_text: str, client: OpenAI, source_reference: dict | None = None) -> dict:
    references = _unique_references([
        source_reference, *(pair.get("article_reference") for pair in pair_extractions),
    ])
    payload = json.dumps({
        "category": category,
        "base_article_excerpt": base_text[:3000],
        "meaningful_pair_extractions": pair_extractions,
        "article_references": references,
    }, ensure_ascii=False, default=str)
    raw = api_chat(
        client,
        system=(
            CATEGORY_SYNTHESIS_SYSTEM
            + f"\nFor the supplied category ({category}), the first sentence MUST explicitly "
            + "answer the category question as specified below:\n"
            + CATEGORY_SYNTHESIS_GUIDES[category]
        ),
        user=payload,
        max_tokens=2300,
        service_tier=FAST_TIER,
        model=MODEL_FULL,
        response_format={"type": "json_object"},
    )
    return _clean_category_decision(json.loads(extract_json(raw)), references)


def _unique_references(articles: list) -> list[dict]:
    references = {}
    for article in articles:
        url = article.get("url") if isinstance(article, dict) else None
        if isinstance(url, str) and url.strip():
            references.setdefault(url.strip(), article)
    return list(references.values())


def synthesize_overall_summary(
    categories: dict, client: OpenAI, source_reference: dict | None = None,
) -> dict:
    """Synthesize the assumptions and limits revealed across category findings."""
    if not categories:
        return {"summary": "", "supporting_articles": []}

    references = _unique_references([source_reference, *(
        article for category in categories.values() for article in category.get("supporting_articles", [])
    )])

    payload = json.dumps({
        "categories": categories,
        "article_references": references,
    }, ensure_ascii=False, default=str)
    try:
        raw = api_chat(
            client,
            system=OVERALL_SUMMARY_SYSTEM,
            user=payload,
            max_tokens=2500,
            service_tier=FAST_TIER,
            model=MODEL_FULL,
            response_format={"type": "json_object"},
        )
        parsed = json.loads(extract_json(raw))
        return _clean_overall_summary(parsed, references)
    except Exception as e:
        print(f"      [WARNING] Overall summary failed: {e}")
        return {"summary": "", "supporting_articles": []}


def _empty_category_decisions(reason: str) -> dict:
    return {category: _excluded_decision(reason) for category in CHOMSKY_CATEGORIES}


def _excluded_decision(reason: str) -> dict:
    return {
        "include": False,
        "doctrinal_claim": "",
        "paragraph": "",
        "examples": [],
        "supporting_articles": [],
        "exclusion_reason": reason,
    }


def _articles_for_ids(ids, references: list[dict]) -> list[dict]:
    if not isinstance(ids, list):
        return []
    return [references[index - 1] for index in ids if type(index) is int and 1 <= index <= len(references)]


def _clean_annotated_sentences(raw, references: list[dict], *, summary: bool = False) -> tuple[str, list, list]:
    if not isinstance(raw, list):
        return "", [], []

    def clean(text: str) -> str:
        text = _replace_outlets_with_countries(_reader_text(text), references)
        if summary:
            text = re.sub(r"[ \t]*\[\d+\]", "", text)
        return " ".join(text.split())

    sentences = []
    cited_articles = []
    for item in raw:
        if not isinstance(item, dict) or not isinstance(item.get("text"), str):
            continue
        text = clean(item["text"])
        if not text:
            continue
        spans = []
        mentions = item.get("mentions")
        for mention in mentions if isinstance(mentions, list) else []:
            if not isinstance(mention, dict) or not isinstance(mention.get("phrase"), str):
                continue
            exact_phrase = mention["phrase"].strip()
            if not exact_phrase or exact_phrase not in item["text"]:
                continue
            phrase = clean(exact_phrase)
            if not phrase:
                continue
            # Exact, unique matches keep a misplaced annotation from coloring the wrong passage.
            start = text.find(phrase)
            end = start + len(phrase)
            if start < 0 or text.find(phrase, start + 1) >= 0:
                continue
            if (start and text[start - 1].isalnum() and phrase[0].isalnum()) or (
                end < len(text) and text[end].isalnum() and phrase[-1].isalnum()
            ):
                continue
            articles = _unique_references(_articles_for_ids(mention.get("source_ids"), references))
            sources = [
                {"url": article["url"].strip(), "country": country.strip()}
                for article in articles if isinstance(country := article.get("source_country"), str) and country.strip()
            ]
            if sources:
                spans.append((start, end, sources, articles))

        parts = []
        offset = 0
        for start, end, sources, articles in sorted(spans, key=lambda span: (span[0], span[1])):
            if start < offset:
                continue
            if start > offset:
                parts.append({"text": text[offset:start]})
            parts.append({"text": text[start:end], "sources": sources})
            cited_articles.extend(articles)
            offset = end
        if offset < len(text):
            parts.append({"text": text[offset:]})
        sentences.append({"parts": parts})

    prose = " ".join("".join(part["text"] for part in sentence["parts"]) for sentence in sentences)
    return prose, sentences, _unique_references(cited_articles)


def _clean_category_decision(value: dict, references: list[dict] | None = None) -> dict:
    if not isinstance(value, dict) or not _as_bool(value.get("include")):
        reason = value.get("exclusion_reason", "") if isinstance(value, dict) else ""
        return _excluded_decision(
            str(reason).strip() or "The category did not meet the inclusion threshold."
        )

    references = references or []
    paragraph, sentences, cited_articles = _clean_annotated_sentences(value.get("sentences"), references)
    paragraph = paragraph or str(value.get("paragraph", "")).strip()
    if not paragraph:
        return _excluded_decision("The synthesis response did not contain a paragraph.")

    if sentences:
        articles = _unique_references(_articles_for_ids(value.get("supporting_source_ids"), references) + cited_articles)
        articles = [article for article in articles if article.get("role") != "source"]
    else:
        articles = value.get("supporting_articles", [])
        articles = [article for article in articles if isinstance(article, dict)] if isinstance(articles, list) else []
        paragraph = _replace_outlets_with_countries(_reader_text(paragraph), articles)

    examples = value.get("examples", [])
    if not isinstance(examples, list):
        examples = []
    examples = [
        _reader_text(str(example).strip())
        for example in examples
        if str(example).strip()
    ]

    claim = _reader_text(str(value.get("doctrinal_claim", "")).strip())
    return {
        "include": True,
        "doctrinal_claim": claim,
        "paragraph": paragraph,
        **({"sentences": sentences} if sentences else {}),
        "examples": [
            _replace_outlets_with_countries(example, articles)
            for example in examples
        ],
        "supporting_articles": articles,
        "exclusion_reason": "",
    }


def _as_bool(value) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        return value.strip().lower() in {"true", "yes", "1"}
    return bool(value)


def _clean_overall_summary(value: dict, references: list[dict]) -> dict:
    if not isinstance(value, dict):
        return {"summary": "", "supporting_articles": []}

    summary, sentences, cited_articles = _clean_annotated_sentences(value.get("sentences"), references, summary=True)
    quick = value.get("quick_summary")
    extra = {}
    if isinstance(quick, str) and quick.strip():
        quick = re.sub(r"\s*\[\d+\]", "", _reader_text(quick))
        quick = " ".join(_replace_outlets_with_countries(quick, references).split())
        if quick and len(quick.split()) <= 50:
            extra["quick_summary"] = quick
    if sentences:
        return {"summary": summary, "supporting_articles": cited_articles, "sentences": sentences, **extra}

    summary = _reader_text(str(value.get("summary", "")).strip())
    if not summary:
        return {"summary": "", "supporting_articles": []}
    # Older model habits may leave numbered markers; the narrative needs no citations.
    summary = re.sub(r"[ \t]*\[\d+\]", "", summary).strip()
    summary = re.sub(r"\s*\r?\n\s*", " ", summary)
    return {
        "summary": _replace_outlets_with_countries(summary, references),
        "supporting_articles": [],
        **extra,
    }


def _reader_text(text: str) -> str:
    replacements = {
        "the source article": "your article",
        "The source article": "Your article",
        "the base article": "your article",
        "The base article": "Your article",
        "the original article": "your article",
        "The original article": "Your article",
    }
    for old, new in replacements.items():
        text = text.replace(old, new)
    return text


def _replace_outlets_with_countries(text: str, articles: list[dict]) -> str:
    for article in articles:
        outlet = str(article.get("outlet", "")).strip()
        country = str(article.get("source_country", "")).strip()
        if outlet and country:
            text = text.replace(outlet, country)
    return text

