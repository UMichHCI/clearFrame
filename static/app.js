const $ = s => document.querySelector(s);
const resultsEl = $("#results");
const dot = $("#dot"), statusText = $("#statusText"), goBtn = $("#go");
const keyEl = $("#apiKey"), rememberEl = $("#remember");
const copyResultsBtn = $("#copyResults");
const printResultsBtn = $("#printResults");
const resultsFileInput = $("#resultsFile");
const importStatus = $("#importStatus");
const saveResultsBtn = $("#saveResults");
let reportMode = "high";
const renderedMemes = new Set();
let memeState = 'idle', memeError = '', memeController = null, memeRenderVersion = 0;
let perspectiveState = 'idle', perspectiveError = '', perspectiveController = null, perspectiveVersion = 0;
const textMaps = [];
let running = false, rawLog = "", latestResults = null;
let runGeneration = 0;

const CATEGORY_TITLES = {
  worthy_unworthy_victims: "Whose suffering gets attention",
  agency_attribution: "Who gets blamed",
  presuppositions_doctrine: "What goes unquestioned",
  selective_criteria: "How actions are judged",
  suppressed_alternative: "What other explanations are missing",
  smoke_and_discrepancies: "Distractions and conflicting facts",
};

function categoryTitle(category){
  return (Object.hasOwn(CATEGORY_TITLES, category.key) ? CATEGORY_TITLES[category.key] : '') ||
    category.label || labelCategory(category.key) || "Difference";
}

const CATEGORY_DESCRIPTIONS = {
  worthy_unworthy_victims: "Whose harm gets explained, and whose gets less attention.",
  agency_attribution: "Who the article blames, excuses, or leaves unnamed.",
  presuppositions_doctrine: "Ideas the article accepts without examining them.",
  selective_criteria: "What counts as success or failure, and whether the same rules apply to everyone.",
  suppressed_alternative: "Possible causes or ways forward that the article does not explore.",
  smoke_and_discrepancies: "Side issues that draw attention away from important questions, or facts the articles disagree on.",
};

// Restore a remembered key from this browser (opt-in only).
const KEY_STORE = "clearframe.openai_key";
let savedKey = null;
try { savedKey = localStorage.getItem(KEY_STORE); } catch (_err) { /* Storage may be blocked. */ }
if (savedKey){ keyEl.value = savedKey; rememberEl.checked = true; }

function setSetupOpen(open){
  $('#setup').hidden = !open;
  $('#toggleSetup').setAttribute('aria-expanded', String(open));
}

function showReader(){
  $('#reader').hidden = false;
  $('#toggleSetup').hidden = false;
  setSetupOpen(false);
}

$('#toggleSetup').onclick = () => {
  const open = $('#setup').hidden;
  setSetupOpen(open);
  if (open) $('#url').focus();
};

function focusApiKey(){
  setSetupOpen(true);
  keyEl.focus();
}

function setStatus(cls, text){ dot.className = "dot " + cls; statusText.textContent = text; }
$("#copyLog").onclick = () => navigator.clipboard.writeText(rawLog);

function referenceText(article){
  const title = article.title || "Untitled";
  const source = article.source_country || article.outlet || "";
  const url = article.url || "";
  const number = article.citation_id ? "[" + article.citation_id + "] " : "";
  return "- " + number + title + (source ? " (" + source + ")" : "") + (url ? ": " + url : "");
}

function summaryAsHtml(summary, references){
  const byId = new Map(references.map(article => [String(article.citation_id), article]));
  const linkedText = textAsHtml(summary).replace(/\[(\d+)\]/g, (marker, number) => {
    const article = byId.get(number);
    const url = article ? safeHttpUrl(article.url || "") : "";
    return url
      ? '<a href="' + escapeAttribute(url) + '" target="_blank" rel="noopener">' + marker + '</a>'
      : marker;
  });
  return '<p>' + linkedText.replace(/(?:<br>\s*){2,}/g, '</p><p>') + '</p>';
}

function groupArticlesByCountry(articles){
  const groups = new Map();
  articles.forEach(article => {
    const country = article.source_country || "Unknown country";
    if (!groups.has(country)) groups.set(country, []);
    groups.get(country).push(article);
  });
  return groups;
}

function addGroupedArticlesHtml(parts, articles){
  groupArticlesByCountry(articles).forEach((countryArticles, country) => {
    parts.push("<h3>" + escapeHtml(country) + "</h3><ul>");
    countryArticles.forEach(article => {
      const title = escapeHtml(article.title || "Untitled");
      const outlet = escapeHtml(article.outlet || "");
      const sourceTag = article.role === "source" ? "[Your article] " : "";
      const url = safeHttpUrl(article.url || "");
      const linkedTitle = url
        ? '<a href="' + escapeAttribute(url) + '">' + title + "</a>"
        : title;
      parts.push("<li>" + sourceTag + linkedTitle +
        (outlet ? " (" + outlet + ")" : "") + "</li>");
    });
    parts.push("</ul>");
  });
}

function resultsAsPlainText(data){
  const lines = ["ClearFrame Results"];
  if (data.stop_reason) lines.push("", "Analysis stopped", data.stop_reason);
  if (data.summary){
    lines.push("", "Summary", data.summary);
    const refs = data.summary_supporting_articles || [];
    if (refs.length) lines.push("", "References", ...refs.map(referenceText));
  }
  if (data.structural_note) lines.push("", "About this comparison", data.structural_note);
  const categories = data.categories || [];
  if (categories.length) lines.push("", "Findings explained");
  else lines.push("", "The comparison did not find clear evidence of an important difference in how these articles explain the story.");
  categories.forEach(category => {
    lines.push("", categoryTitle(category));
    const description = CATEGORY_DESCRIPTIONS[category.key];
    if (description) lines.push(description);
    lines.push(category.paragraph || "");
    const refs = category.supporting_articles || [];
    if (refs.length) lines.push("", "References", ...refs.map(referenceText));
  });
  const analysisArticles = data.analysis_articles || [];
  if (analysisArticles.length){
    lines.push("", "Articles compared");
    groupArticlesByCountry(analysisArticles).forEach((countryArticles, country) => {
      lines.push("", country, ...countryArticles.map(referenceText));
    });
  }
  return lines.join("\n").trim() + "\n";
}

function addReferencesHtml(parts, references){
  if (!references.length) return;
  parts.push("<h3>References</h3><ul>");
  references.forEach(article => {
    const title = escapeHtml(article.title || "Untitled");
    const source = escapeHtml(article.source_country || article.outlet || "");
    const url = safeHttpUrl(article.url || "");
    const linkedTitle = url
      ? '<a href="' + escapeAttribute(url) + '">' + title + "</a>"
      : title;
    const number = article.citation_id ? "[" + escapeHtml(String(article.citation_id)) + "] " : "";
    parts.push("<li>" + number + linkedTitle + (source ? " (" + source + ")" : "") + "</li>");
  });
  parts.push("</ul>");
}

