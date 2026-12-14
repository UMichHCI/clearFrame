# ClearFrame

**ClearFrame** takes a news article URL, finds other articles covering the same
event, and compares them through the analytic categories of Herman & Chomsky's
propaganda model (*Manufacturing Consent*, 1988) to surface what reading them
**together** reveals that no single article shows on its own.

Use the [Chrome extension](docs/deployment.md) to read a quick impression
alongside an article. The same server provides the **Web UI** for full reports
and direct URL comparison. Run `run.py` for command-line diagnostics.

---

## How it works

The pipeline runs in nine stages:

1. **Fetch** the base article text, headline, and publication date (`trafilatura`).
2. **Query plan** â€” an LLM identifies the article type and builds a structured GDELT search using event-specific terms, publishing countries, and an estimated coverage period. Location is descriptive metadata, not a required search phrase.
3. **Search GDELT** for an overfetched candidate pool from actor countries. Stop if the search fails or returns no candidates.
4. **Full-text fetch** for every metadata-unique candidate, with up to 100 concurrent downloads and two per domain. Results retain local-first order. Only failed downloads or empty extractions are logged.
5. **NLP deduplication** clusters near-duplicate full texts within each country and keeps the most complete copy.
6. **Full-text topical gate** makes one binary "same event?" judgment per remaining article.
7. **Diversity selection** keeps up to 10 articles per country, no more than two per outlet, preferring different outlets first.
8. **Pair analysis** compares every selected article with the source across six propaganda-model categories.
9. **Synthesis + display** combines evidence-backed differences, displays them, and saves a debug record.

All OpenAI calls use `gpt-6.2-sol`. Query planning, original article extraction,
category synthesis, and the overall summary request Fast processing.
All other calls use Standard processing, including candidate extraction and pair analysis.
Relevance filtering runs up to 50 requests at once. Candidate extraction and
pair analysis share a pool of up to 30 workers.
All stages use medium reasoning effort. See `clearframe/config.py` for the
model, service tier, reasoning effort, and reasoning token budget.
Completion limits include room for internal reasoning;
reasoning tokens contribute to API costs.

---

## Setup

You need **Python 3.11+** and an **OpenAI API key**.

```bash
# 1. Clone the repo
git clone https://github.com/aayyob/clearFrame.git
cd clearFrame

# 2. Create and activate a virtual environment
python3 -m venv venv
source venv/bin/activate          # Windows: venv\Scripts\activate

# 3. Install dependencies
pip install -r requirements.txt

# 4. Add your OpenAI API key
cp .env.example .env
#    then open .env and paste your key after OPENAI_API_KEY=
```

Get an API key at <https://platform.openai.com/api-keys>. Your `.env` file is
gitignored, so your key is never committed.

---

## Running the web UI (recommended)

```bash
python app.py
```

Then open **<http://localhost:8000>** in your browser, paste an article URL, and
click **Compare articles**.

- **Progress** appears above the results. Select any of the nine steps for more
  information. Step 3 reports GDELT search failures and empty searches.
  The tracker folds up when the comparison finishes successfully. Expand it to
  review the steps or choose **Copy activity log** for troubleshooting.
