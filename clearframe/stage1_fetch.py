from datetime import datetime, timezone

import ipaddress
import socket
from urllib.parse import urljoin, urlsplit

import requests
import trafilatura
_SCRAPE_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/124.0.0.0 Safari/537.36"
    ),
    "Accept-Language": "en-US,en;q=0.9",
}

def validate_public_url(url):
    parsed = urlsplit(url)
    if (parsed.scheme not in ("http", "https") or not parsed.hostname or parsed.username is not None
            or parsed.port not in (None, 80, 443) or len(url) > 4096 or "\\" in url):
        raise ValueError("Invalid article URL")
    addresses = socket.getaddrinfo(parsed.hostname, parsed.port or 443)
    if not addresses or any(not ipaddress.ip_address(a[4][0]).is_global for a in addresses):
        raise ValueError("Invalid article address")


def _download(url):
    for _ in range(6):
        validate_public_url(url)
        response = requests.get(url, headers=_SCRAPE_HEADERS, timeout=20, allow_redirects=False)
        if response.status_code not in (301, 302, 303, 307, 308):
            response.raise_for_status()
            return response.text
        url = urljoin(url, response.headers["Location"])
    raise ValueError("Too many article redirects")


def get_article_text(url: str, *, include_metadata: bool = True) -> tuple[str, datetime, str]:
    """
    Fetches and extracts article text, publication date, and title.
    Returns (text, pub_date, title). Falls back to ("", today, "") on failure.
    """
    today = datetime.now(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0)
    try:
        html = _download(url)
        text = trafilatura.extract(html, include_comments=False, include_tables=False)
        if not text or not text.strip():
            print(f"  [WARNING] trafilatura returned empty content for: {url}")
            return "", today, ""

        if not include_metadata:
            return text[:8000], today, ""

        pub_date = today
        article_title = ""
        try:
            metadata = trafilatura.extract_metadata(html)
            if metadata:
                article_title = str(metadata.title or "").strip()
                if metadata.date:
                    parsed = datetime.fromisoformat(metadata.date.split("T")[0])
                    pub_date = parsed.replace(tzinfo=timezone.utc)
        except Exception:
            pass

        if pub_date == today:
            print(f"  [WARNING] No publication date found â€” defaulting to today.")
        else:
            print(f"      Publication date: {pub_date.strftime('%Y-%m-%d')}")

        return text[:8000], pub_date, article_title
    except Exception as e:
        print(f"  [WARNING] Article fetch failed for {url}: {e}")
        return "", today, ""