function resultsAsHtml(data){
  const parts = ['<div><h1>ClearFrame Results</h1>'];
  if (data.stop_reason){
    parts.push("<h2>Analysis stopped</h2><p>" + textAsHtml(data.stop_reason) + "</p>");
  }
  if (data.summary){
    parts.push("<h2>Summary</h2>" + summaryAsHtml(data.summary, data.summary_supporting_articles || []));
    addReferencesHtml(parts, data.summary_supporting_articles || []);
  }
  if (data.structural_note){
    parts.push("<h2>About this comparison</h2><p><em>" + textAsHtml(data.structural_note) + "</em></p>");
  }
  const categories = data.categories || [];
  if (categories.length) parts.push("<h2>Findings explained</h2>");
  else parts.push("<p>The comparison did not find clear evidence of an important difference in how these articles explain the story.</p>");
  categories.forEach(category => {
    parts.push("<h3>" + escapeHtml(categoryTitle(category)) + "</h3>");
    const description = CATEGORY_DESCRIPTIONS[category.key];
    if (description) parts.push("<p><em>" + escapeHtml(description) + "</em></p>");
    parts.push("<p>" + textAsHtml(category.paragraph || "") + "</p>");
    addReferencesHtml(parts, category.supporting_articles || []);
  });
  const analysisArticles = data.analysis_articles || [];
  if (analysisArticles.length){
    parts.push("<h2>Articles compared</h2>");
    addGroupedArticlesHtml(parts, analysisArticles);
  }
  parts.push("</div>");
  return parts.join("");
}

async function copyResults(){
  if (!latestResults) return;
  const plainText = resultsAsPlainText(latestResults);
  const richHtml = resultsAsHtml(latestResults);
  const originalLabel = copyResultsBtn.textContent;
  try {
    if (navigator.clipboard.write && window.ClipboardItem){
      await navigator.clipboard.write([new ClipboardItem({
        "text/html": new Blob([richHtml], { type: "text/html" }),
        "text/plain": new Blob([plainText], { type: "text/plain" }),
      })]);
    } else {
      await navigator.clipboard.writeText(plainText);
    }
    copyResultsBtn.textContent = "Copied!";
  } catch (err) {
    copyResultsBtn.textContent = "Copy failed";
  }
  window.setTimeout(() => { copyResultsBtn.textContent = originalLabel; }, 1800);
}

copyResultsBtn.onclick = copyResults;
printResultsBtn.onclick = () => {
  if (!latestResults) return;
  window.print();
};

const progressSteps = [
  ['Read your article', 'Extract the headline, publication date and article text from the link you provided.'],
  ['Identify the story', 'Identify the main event, countries involved and dates to use in the search.'],
  ['Find related coverage', 'Search GDELT, a global news database, for reporting on the same event in the selected countries and date range.'],
  ['Read the other articles', 'Open the matching links and collect the full text of articles we can read.'],
  ['Remove duplicates', 'Compare article wording to avoid counting copies of the same story more than once.'],
  ['Check relevance', 'Check whether each article covers the same event or just mentions similar names and places.'],
  ['Choose a range of sources', 'Select coverage from different countries and outlets so that one publisher does not dominate.'],
  ['Compare how the story is told', 'Compare each article with yours to see who gets attention, who is blamed and which explanations are missing.'],
  ['Write the summary', 'Group the differences by topic and link each finding to the articles that support it.'],
];
let currentStep = 0;

function startProgress(){
  currentStep = 1;
  $('#progress').hidden = false;
  $('#progress').open = true;
  // Keep these nodes in place as updates arrive so open steps and keyboard focus survive.
  $('#progressSteps').innerHTML = progressSteps.map(([label, explanation], index) => {
    const n = index + 1;
    return '<li id="step-' + n + '"><details id="stepDetails-' + n + '">' +
      '<summary><span class="step-marker" id="marker-' + n + '" aria-hidden="true"></span>' +
      '<span>' + label + '<small id="stepStatus-' + n + '"></small></span></summary>' +
      '<p>' + explanation + '</p><p class="step-update" id="stepUpdate-' + n + '"></p></details></li>';
  }).join('');
  renderProgress('running');
}

function renderProgress(state, note){
  const complete = state === 'complete';
  const active = state === 'running';
  const stopped = state === 'stopped' || state === 'error';
  $('#progressTitle').textContent = complete ? 'Comparison complete' : active ? progressSteps[currentStep - 1][0] :
    state === 'stopped' ? 'Comparison stopped' : 'Comparison interrupted';
  $('#progressNote').textContent = complete ? 'All ' + progressSteps.length + ' steps finished.' :
    note || 'Step ' + currentStep + ' of ' + progressSteps.length + ' · Select a step for details.';
  progressSteps.forEach((_, index) => {
    const n = index + 1;
    const done = complete || n < currentStep;
    const current = !done && n === currentStep;
    const step = $('#step-' + n);
    step.className = done ? 'complete' : current ? state : 'waiting';
    step.setAttribute('aria-current', current ? 'step' : 'false');
    $('#marker-' + n).textContent = done ? '✓' : current && stopped ? '!' : n;
    $('#stepStatus-' + n).textContent = current && stopped ? (state === 'error' ? 'Failed' : 'Stopped') : '';
  });
  if (complete) $('#progress').open = false;
  if (stopped){
    $('#progress').open = true;
    $('#stepDetails-' + currentStep).open = true;
  }
}

function gdeltFailure(reason){
  if (/rate limit|HTTP 429/i.test(reason)) return 'GDELT is limiting requests. Please try again later.';
  if (/JSON/i.test(reason)) return 'GDELT sent a response we could not read. Please try again later.';
  if (/timeout|timed out/i.test(reason)) return 'GDELT took too long to respond. Please try again later.';
  const status = reason.match(/HTTP (\d{3})/);
  return 'The GDELT search failed' + (status ? ' (HTTP ' + status[1] + ')' : '') + '. Please try again later.';
}

function showGdeltFailure(reason){
  currentStep = 3;
  renderProgress('error', 'The search for related coverage failed.');
  $('#stepStatus-3').textContent = 'GDELT search failed';
  $('#stepUpdate-3').textContent = gdeltFailure(reason);
}