- **Results** — the main reading view, with the source headline, comparison
  counts, overall summary, numbered findings, supporting sources, and articles
  grouped by country. Use **Open saved results** to choose `results.json` or a
  saved run from `debug_runs/`. The file is read on your device and fills only
  Results. Opening a file hides progress from the previous run. No API key or
  server storage is needed to open a file. Reloading the page clears the import.
  The sidebar starts a new comparison without leaving the website. Results update
  automatically when a run completes. Both <http://localhost:8000> and
  <http://localhost:8000/results> open the same integrated workspace.
  **Text** opens in **Full text** with the summary and a list of collapsed findings.
  Select a finding to read its explanation and references. **Quick impression**
  shows the main contrast and why it matters in one or two sentences, followed
  by the bold opening sentence of each finding. The same request produces both
  summaries. **Memes** shows a gallery with a short
  explanation under each image. Switching formats makes no model calls.
  The overall summary and each finding in **Text** show a map of source locations.
  New comparisons store the articles behind specific phrases in each sentence.
  An underlined phrase uses the same colors as its source countries on the map.
  Select it to highlight those countries, or select a marker to highlight related
  sentences and source links. Older saved reports still show their source maps and
  links when sentence-level source metadata is unavailable.
  Once a new analysis has a summary, the server starts **Conversation**, **Comic**
  and **Memes** together. The text is immediately available. Each tab updates
  independently and its output is saved with the report. Closing the browser
  does not stop generation. Files opened locally do not start any requests.
  The **Comic** tab turns the comparison into a multi-page stick-figure story. The first OpenAI request
  plans a narrative across all findings. The second uses that plan and the original comparison to write
  the storyboard. The app checks that both stages reference every analysis item and draws the panels, captions, and speech
  bubbles. **Save results** includes the comic so it can reopen without another
  model call.
  The **Conversation** tab opens with two sentences about what happened and what
  is at stake, followed by one discussion of the whole comparison. One model request receives the summary, every finding, and
  the article evidence together. The model chooses how the discussion unfolds,
  who speaks, and how often each speaker returns.
  Use **Previous** and **Next** to follow the conversation. The speech bubble
  moves to the speaker's country and the matching turn is marked in the transcript.
  Select a country marker, a line between countries, or a transcript turn to jump
  to that part of the exchange. Green lines show agreement and dashed brown lines
  show disagreement. The transcript links to the supporting articles. The map uses
  locally bundled [Natural Earth](https://www.naturalearthdata.com/) geography.
  **Save results** keeps the conversation available offline. Older saved transcripts
  can still be opened. **Regenerate conversation** writes one new discussion from
  the saved analysis.
  For **Memes**, the model receives analysis text and descriptions of the
  nine bundled templates; the browser draws captions over the local images.
  A single model request writes the memes and checks their fit and clarity before
  returning one final card per summary. Fictional examples from
  unrelated topics teach dialogue and joke structure. New explanatory sentences
  use at most 20 words. Expanded templates support speaker labels, longer
  conversational captions, and a tailored conclusion for the Pam template.
  Opening a file stays local. Generating memes sends the summary and supporting references to OpenAI.
  **Export → Save results** downloads JSON with generated captions and any
  available analysis details, including extractions and synthesis.
  Reopening that file restores the saved views without another model call. Click a
  meme to read its full explanation in **Text**. Failed meme generation can be retried and
  leaves the full report available. **Regenerate memes** makes a fresh set for
  existing results using the server key. Older saved cards still open.
  Use **Copy full text** to copy all full explanations with linked references for
  Google Docs, or **Print / PDF** to print the selected format without the app
  controls. Printing **Text** includes collapsed findings.

Web comparisons have separate private links at `/results/<id>`. Reports expire
after 30 days. The default local database is `data/clearframe.sqlite`.
The server reads `OPENAI_API_KEY` from the environment or local `.env`.
The service owner pays for each analysis, the three automatic calls and any retries.
See [Chrome extension and AWS deployment](docs/deployment.md) for setup and limits.

Press **Ctrl+C** in the terminal to stop the server.

> **Note:** the UI runs the real pipeline, so each run makes live OpenAI API
> calls. Meme generation makes one model request, with no automatic correction,
> network, or rate-limit retries. Invalid output stops generation and
> leaves the full report available. Reading saved memes makes no model calls.
> By default, each password allows one active request and five analyses per UTC day.

---

## Running from the command line

Edit the `SOURCE_URL` at the bottom of `run.py`, then:

```bash
python run.py
```

This prints the full pipeline log, the user-facing results, and a verbose
`[DEV]` section. Each run is also dumped to `debug_runs/<timestamp>.json` for
comparing prompt iterations.

---

## Project layout

```
clearFrame/
|-- run.py                  # pipeline orchestrator / public entry point
|-- app.py                  # local web backend: serves the UI + streams the pipeline
|-- clearframe/             # pipeline implementation modules
|   |-- config.py           # shared constants and environment defaults
|   |-- llm.py              # shared OpenAI call helpers
|   |-- stage1_fetch.py     # base article fetch
|   |-- stage2_query_plan.py
|   |-- stage3_gdelt_search.py
|   |-- diversity.py        # metadata/text deduplication and outlet balancing
|   |-- stage5_topical_gate.py
|   |-- stage6_fulltext.py
|   |-- stage7_chomsky.py
|   |-- stage9_synthesis.py
|   |-- display.py
|   `-- debug.py
|-- static/                 # the web front end
|   |-- index.html          # markup
|   |-- style.css           # styles
|   `-- app.js              # client logic
|-- requirements.txt        # Python dependencies
|-- .env.example            # template for your API key
`-- debug_runs/             # per-run JSON dumps (gitignored)
```

The web front end (`app.py` + `static/`) uses **only the Python standard
library** â€” the dependencies in `requirements.txt` are for the pipeline itself.

---

## Troubleshooting

- **`ClearFrame could not bind to port 8000` when starting `app.py`** — stop the
  existing ClearFrame instance with Ctrl+C in its terminal, then start the app
  again. Set `PORT` to an unused port if another service needs that port.
- **GDELT `429` / timeouts** â€” GDELT rate-limits by IP. The pipeline retries a
  few times automatically; if it persists, wait a minute and try again.
- **`trafilatura could not extract text`** â€” some sites block scrapers or use
  heavy JavaScript. Try a different article URL.

---

## Background

- Herman & Chomsky, *Manufacturing Consent* (1988)
- [GDELT 2.0](https://blog.gdeltproject.org/gdelt-2-0-our-global-world-in-realtime/)
- [trafilatura](https://trafilatura.readthedocs.io/)
