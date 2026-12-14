from collections import defaultdict, deque
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait

import pandas as pd

from .diversity import _outlet_key
from .stage1_fetch import get_article_text
from .stage2_query_plan import normalize_country


MAX_DOWNLOADS = 100
MAX_PER_DOMAIN = 2


def fetch_candidate_texts(candidates_df: pd.DataFrame, indices: list[int],
                          event_country: str) -> pd.DataFrame:
    """
    Fetches full text for the given candidate row indices.

    Ordering: candidates whose sourcecountry matches the event country come first,
    then GDELT's original order. Full text is fetched for every provided index.
    Candidates whose fetch returns empty text are dropped.

    `indices` contains the metadata-unique overfetch pool. The full-text topical
    gate and diversity selection run after this fetch.

    Returns a DataFrame with an `article_text` column and a `row_index` column
    pointing back into candidates_df.
    """
    if not indices or candidates_df.empty:
        return pd.DataFrame()

    event_ctry = normalize_country(event_country)

    def is_local(idx: int) -> bool:
        row = candidates_df.iloc[idx]
        return normalize_country(str(row.get("sourcecountry", ""))) == event_ctry

    # Stable sort: local sources first, GDELT order preserved within each group.
    ordered = sorted(indices, key=lambda idx: 0 if is_local(idx) else 1)
    queues = defaultdict(deque)
    for idx in ordered:
        row = candidates_df.iloc[idx]
        queues[_outlet_key(row)].append(idx)

    # Queue at most two jobs per domain so a busy site cannot occupy idle workers.
    texts = {}
    pending = {}
    with ThreadPoolExecutor(max_workers=min(MAX_DOWNLOADS, len(ordered))) as pool:
        def submit_next(domain):
            idx = queues[domain].popleft()
            url = str(candidates_df.iloc[idx].get("url", ""))
            future = pool.submit(get_article_text, url, include_metadata=False)
            pending[future] = (domain, idx)

        for domain, queue in queues.items():
            for _ in range(min(MAX_PER_DOMAIN, len(queue))):
                submit_next(domain)

        while pending:
            done, _ = wait(pending, return_when=FIRST_COMPLETED)
            for future in done:
                domain, idx = pending.pop(future)
                text, _, _ = future.result()
                if text and text.strip():
                    texts[idx] = text
                if queues[domain]:
                    submit_next(domain)

    rows = []
    for idx in ordered:
        if idx in texts:
            record = candidates_df.iloc[idx].to_dict()
            record.update(row_index=idx, article_text=texts[idx], is_local=is_local(idx))
            rows.append(record)
    return pd.DataFrame(rows)