function appendLine(text){
  rawLog += text + "\n";
  $('#copyLog').hidden = false;
  const match = text.match(/^\s*\[([1-9])\/9\]/);
  // Downloads start after metadata deduplication without a numbered line.
  const step = match ? Number(match[1]) : /^\s*Metadata deduplication kept /.test(text) ? 4 : 0;
  if (step > currentStep){
    currentStep = step;
    renderProgress('running');
  }
  if (currentStep === 3){
    const failed = text.match(/GDELT request failed \((\w+)\) on attempt (\d+)/);
    const limited = text.match(/GDELT HTTP status: 429 \(attempt (\d+)\)/);
    const found = text.match(/GDELT returned (\d+) articles/);
    if (failed || limited){
      const cause = limited ? 'GDELT limited the request' : /timeout/i.test(failed[1]) ? 'GDELT timed out' : 'Could not reach GDELT';
      const message = cause + ' on attempt ' + (limited ? limited[1] : failed[2]) + '.';
      $('#stepStatus-3').textContent = message;
      $('#stepUpdate-3').textContent = message;
    } else if (/before retry/.test(text)){
      $('#stepStatus-3').textContent += ' Retrying…';
    } else if (found){
      $('#stepStatus-3').textContent = found[1] === '0' ? 'No matches' : '';
      $('#stepUpdate-3').textContent = 'GDELT found ' + found[1] + ' matching ' + (found[1] === '1' ? 'article.' : 'articles.');
    } else if (/\[STOP\] GDELT search failed/.test(text)) showGdeltFailure(text);
  }
  const extracted = text.match(/^\s*Extracted (\d+) characters\./);
  if (extracted) $('#stepUpdate-1').textContent = 'Read ' + Number(extracted[1]).toLocaleString() + ' characters from your article.';
  const downloads = text.match(/^\s*Metadata deduplication kept (\d+)\/(\d+)/);
  if (downloads) $('#stepUpdate-4').textContent = 'Checking ' + downloads[1] + ' distinct links from ' + downloads[2] + ' search results.';
  const removed = text.match(/^\s*Removed (\d+) near-duplicate article/);
  if (removed) $('#stepUpdate-5').textContent = 'Removed ' + removed[1] + (removed[1] === '1' ? ' near duplicate.' : ' near duplicates.');
  const counts = text.match(/^\s*(\d+)\/(\d+) candidate\(s\) passed/);
  if (counts) $('#stepUpdate-6').textContent = counts[1] + ' of ' + counts[2] + ' articles covered the same event.';
  const selected = text.match(/^\s*Selected (\d+)\/(\d+) relevant article/);
  if (selected) $('#stepUpdate-7').textContent = 'Selected ' + selected[1] + ' of ' + selected[2] + ' relevant articles.';
  const compared = text.match(/^\s*\[9\/9\].*from (\d+) pair extraction/);
  if (compared) $('#stepUpdate-8').textContent = 'Compared your article with ' + compared[1] + (compared[1] === '1' ? ' other article.' : ' other articles.');
  const findings = text.match(/^\s*Produced (\d+) category paragraph/);
  if (findings) $('#stepUpdate-9').textContent = 'Summarized ' + findings[1] + (findings[1] === '1' ? ' difference.' : ' differences.');
}

function articleLink(article){
  const title = escapeHtml(article.title || "Untitled article");
  const url = safeHttpUrl(article.url || "");
  return url ? '<a href="' + escapeAttribute(url) + '" target="_blank" rel="noopener noreferrer">' + title + '</a>' : title;
}

function reportArticles(articles, locations){
  return '<ul class="article-list">' + articles.map(article => {
    const location = locations?.get(article.source_country);
    const metadata = [location ? countryButton(article.source_country, [location]) : escapeHtml(article.source_country),
      escapeHtml(article.outlet)].filter(Boolean).join(' / ');
    const number = article.citation_id ? '[' + escapeHtml(String(article.citation_id)) + '] ' : '';
    return '<li' + (location ? ' data-map-countries="' + location.id + '"' : '') + '>' + number + articleLink(article) +
      (metadata ? '<span class="article-meta">' + metadata + '</span>' : '') +
      (location && article.coverage ? '<p class="text-map-evidence">' + textAsHtml(article.coverage) + '</p>' : '') + '</li>';
  }).join('') + '</ul>';
}

function reportReferences(articles, mapCountries){
  if (!articles.length) return '';
  return '<div class="references"><h4>Supporting articles</h4>' + reportArticles(articles, mapCountries) + '</div>';
}

function findingLead(paragraph, metadata){
  const text = String(paragraph || '');
  const first = readSentenceMetadata(text, metadata)?.[0];
  if (first) return first.parts.map(part => part.text).join('');
  const split = text.search(/(?<=[.!?])\s+(?=[A-Z])/);
  return split === -1 ? text : text.slice(0, split);
}

function findingAsHtml(paragraph){
  const lead = findingLead(paragraph);
  return '<strong>' + textAsHtml(lead) + '</strong>' + textAsHtml((paragraph || '').slice(lead.length));
}

function countryButton(label, locations){
  const stops = locations.flatMap(({ hue }, index) => [100 * index / locations.length, 100 * (index + 1) / locations.length]
    .map(position => 'hsl(' + hue + ' 40% 39%) ' + position + '%'));
  const countries = locations.map(location => location.country).join(', ');
  return '<span role="button" tabindex="0" class="text-map-country" data-map-selection="' + locations.map(location => location.id).join(' ') +
    '" style="--map-underline:linear-gradient(90deg,' + stops.join(',') + ')" aria-pressed="false"' +
    ' aria-label="' + escapeAttribute(label + ' (' + countries + ')') + '">' + escapeHtml(label) + '</span>';
}

function readSentenceMetadata(text, metadata){
  if (!Array.isArray(metadata) || !metadata.length) return null;
  const sentences = [];
  for (const sentence of metadata){
    if (!Array.isArray(sentence?.parts) || !sentence.parts.length) return null;
    const parts = [];
    for (const part of sentence.parts){
      if (typeof part?.text !== 'string' || !part.text) return null;
      const sources = Array.isArray(part.sources) ? part.sources.flatMap(source =>
        typeof source?.country === 'string' && source.country.trim() && typeof source.url === 'string' && safeHttpUrl(source.url)
          ? [{ url: source.url.trim(), country: source.country.trim() }] : []) : [];
      parts.push(sources.length ? { text: part.text, sources } : { text: part.text });
    }
    sentences.push({ parts });
  }
  const prose = sentences.map(sentence => sentence.parts.map(part => part.text).join('')).join(' ');
  return prose === text ? sentences : null;
}

function mappedReportText(id, text, refs, byUrl, colorFor, { finding = false, citations = refs, metadata } = {}){
  const enrich = article => {
    const url = article.url?.trim();
    const metadata = byUrl.get(url);
    return { ...article, url, title: article.title || metadata?.title, outlet: article.outlet || metadata?.outlet,
      source_country: article.source_country?.trim() || metadata?.source_country?.trim() || '' };
  };
  const seen = new Set();
  refs = refs.map(enrich).filter(article => {
    if (!article.url) return true;
    if (seen.has(article.url)) return false;
    seen.add(article.url);
    return true;
  });
  const sentences = readSentenceMetadata(text, metadata);
  const citedCountries = sentences?.flatMap(sentence => sentence.parts.flatMap(part => part.sources?.map(source => source.country) || [])) || [];
  const countries = [...new Set([...citedCountries, ...refs.map(article => article.source_country)])].filter(Boolean);
  const locations = countries.map((country, index) => ({ id: String(index), country, hue: colorFor(country) }));
  const byCountry = new Map(locations.map(location => [location.country, location]));
  let prose = finding ? '<p class="finding-body">' + findingAsHtml(text) + '</p>' : summaryAsHtml(text, citations);
  if (sentences){
    const body = sentences.map((sentence, index) => {
      const related = new Set();
      let html = sentence.parts.map(part => {
        const partCountries = [...new Set(part.sources?.map(source => source.country))];
        if (!partCountries.length) return textAsHtml(part.text);
        const partLocations = partCountries.map(country => byCountry.get(country));
        partLocations.forEach(location => related.add(location.id));
        return countryButton(part.text, partLocations);
      }).join('');
      if (finding && index === 0) html = '<strong>' + html + '</strong>';
      return related.size ? '<span data-map-countries="' + [...related].join(' ') + '">' + html + '</span>' : html;
    }).join(' ');
    prose = '<p class="' + (finding ? 'finding-body' : 'summary-paragraph') + '">' + body + '</p>';
  }
  if (!locations.length) return prose + reportReferences(refs);
  // Old reports still have their citations and source locations, while fresh reports carry annotation data.
  if (!sentences && !finding) prose = prose.replaceAll('<p>', '<p class="summary-paragraph">');
  return '<div class="report-text-map" data-locations="' + escapeAttribute(JSON.stringify(locations)) + '">' +
    '<div class="text-map-prose">' + prose + reportReferences(refs, byCountry) + '</div>' +
    '<aside class="text-map-aside" aria-label="Source locations">' +
    '<section id="' + id + '-text-map"></section>' +
    '<p class="text-map-status" role="status"></p></aside></div>';
}

