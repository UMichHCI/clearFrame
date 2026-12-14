// The website and the packaged extension both load this tracker.
const progressNode = selector => document.querySelector(selector);
let rawLog = "";
progressNode('#copyLog').onclick = () => navigator.clipboard.writeText(rawLog);

const progressSteps = [
  ['Read your article', 'Extract the headline, publication date and article text from the article.'],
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
  rawLog = "";
  progressNode('#copyLog').hidden = true;
  currentStep = 1;
  progressNode('#progress').hidden = false;
  progressNode('#progress').open = true;
  // Keep these nodes in place as updates arrive so open steps and keyboard focus survive.
  progressNode('#progressSteps').innerHTML = progressSteps.map(([label, explanation], index) => {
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
  progressNode('#progressTitle').textContent = complete ? 'Comparison complete' : active ? progressSteps[currentStep - 1][0] :
    state === 'stopped' ? 'Comparison stopped' : 'Comparison interrupted';
  progressNode('#progressNote').textContent = complete ? 'All ' + progressSteps.length + ' steps finished.' :
    note || 'Step ' + currentStep + ' of ' + progressSteps.length + ' · Select a step for details.';
  progressSteps.forEach((_, index) => {
    const n = index + 1;
    const done = complete || n < currentStep;
    const current = !done && n === currentStep;
    const step = progressNode('#step-' + n);
    step.className = done ? 'complete' : current ? state : 'waiting';
    step.setAttribute('aria-current', current ? 'step' : 'false');
    progressNode('#marker-' + n).textContent = done ? '✓' : current && stopped ? '!' : n;
    progressNode('#stepStatus-' + n).textContent = current && stopped ? (state === 'error' ? 'Failed' : 'Stopped') : '';
  });
  if (complete) progressNode('#progress').open = false;
  if (stopped){
    progressNode('#progress').open = true;
    progressNode('#stepDetails-' + currentStep).open = true;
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
  progressNode('#stepStatus-3').textContent = 'GDELT search failed';
  progressNode('#stepUpdate-3').textContent = gdeltFailure(reason);
}

function appendLine(text){
  rawLog += text + "\n";
  progressNode('#copyLog').hidden = false;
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
      progressNode('#stepStatus-3').textContent = message;
      progressNode('#stepUpdate-3').textContent = message;
    } else if (/before retry/.test(text)){
      progressNode('#stepStatus-3').textContent += ' Retrying…';
    } else if (found){
      progressNode('#stepStatus-3').textContent = found[1] === '0' ? 'No matches' : '';
      progressNode('#stepUpdate-3').textContent = 'GDELT found ' + found[1] + ' matching ' + (found[1] === '1' ? 'article.' : 'articles.');
    } else if (/\[STOP\] GDELT search failed/.test(text)) showGdeltFailure(text);
  }
  const extracted = text.match(/^\s*Extracted (\d+) characters\./);
  if (extracted) progressNode('#stepUpdate-1').textContent = 'Read ' + Number(extracted[1]).toLocaleString() + ' characters from your article.';
  const downloads = text.match(/^\s*Metadata deduplication kept (\d+)\/(\d+)/);
  if (downloads) progressNode('#stepUpdate-4').textContent = 'Checking ' + downloads[1] + ' distinct links from ' + downloads[2] + ' search results.';
  const removed = text.match(/^\s*Removed (\d+) near-duplicate article/);
  if (removed) progressNode('#stepUpdate-5').textContent = 'Removed ' + removed[1] + (removed[1] === '1' ? ' near duplicate.' : ' near duplicates.');
  const counts = text.match(/^\s*(\d+)\/(\d+) candidate\(s\) passed/);
  if (counts) progressNode('#stepUpdate-6').textContent = counts[1] + ' of ' + counts[2] + ' articles covered the same event.';
  const selected = text.match(/^\s*Selected (\d+)\/(\d+) relevant article/);
  if (selected) progressNode('#stepUpdate-7').textContent = 'Selected ' + selected[1] + ' of ' + selected[2] + ' relevant articles.';
  const compared = text.match(/^\s*\[9\/9\].*from (\d+) pair extraction/);
  if (compared) progressNode('#stepUpdate-8').textContent = 'Compared your article with ' + compared[1] + (compared[1] === '1' ? ' other article.' : ' other articles.');
  const findings = text.match(/^\s*Produced (\d+) category paragraph/);
  if (findings) progressNode('#stepUpdate-9').textContent = 'Summarized ' + findings[1] + (findings[1] === '1' ? ' difference.' : ' differences.');
}
