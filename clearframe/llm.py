import re
import time

from openai import RateLimitError

from .config import MODEL_FULL, REASONING_CAPACITY, REASONING_EFFORT, STANDARD_TIER


def api_chat(client, system: str, user: str, max_tokens: int = 2000,
             model: str = MODEL_FULL, response_format=None, retry_rate_limits: bool = True,
             *, service_tier: str = STANDARD_TIER) -> str:
    """Add internal reasoning capacity to the stage's answer budget and retry rate limits."""
    messages = [
        {"role": "system", "content": system},
        {"role": "user",   "content": user}
    ]
    kwargs = {
        "model": model,
        "service_tier": service_tier,
        "messages": messages,
        "reasoning_effort": REASONING_EFFORT,
        "max_completion_tokens": max_tokens + REASONING_CAPACITY,
    }
    if response_format:
        kwargs["response_format"] = response_format

    for attempt in range(6):
        try:
            meter = vars(client).get("_clearframe_meter")
            if meter:
                meter()
            try:
                resp = client.chat.completions.create(**kwargs)
            except RateLimitError:
                raise
            except Exception:
                if meter:
                    raise RuntimeError("OpenAI request failed.") from None
                raise
            if meter:
                meter(resp.usage)
            choice = resp.choices[0]
            if choice.finish_reason != "stop":
                raise RuntimeError(
                    f"{model} did not complete its response (finish_reason={choice.finish_reason})."
                )
            if choice.message.refusal:
                raise RuntimeError(f"{model} refused the requested analysis.")
            content = choice.message.content
            if not content or not content.strip():
                raise RuntimeError(f"{model} returned an empty response.")
            return content.strip()
        except RateLimitError:
            if not retry_rate_limits:
                if meter:
                    raise RuntimeError("OpenAI rate limit reached.") from None
                raise
            wait = 2 ** attempt
            print(f"  [Rate limit] Waiting {wait}s (attempt {attempt + 1}/6)...")
            time.sleep(wait)
    raise RuntimeError("Exceeded max retries due to rate limiting.")


def extract_json(text: str) -> str:
    """Strip markdown code fences if present."""
    text = text.strip()
    if text.startswith("```"):
        text = re.sub(r"^```[a-zA-Z]*\n?", "", text)
        text = re.sub(r"\n?```$", "", text)
    return text.strip()