function clearTextMaps(){
  textMaps.forEach(view => view.destroy());
  textMaps.length = 0;
}

function mountTextMaps(){
  const worldMap = globalThis.ClearFrameWorldMap;
  if (!worldMap) return;
  for (const region of resultsEl.querySelectorAll('.report-text-map')){
    const locations = JSON.parse(region.dataset.locations);
    const passages = [...region.querySelectorAll('[data-map-countries]')];
    const buttons = [...region.querySelectorAll('[data-map-selection]')];
    const status = region.querySelector('.text-map-status');
    let selected = '';
    const map = worldMap.mount(region.querySelector('.text-map-aside > section'), {
      coverage: true,
      perspectives: locations,
      onCountrySelect: country => selectCountries(country, true),
    });
    textMaps.push(map);
    buttons.forEach(button => {
      button.addEventListener('click', () => selectCountries(button.dataset.mapSelection));
      button.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' '){
          event.preventDefault();
          button.click();
        }
      });
    });

    function selectCountries(selection, fromMap){
      const key = selection.split(' ').sort().join(' ');
      selected = selected === key ? '' : key;
      const selectedIds = new Set(selected ? selected.split(' ') : []);
      const highlighted = [];
      for (const passage of passages){
        const active = passage.dataset.mapCountries.split(' ').some(id => selectedIds.has(id));
        passage.classList.toggle('is-map-highlighted', active);
        if (active) highlighted.push(passage);
      }
      buttons.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.mapSelection.split(' ').sort().join(' ') === selected)));
      map.selectCountries(selectedIds);
      status.textContent = !selected ? '' : locations.filter(location => selectedIds.has(location.id)).map(location => location.country).join(', ') +
        (highlighted.length ? ' highlighted in this section.' : ' selected on the map.');
      if (fromMap) highlighted[0]?.scrollIntoView({ block: 'nearest' });
    }
  }
}

function sectionViewModes(){
  return latestResults?.summary ? ['high', 'middle', 'comic', 'low'] : ['high', 'low'];
}

function sectionViews(data, highContent){
  const id = 'overview';
  const gallery = ClearFrameMemes.itemIds(data).map(key =>
    '<div id="' + key + '-meme" class="section-meme"></div>').join('');
  const middleTab = data.summary ? '<button id="overview-tab-middle" type="button" role="tab" aria-selected="false" aria-controls="overview-middle" tabindex="-1" data-section="overview" data-section-mode="middle">Conversation</button>' : '';
  const comicTab = data.summary ? '<button id="overview-tab-comic" type="button" role="tab" aria-selected="false" aria-controls="overview-comic" tabindex="-1" data-section="overview" data-section-mode="comic">Comic</button>' : '';
  const comicPanel = data.summary ? '<div id="overview-comic" class="section-comic" role="tabpanel" aria-labelledby="overview-tab-comic" tabindex="0" hidden>' +
    '<div class="comic-controls"><p class="comic-note">Make a stick-figure story from this comparison. This sends the analysis to OpenAI in one request.</p>' +
    '<button type="button" class="generate-memes comic-generate">Generate comic</button>' +
    '<p class="comic-status" role="status"></p></div><div class="comic-output"></div></div>' : '';
  const middlePanel = data.summary ? '<div id="overview-middle" class="section-middle" role="tabpanel" aria-labelledby="overview-tab-middle" tabindex="0" hidden>' +
    '<div class="conversation-context"><h2>Context</h2><p id="conversationContext"></p></div>' +
    '<div id="perspectiveControls" class="meme-controls">' +
    '<p id="perspectiveStatus" class="meme-status" role="status" aria-live="polite"></p>' +
    '<p id="perspectivePrivacy" class="meme-privacy">OpenAI uses your account to write a conversation covering all findings.</p>' +
    '<button type="button" id="generatePerspectives" class="generate-memes" data-generate-perspectives>Generate conversation</button></div><div id="overview-map"></div></div>' : '';
  return '<div class="section-tools"><div class="section-modes" role="tablist" aria-label="Report format">' +
    '<button id="' + id + '-tab-high" type="button" role="tab" aria-selected="true" aria-controls="' + id + '-high" data-section="' + id + '" data-section-mode="high">Text</button>' +
    middleTab + comicTab +
    '<button id="' + id + '-tab-low" type="button" role="tab" aria-selected="false" aria-controls="' + id + '-low" tabindex="-1" data-section="' + id + '" data-section-mode="low">Memes</button></div>' +
    '<div class="text-detail-control" id="overview-detail"><button type="button" data-detail="0">Quick impression</button>' +
    '<input id="text-detail" type="range" min="0" max="1" step="1" value="1" aria-label="Level of detail" aria-valuetext="Full text">' +
    '<button type="button" data-detail="1">Full text</button></div></div>' +
    '<div id="' + id + '-high" class="section-high" role="tabpanel" aria-labelledby="' + id + '-tab-high" tabindex="0">' + highContent + '</div>' +
    middlePanel + comicPanel +
    '<div id="' + id + '-low" class="section-low" role="tabpanel" aria-labelledby="' + id + '-tab-low" tabindex="0" hidden>' +
    '<div class="meme-gallery">' + gallery + '</div>' +
    '<div id="' + id + '-meme-controls" class="meme-controls">' +
    '<p id="' + id + '-meme-status" class="meme-status" role="status" aria-live="polite"></p>' +
    '<p id="' + id + '-meme-privacy" class="meme-privacy">Making memes sends the summary text to OpenAI and uses your account. One request makes the short versions for all sections.</p>' +
    '<button id="' + id + '-generate-memes" type="button" class="generate-memes" data-generate-memes>Generate memes</button></div></div>';
}

function renderResults(data){
  globalThis.ClearFrameComic?.clear();
  clearTextMaps();
  if (perspectiveController) perspectiveController.abort();
  perspectiveController = null; perspectiveVersion += 1;
  perspectiveState = 'idle'; perspectiveError = '';
  globalThis.ClearFramePerspectives?.clear();
  if (memeController) memeController.abort();
  memeController = null;
  memeRenderVersion += 1;
  memeState = 'idle'; memeError = '';
  reportMode = 'high'; renderedMemes.clear();
  latestResults = data;
  showReader();
  $("#resultsBar").hidden = false;
  $("#resultsTools").hidden = false;
  saveResultsBtn.disabled = false;
  copyResultsBtn.disabled = false;
  printResultsBtn.disabled = false;
  const cats = data.categories || [];
  const articles = data.analysis_articles || [];
  const source = articles.find(article => article.role === 'source');
  const byUrl = new Map(articles.filter(article => article.url).map(article => [article.url.trim(), article]));
  const hues = new Map();
  const colorFor = country => {
    if (!hues.has(country)) hues.set(country, (hues.size * 137.508 + 24) % 360);
    return hues.get(country);
  };
  const comparisons = articles.filter(article => article.role !== 'source');
  const countries = new Set(articles.map(article => article.source_country).filter(Boolean));
  let html = '<article class="report" id="comparison-report"><header class="report-heading"><div><p class="eyebrow">Your article</p>' +
    '<h1>' + (source ? articleLink(source) : 'Your article comparison') + '</h1>';
  if (source){
    const metadata = [source.source_country, source.outlet].filter(Boolean).join(' / ');
    html += '<p class="source-meta">' + escapeHtml(metadata) + '</p>';
  }
  html += '</div><div class="report-scope" aria-label="Comparison scope">' +
    '<div><strong>' + comparisons.length + '</strong><span>other articles</span></div>' +
    '<div><strong>' + countries.size + '</strong><span>countries</span></div>' +
    '<div><strong>' + cats.length + '</strong><span>differences</span></div></div></header>';
  if (data.stop_reason){
    const reason = /^GDELT search failed/i.test(data.stop_reason) ? gdeltFailure(data.stop_reason) : data.stop_reason;
    html += '<section class="stop-reason"><h2>Comparison stopped</h2><p>' + textAsHtml(reason) + '</p></section>';
  }
  if (data.summary || cats.length){
    const refs = data.summary_supporting_articles || [];
    const support = refs.length ? refs : cats.flatMap(category => (category.supporting_articles || [])
      .map(({ citation_id, coverage, ...article }) => article));
    const summary = data.summary ? mappedReportText('overview', data.summary, support, byUrl, colorFor,
      { citations: refs, metadata: data.summary_sentences }) : '';
    html += '<section class="overview" id="overview" aria-labelledby="overviewHeading"><h2 id="overviewHeading">What we found</h2>' +
      sectionViews(data, data.quick_summary ?
        '<p class="quick-only">' + textAsHtml(data.quick_summary) + '</p><div class="full-only">' + summary + '</div>' :
        summary) + '</section>';
  }
  html += '<div id="report-sections">';
  html += '<section class="findings" aria-labelledby="findingsHeading"><h2 id="findingsHeading">How the articles differ</h2>';
  if (!cats.length){
    html += '<p class="empty">' + (data.stop_reason ? 'There are no results for this comparison.' :
      'We did not find any clear, important differences in how these articles explain the story.') + '</p>';
  }
  cats.forEach((category, index) => {
    const number = index + 1;
    const id = 'finding-' + number;
    const description = CATEGORY_DESCRIPTIONS[category.key];
    const refs = category.supporting_articles || [];
    const title = '<span class="finding-number">' + String(number).padStart(2, '0') + '</span>' + escapeHtml(categoryTitle(category));
    html += '<section class="finding" id="' + id + '" aria-labelledby="findingHeading-' + number + '">' +
      '<h3 id="findingHeading-' + number + '"><span class="quick-only finding-title">' + title + '</span>' +
      '<button type="button" class="finding-heading full-only" aria-expanded="false" aria-controls="' + id + '-body">' + title + '</button></h3>' +
      '<p class="quick-only finding-body"><strong>' + textAsHtml(findingLead(category.paragraph, category.sentences)) + '</strong></p>' +
      '<div class="finding-content" id="' + id + '-body" hidden>' +
      (description ? '<p class="finding-description">' + escapeHtml(description) + '</p>' : '') +
      mappedReportText(id, category.paragraph, refs, byUrl, colorFor, { finding: true, metadata: category.sentences }) + '</div></section>';
  });
  html += '</section>';
  if (comparisons.length){
    html += '<section class="article-library"><h2>Articles compared</h2>' +
      '<p class="section-note">Other articles about this story, grouped by country. Some helped explain a difference; others did not.</p>';
    const groups = [...groupArticlesByCountry(comparisons)].sort(([a], [b]) => a.localeCompare(b));
    groups.forEach(([country, countryArticles]) => {
      html += '<details class="country"><summary>' + escapeHtml(country) + ' <span>(' + countryArticles.length + ')</span></summary>' +
        reportArticles(countryArticles) + '</details>';
    });
    html += '</section>';
  }
  if (data.structural_note){
    html += '<footer class="report-note">' + textAsHtml(data.structural_note) + '</footer>';
  }
  resultsEl.innerHTML = html + '</div></article>';
  mountTextMaps();
  if (data.summary){
    renderConversationContext(data);
    globalThis.ClearFrameComic?.mount($('#overview-comic'), {
      data, getApiKey:() => keyEl.value.trim(), focusKey:focusApiKey, onChange:updatePrintAvailability,
    });
  }
  updateMemeControls();
  updatePerspectiveControls();
  if (data.perspective_map && data.summary) renderPerspectiveMap(data);
  if (data.meme_view && ClearFrameMemes.itemIds(data).length) void renderMemeCards(data);
  const hash = globalThis.location?.hash;
  if (hash && /^#finding-\d+$/.test(hash)) openFinding(hash.slice(1));
}

function setFindingOpen(button, open){
  button.setAttribute('aria-expanded', String(open));
  $('#' + button.getAttribute('aria-controls')).hidden = !open;
}

function openFinding(id){
  const button = $('#' + id + ' .finding-heading');
  if (button) setFindingOpen(button, true);
}

function showSectionMode(mode){
  const modes = sectionViewModes();
  if (!modes.includes(mode)) return;
  reportMode = mode;
  $('#overview-detail').hidden = mode !== 'high';
  for (const option of modes){
    const selected = option === mode;
    const button = $('#overview-tab-' + option);
    button.setAttribute('aria-selected', String(selected));
    button.tabIndex = selected ? 0 : -1;
    $('#overview-' + option).hidden = !selected;
  }
  const showMap = mode === 'middle';
  $('#comparison-report').classList.toggle('report--map', showMap);
  $('#report-sections').hidden = mode !== 'high';
  const container = $('#overview-map');
  if (showMap && !container.firstChild){
    globalThis.ClearFramePerspectives?.render(container, null, { articles: latestResults.analysis_articles });
  }
  updateMemeControls();
  updatePerspectiveControls();
}

function updatePrintAvailability(){
  const eligible = new Set(latestResults ? ClearFrameMemes.itemIds(latestResults) : []);
  const showingMap = reportMode === 'middle';
  const pendingMeme = reportMode === 'low' && [...eligible].some(id => !renderedMemes.has(id));
  const pendingMap = showingMap && perspectiveState !== 'ready';
  const pendingComic = reportMode === 'comic' && !latestResults?.comic_view;
  printResultsBtn.disabled = !latestResults || pendingMeme || pendingMap || pendingComic;
}

function updateMemeControls(){
  const available = latestResults && ClearFrameMemes.itemIds(latestResults).length > 0;
  const busy = memeState === 'generating' || memeState === 'loading';
  $("#regenerateMemes").hidden = reportMode !== 'low' || !latestResults?.meme_view;
  $("#regenerateMemes").disabled = busy;
  if (available){
    $('#overview-meme-controls').hidden = memeState === 'ready';
    $('#overview-generate-memes').disabled = busy;
    $('#overview-generate-memes').textContent = memeState === 'error' ? 'Try again' : 'Generate memes';
    $('#overview-meme-privacy').hidden = busy;
    const status = $('#overview-meme-status');
    status.textContent = memeState === 'generating' ? 'Writing and reviewing your memes…' :
      memeState === 'loading' ? 'Adding captions…' : memeState === 'error' ? memeError : '';
    status.dataset.state = memeState;
  }
  updatePrintAvailability();
}

function updatePerspectiveControls(){
  const busy = perspectiveState === 'generating';
  const hasConversation = latestResults?.perspective_map?.version === 3;
  $('#regeneratePerspectives').hidden = reportMode !== 'middle' || !hasConversation;
  $('#regeneratePerspectives').disabled = busy;
  if (latestResults?.summary){
    $('#perspectiveControls').hidden = hasConversation && perspectiveState === 'ready';
    $('#generatePerspectives').hidden = busy || hasConversation;
    $('#generatePerspectives').textContent = perspectiveState === 'error' ? 'Try again' : 'Generate conversation';
    $('#perspectivePrivacy').hidden = busy || hasConversation;
    $('#perspectiveStatus').textContent = busy ? 'Generating the conversation…' :
      perspectiveState === 'error' ? perspectiveError : '';
    $('#perspectiveStatus').dataset.state = perspectiveState;
  }
  updatePrintAvailability();
}

function renderConversationContext(data){
  // Older saved reports have the overview but no conversation introduction.
  const introduction = data.perspective_map?.context?.trim?.() || Array.from(
    new Intl.Segmenter('en', { granularity: 'sentence' }).segment(data.summary),
    part => part.segment
  ).slice(0, 2).join('');
  $('#conversationContext').textContent = introduction.trim();
}

function renderPerspectiveMap(data){
  try {
    ClearFramePerspectives.render($('#overview-map'), data.perspective_map);
    perspectiveState = 'ready'; perspectiveError = '';
  } catch (_error){
    perspectiveState = 'error'; perspectiveError = 'This map could not be displayed. Try generating it again. Your other results are still available.';
  }
  updatePerspectiveControls();
}

async function generatePerspectiveMap({ apiKey = keyEl.value.trim(), regenerate = false } = {}){
  const data = latestResults;
  if (!data?.summary || perspectiveState === 'generating') return;
  const previous = data.perspective_map;
  if (previous?.version === 3 && !regenerate){ renderPerspectiveMap(data); return; }
  if (!apiKey){
    perspectiveState = 'error'; perspectiveError = 'Enter your OpenAI key to generate the conversation.';
    updatePerspectiveControls(); focusApiKey(); return;
  }
  const controller = new AbortController();
  perspectiveController = controller;
  const version = ++perspectiveVersion;
  perspectiveState = 'generating'; perspectiveError = ''; updatePerspectiveControls();
  const results = { summary: data.summary, categories: data.categories, summary_supporting_articles: data.summary_supporting_articles,
    analysis_articles: data.analysis_articles };
  if (data.llm_analysis) results.llm_analysis = {
    source_extraction: data.llm_analysis.source_extraction,
    pair_extractions: data.llm_analysis.pair_extractions,
  };
  try {
    const response = await fetch('/perspectives', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ results, api_key: apiKey }), signal: controller.signal,
    });
    const payload = await response.json().catch(() => ({}));
    if (latestResults !== data || version !== perspectiveVersion) return;
    const oldMapResponse = response.ok && Array.isArray(payload.perspective_map?.perspectives);
    if (!response.ok || oldMapResponse){
      perspectiveState = 'error';
      perspectiveError = oldMapResponse || response.status === 404 ?
        'The ClearFrame server is running an older version. Restart app.py, then try again.' :
        payload.error || 'Could not generate the conversation. Try again.';
      updatePerspectiveControls(); return;
    }
    const view = ClearFramePerspectives.validateConversationMap(payload.perspective_map);
    data.perspective_map = view;
    renderConversationContext(data);
    renderPerspectiveMap(data);
  } catch (_error){
    if (controller.signal.aborted || latestResults !== data || version !== perspectiveVersion) return;
    perspectiveState = 'error'; perspectiveError = 'Could not generate the conversation. Check your connection and OpenAI key, then try again.';
    updatePerspectiveControls();
  } finally {
    if (perspectiveController === controller) perspectiveController = null;
  }
}

async function renderMemeCards(data){
  const version = ++memeRenderVersion;
  memeState = 'loading'; updateMemeControls();
  try {
    const catalog = await ClearFrameMemes.catalog();
    if (latestResults !== data || version !== memeRenderVersion) return;
    let view;
    try { view = ClearFrameMemes.validate(data.meme_view, data, catalog.templates); }
    catch (error) { delete data.meme_view; throw error; }
    const byId = new Map(catalog.templates.map(template => [template.id, template]));
    const cards = await Promise.all(view.items.map(async item => {
      const image = await ClearFrameMemes.render(item, byId.get(item.template_id));
      return { id: item.id, html: '<figure class="meme-card"><a href="#' + escapeAttribute(item.id) + '" data-high-section="' + escapeAttribute(item.id) +
        '" title="Read the full explanation"><img src="' + image + '" alt="' + escapeAttribute(item.alt_text) +
        '"></a><figcaption>' + escapeHtml(item.sentence) + '</figcaption></figure>' };
    }));
    if (latestResults !== data || version !== memeRenderVersion) return;
    data.meme_view = view;
    cards.forEach(card => {
      renderedMemes.add(card.id);
      $('#' + card.id + '-meme').innerHTML = card.html;
    });
    memeState = 'ready'; updateMemeControls();
  } catch (error) {
    if (latestResults !== data || version !== memeRenderVersion) return;
    memeState = 'error'; memeError = error.message || 'The memes could not be displayed. Try again.';
    updateMemeControls();
  }
}

async function generateMemes({ apiKey = keyEl.value.trim(), regenerate = false } = {}){
  const data = latestResults;
  if (!data || !ClearFrameMemes.itemIds(data).length || memeState === 'generating' || memeState === 'loading') return;
  if (data.meme_view && !regenerate){ await renderMemeCards(data); return; }
  if (!apiKey){
    memeState = 'error'; memeError = 'Enter your OpenAI key on the left, then choose Try again to make memes.';
    updateMemeControls(); focusApiKey(); return;
  }
  const controller = new AbortController();
  memeController = controller;
  const version = ++memeRenderVersion;
  memeState = 'generating'; memeError = ''; updateMemeControls();
  // Only the finished summary and supporting references leave the browser.
  const results = { summary: data.summary, categories: data.categories, structural_note: data.structural_note };
  try {
    const response = await fetch('/memes', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ results, api_key: apiKey }), signal: controller.signal,
    });
    const payload = await response.json();
    if (latestResults !== data || version !== memeRenderVersion) return;
    if (!response.ok) throw new Error(payload.error || 'Could not make memes. Try again.');
    data.meme_view = payload.meme_view;
    await renderMemeCards(data);
  } catch (error) {
    if (controller.signal.aborted || latestResults !== data || version !== memeRenderVersion) return;
    memeState = 'error'; memeError = 'Could not make memes. Check your connection and OpenAI key, then try again. Your full results are still available.';
    updateMemeControls();
  } finally {
    if (memeController === controller) memeController = null;
  }
}

$("#regenerateMemes").onclick = () => { void generateMemes({ regenerate: true }); };
$('#regeneratePerspectives').onclick = () => { void generatePerspectiveMap({ regenerate: true }); };
function setTextDetail(value){
  const slider = $('#text-detail');
  const quick = value === '0';
  slider.value = value;
  slider.setAttribute('aria-valuetext', quick ? 'Quick impression' : 'Full text');
  $('#comparison-report').classList.toggle('report--quick', quick);
}

resultsEl.addEventListener('input', event => {
  if (event.target.id === 'text-detail') setTextDetail(event.target.value);
});

resultsEl.addEventListener('click', event => {
  const detail = event.target.closest('[data-detail]');
  if (detail){ setTextDetail(detail.dataset.detail); return; }
  const tab = event.target.closest('[data-section-mode]');
  if (tab){ showSectionMode(tab.dataset.sectionMode); return; }
  const button = event.target.closest('.finding-heading');
  if (button){ setFindingOpen(button, button.getAttribute('aria-expanded') !== 'true'); return; }
  const link = event.target.closest('[data-high-section]');
  if (link){
    event.preventDefault();
    showSectionMode('high');
    setTextDetail('1');
    const id = link.dataset.highSection;
    if (id !== 'overview') openFinding(id);
    $('#' + id).scrollIntoView();
    $(id === 'overview' ? '#overview-tab-high' : '#' + id + ' .finding-heading').focus({ preventScroll: true });
    return;
  }
  if (event.target.closest('[data-generate-memes]')) void generateMemes({ regenerate: true });
  if (event.target.closest('[data-generate-perspectives]')) void generatePerspectiveMap({ regenerate: true });
});
resultsEl.addEventListener('keydown', event => {
  const tab = event.target.closest('[data-section-mode]');
  if (!tab) return;
  let mode;
  const modes = sectionViewModes();
  if (event.key === 'ArrowRight' || event.key === 'ArrowLeft'){
    const step = event.key === 'ArrowRight' ? 1 : -1;
    mode = modes[(modes.indexOf(tab.dataset.sectionMode) + step + modes.length) % modes.length];
  }
  else if (event.key === 'Home') mode = 'high';
  else if (event.key === 'End') mode = 'low';
  else return;
  event.preventDefault(); showSectionMode(mode);
  $('#' + tab.dataset.section + '-tab-' + mode).focus();
});
saveResultsBtn.onclick = () => {
  if (!latestResults) return;
  const results = exportResults(latestResults);
  const url = URL.createObjectURL(new Blob([JSON.stringify(results, null, 2) + '\n'], {type:'application/json'}));
  const link = document.createElement('a');
  link.href = url; link.download = 'results.json'; document.body.appendChild(link); link.click(); link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
};

// Imported details belong in the download only, never in generation requests.
const importedAnalysis = new WeakMap();

function exportResults(data){
  return importedAnalysis.has(data) ? { ...data, llm_analysis: importedAnalysis.get(data) } : data;
}

function parseResultsFile(text){
  const invalid = () => { throw new Error('This file does not contain readable ClearFrame results. Choose results.json or a saved ClearFrame run.'); };
  const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const readText = value => {
    if (value == null) return '';
    if (typeof value !== 'string') invalid();
    return value;
  };
  const readList = value => {
    if (value == null) return [];
    if (!Array.isArray(value)) invalid();
    return value;
  };
  const readArticle = article => {
    if (!isObject(article)) invalid();
    const citation = article.citation_id;
    if (citation != null && typeof citation !== 'string' && typeof citation !== 'number') invalid();
    return {
      title: readText(article.title), url: readText(article.url),
      outlet: readText(article.outlet), source_country: readText(article.source_country),
      role: readText(article.role), citation_id: citation ?? '',
    };
  };
  let data;
  try { data = JSON.parse(text.replace(/^\uFEFF/, '')); }
  catch (_err) { throw new Error('This file could not be read. Choose a valid .json results file.'); }
  if (!isObject(data)) invalid();
  const rawRun = Object.hasOwn(data, 'synthesis');
  const content = rawRun ? data.synthesis : data;
  if (!isObject(content) || !['summary', 'categories', 'stop_reason', 'analysis_articles'].some(key => Object.hasOwn(content, key))) invalid();
  const categoryData = content.categories ?? [];
  const pairs = rawRun ? readList(data.pair_analyses) : [];
  const pairsByUrl = new Map();
  pairs.forEach(pair => {
    if (!isObject(pair)) invalid();
    const url = pair.article_reference?.url;
    if (typeof url === 'string' && url.trim()) pairsByUrl.set(url.trim(), pair.category_answers);
  });
  let entries;
  if (Array.isArray(categoryData)) entries = categoryData.map(category => ['', category]);
  else if (isObject(categoryData)) entries = Object.entries(categoryData);
  else invalid();
  const categories = entries.map(([key, category]) => {
    if (!isObject(category) || typeof category.paragraph !== 'string') invalid();
    const categoryKey = readText(category.key ?? key);
    const sentences = readSentenceMetadata(category.paragraph, category.sentences);
    return {
      key: categoryKey, label: readText(category.label),
      paragraph: category.paragraph,
      ...(sentences ? { sentences } : {}),
      supporting_articles: readList(category.supporting_articles).map(article => {
        const reference = readArticle(article);
        const coverage = article.coverage ?? pairsByUrl.get(reference.url.trim())?.[categoryKey]?.comparison_article?.analysis;
        if (typeof coverage === 'string' && coverage.trim()) reference.coverage = coverage.trim();
        return reference;
      }),
    };
  });
  let articles = readList(content.analysis_articles).map(readArticle);
  if (rawRun){
    const plan = data.plan ?? {};
    if (!isObject(plan)) invalid();
    articles = [];
    const sourceUrl = readText(data.source_url);
    if (sourceUrl){
      articles.push(readArticle({
        title: readText(data.source_title) || 'Your article', url: sourceUrl,
        source_country: readText(plan.original_source_country), role: 'source',
      }));
    }
    const seen = new Set(articles.map(article => article.url));
    pairs.forEach(pair => {
      if (pair.article_reference == null) return;
      const article = readArticle(pair.article_reference);
      const identity = article.url || [article.title, article.outlet].filter(Boolean).join('|');
      if (!identity || seen.has(identity)) return;
      seen.add(identity);
      articles.push({ ...article, role: 'comparison' });
    });
  }
  const normalized = {
    summary: readText(content.summary), structural_note: readText(content.structural_note),
    stop_reason: readText(rawRun ? data.stop_reason : content.stop_reason), categories,
    summary_supporting_articles: readList(content.summary_supporting_articles).map(readArticle),
    analysis_articles: articles,
  };
  if (content.quick_summary) normalized.quick_summary = readText(content.quick_summary);
  const summarySentences = readSentenceMetadata(normalized.summary, content.summary_sentences);
  if (summarySentences) normalized.summary_sentences = summarySentences;
  if (isObject(data.llm_analysis)) importedAnalysis.set(normalized, data.llm_analysis);
  else if (rawRun) importedAnalysis.set(normalized, {
    source_extraction: data.source_analysis || {}, pair_extractions: pairs, category_synthesis: content,
  });
  // Preserve optional meme data; the catalog validator checks it before rendering.
  if (Object.hasOwn(data, 'meme_view')) normalized.meme_view = data.meme_view;
  if (Object.hasOwn(data, 'perspective_map')) normalized.perspective_map = data.perspective_map;
  if (Object.hasOwn(data, 'comic_view')) normalized.comic_view = data.comic_view;
  if (Object.hasOwn(data, 'socratic_conversation')) normalized.socratic_conversation = data.socratic_conversation;
  return normalized;
}

async function importResultsFile(file){
  if (!file) return;
  importStatus.hidden = false;
  importStatus.dataset.state = '';
  if (running){
    importStatus.textContent = 'Wait for the current comparison to finish before opening a file.';
    resultsFileInput.value = '';
    return;
  }
  const generation = ++runGeneration;
  importStatus.textContent = 'Opening ' + file.name + '...';
  try {
    if (!/\.json$/i.test(file.name)) throw new Error('Choose a .json file, such as results.json or a saved ClearFrame run.');
    if (file.size > 20 * 1024 * 1024) throw new Error('Choose a results file smaller than 20 MB.');
    const text = await file.text();
    if (generation !== runGeneration || running) return;
    const data = parseResultsFile(text);
    renderResults(data);
    $('#progress').hidden = true;
    importStatus.textContent = 'Opened ' + file.name + '.';
    importStatus.hidden = true;
    setStatus('ok', importStatus.textContent);
    resultsEl.focus();
  } catch (err) {
    if (generation !== runGeneration || running) return;
    importStatus.dataset.state = 'error';
    importStatus.textContent = err.message || 'This file could not be opened. Try another saved results file.';
  } finally {
    if (generation === runGeneration) resultsFileInput.value = '';
  }
}

resultsFileInput.addEventListener('change', () => importResultsFile(resultsFileInput.files[0]));

function labelCategory(key){
  return String(key || "").replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase());
}

function escapeHtml(s){
  return String(s == null ? "" : s)
    .replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
}

function escapeAttribute(s){
  return escapeHtml(s).replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function safeHttpUrl(value){
  try {
    const parsed = new URL(String(value || ""));
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : "";
  } catch (_err) {
    return "";
  }
}

function textAsHtml(s){
  return escapeHtml(s).replace(/\r?\n/g, "<br>");
}

// Dispatch a single decoded SSE event to the right renderer.
function showRunError(message){
  if (currentStep === 3 && /GDELT/i.test(message)) showGdeltFailure(message);
  else renderProgress('error', message);
  setStatus("err", "Comparison interrupted.");
  resultsEl.innerHTML = '';
}

function handleMsg(msg, apiKey){
  if (msg.type === "line") appendLine(msg.text);
  else if (msg.type === "result"){
    const endedEarly = currentStep > 0 && currentStep < progressSteps.length &&
      !msg.data.summary && !msg.data.categories?.length;
    const reason = msg.data.stop_reason || (endedEarly ? 'No suitable articles were available to compare.' : '');
    if (/^GDELT search failed/i.test(reason)) showGdeltFailure(reason);
    else renderProgress(reason ? 'stopped' : 'complete', reason);
    if (currentStep === 3 && /^No GDELT candidates/i.test(reason)) $('#stepStatus-3').textContent = 'No matches';
    renderResults(msg.data);
    setStatus(reason ? "err" : "ok", reason ? "Comparison stopped." : "Results");
    if (apiKey && !reason){
      void generateMemes({ apiKey });
      void generatePerspectiveMap({ apiKey });
    }
  }
  else if (msg.type === "error"){ appendLine("ERROR: " + msg.text); showRunError(msg.text); }
  else if (msg.type === "done"){
    if (!latestResults && dot.className.includes("run")) showRunError("The comparison ended without results. Please try again.");
  }
}

// Read the streaming SSE response body, parsing "data: â€¦\n\n" frames as they
// arrive. We use fetch (not EventSource) so the key can go in the POST body.
async function streamRun(url, apiKey){
  const resp = await fetch("/run", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url, api_key: apiKey }),
  });
  if (!resp.ok || !resp.body) throw new Error("HTTP " + resp.status);

  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  while (true){
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let sep;
    while ((sep = buf.indexOf("\n\n")) !== -1){
      const frame = buf.slice(0, sep);
      buf = buf.slice(sep + 2);
      const data = frame.split("\n")
        .filter(l => l.startsWith("data:"))
        .map(l => l.slice(5).trim())
        .join("");
      if (data){
        const message = JSON.parse(data);
        handleMsg(message, apiKey);
        // The server may keep the HTTP connection alive after its final event.
        if (message.type === 'done'){
          await reader.cancel();
          reader.releaseLock();
          return;
        }
      }
    }
  }
}

$("#form").addEventListener("submit", async e => {
  e.preventDefault();
  if (running) return;
  const url = $("#url").value.trim();
  const apiKey = keyEl.value.trim();
  if (!url) return;
  if (!apiKey){ setStatus("err", "Enter your OpenAI key to compare articles."); keyEl.focus(); return; }

  // A new run takes precedence over a file still being read.
  runGeneration += 1;
  globalThis.ClearFrameComic?.clear();
  clearTextMaps();
  if (perspectiveController) perspectiveController.abort();
  perspectiveController = null; perspectiveVersion += 1;
  perspectiveState = 'idle'; perspectiveError = '';
  globalThis.ClearFramePerspectives?.clear();
  if (memeController) memeController.abort();
  memeRenderVersion += 1;
  memeState = 'idle'; memeError = '';
  reportMode = 'high'; renderedMemes.clear();
  importStatus.hidden = true;
  resultsFileInput.value = '';
  try {
    if (rememberEl.checked) localStorage.setItem(KEY_STORE, apiKey);
    else localStorage.removeItem(KEY_STORE);
  } catch (_err) { /* The comparison can run even when browser storage is blocked. */ }

  rawLog = "";
  $('#copyLog').hidden = true;
  startProgress();
  latestResults = null;
  showReader();
  $("#resultsBar").hidden = true;
  saveResultsBtn.disabled = true;
  $("#regenerateMemes").hidden = true;
  $('#regeneratePerspectives').hidden = true;
  copyResultsBtn.disabled = true;
  printResultsBtn.disabled = true;
  resultsEl.innerHTML = '';
  $("#progressSummary").focus();
  running = true; goBtn.disabled = true;
  resultsFileInput.disabled = true;
  setStatus("run", "Comparing articles…");

  try {
    await streamRun(url, apiKey);
    if (!latestResults && dot.className.includes("run")) showRunError("The connection closed before results arrived. Please try again.");
  } catch (err) {
    showRunError("The connection was interrupted. Check that the server is still running and try again.");
  } finally {
    running = false; goBtn.disabled = false;
    resultsFileInput.disabled = false;
  }
});

