const $ = id => document.getElementById(id);
let shownLines = 0;
let server, active, timer;

function settings(open){
  $('setup').hidden = !open;
  $('settings').setAttribute('aria-expanded', String(open));
}

$('settings').onclick = () => settings($('setup').hidden);
$('setup').onsubmit = async event => {
  event.preventDefault();
  try {
    const url = new URL($('server').value);
    if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost','127.0.0.1'].includes(url.hostname)))
        || url.pathname !== '/' || url.search || url.hash || url.username || url.password){
      throw new Error('Enter an HTTPS server origin or local address.');
    }
    if (!await chrome.permissions.request({origins: [url.protocol + '//' + url.hostname + '/*']})){
      throw new Error('Allow access to your ClearFrame server to connect.');
    }
    if (url.origin !== server) await reset();
    server = url.origin;
    await chrome.storage.local.set({server});
    await chrome.storage.session.set({access: {server, password: $('password').value}});
    $('password').value = '';
    settings(false);
    await init();
  } catch (err){ $('status').textContent = err.message; }
};

async function reset(){
  clearTimeout(timer);
  active = null;
  await chrome.storage.local.remove('job');
  for (const id of ['source','headline','counts','findings','progressSteps','progressTitle','progressNote']){
    $(id).replaceChildren();
  }
  rawLog = '';
  $('full').removeAttribute('href');
  $('report').hidden = true;
  $('start').hidden = false;
  $('status').textContent = '';
}
$('reset').onclick = reset;
setupHistoryDeletion({
  server: () => server,
  remove: (path, body) => request(server, path, body),
  async onDeleted(message){
    await reset();
    settings(false);
    $('status').textContent = message;
    $('analyze').focus();
  },
});

async function currentTab(){
  const [tab] = await chrome.tabs.query({active: true, currentWindow: true});
  if (tab?.id == null || (tab.url && !/^https?:\/\//.test(tab.url))){
    throw new Error('Select a news article in a regular web tab.');
  }
  return tab;
}

function needAccess(){
  $('status').textContent = 'ClearFrame needs access to this tab. Click the ClearFrame icon in the browser toolbar, then choose Analyze this article again.';
  $('siteAccess').hidden = !chrome.permissions.addHostAccessRequest;
}

$('siteAccess').onclick = async () => {
  try {
    const tab = await currentTab();
    if (!tab.url){
      await chrome.permissions.addHostAccessRequest({tabId: tab.id});
      $('status').textContent = 'Approve the site access request in Chrome, then choose Analyze this article again.';
    } else {
      $('status').textContent = 'This tab is available. Choose Analyze this article again.';
    }
    $('siteAccess').hidden = true;
  } catch {
    needAccess();
  }
};

$('analyze').onclick = async () => {
  $('analyze').disabled = true;
  $('siteAccess').hidden = true;
  $('status').textContent = 'Reading the article…';
  try {
    const tab = await currentTab();
    // Chrome can withhold tab.url. Try the actual read before asking for access.
    let frame;
    try {
      [frame] = await chrome.scripting.executeScript({target: {tabId:tab.id}, files:['Readability.js','extract.js']});
    } catch (err){
      if (!tab.url || /cannot access|permission/i.test(err.message)) return needAccess();
      throw err;
    }
    const article = frame?.result;
    if (!article || article.text.length < 200) throw new Error('Too little article text was visible. Open the full story and retry.');
    const {job_id} = await request(server, '/api/analyze', article);
    if (!/^[a-f0-9]{48}$/.test(job_id)) throw new Error('Invalid server response.');
    const job = {server, id:job_id, title:article.title, source:new URL(article.url).hostname};
    await chrome.storage.local.set({job});
    watch(job);
  } catch (err){ $('status').textContent = err.message; }
  finally { $('analyze').disabled = false; }
};

function watch(job){
  clearTimeout(timer);
  active = job;
  $('start').hidden = true;
  $('report').hidden = false;
  $('full').hidden = true;
  shownLines = 0;
  startProgress();
  $('counts').textContent = '';
  $('source').textContent = job.source;
  $('headline').textContent = job.title;
  $('findings').replaceChildren();
  $('status').textContent = '';
  void poll(job);
}

async function poll(job){
  try {
    const status = await request(job.server, '/api/jobs/' + job.id);
    if (active !== job) return;
    const lines = status.lines || [];
    for (const line of lines.slice(shownLines)) appendLine(line);
    shownLines = lines.length;
    if (status.step > currentStep) appendLine('[' + status.step + '/9] Processing');
    if (status.status === 'failed'){
      renderProgress('error', 'Analysis stopped. Try a new comparison.');
      return;
    }
    if (status.status !== 'complete'){
      timer = setTimeout(() => poll(job), 3000);
      return;
    }
    const data = await request(job.server, '/api/reports/' + job.id + '/quick');
    if (active !== job) return;
    if (/^GDELT search failed/i.test(data.stop_reason)) showGdeltFailure(data.stop_reason);
    else renderProgress(data.stop_reason ? 'stopped' : 'complete', data.stop_reason);
    $('counts').textContent = data.articles + ' other articles · ' + data.countries + ' countries';
    const add = (tag, text) => {
      const node = document.createElement(tag);
      node.textContent = text;
      $('findings').append(node);
    };
    if (data.summary){
      add('h2', 'What we found');
      add('p', data.summary);
    } else if (!data.stop_reason){
      add('p', 'No overall summary is available. Open the full analysis for details.');
    }
    $('full').href = job.server + '/results/' + job.id;
    $('full').hidden = false;
    await chrome.action.setBadgeText({text:''});
  } catch (err){
    if (active !== job) return;
    if (err.status === 404){
      await reset();
      $('status').textContent = 'The previous analysis is no longer available.';
      return;
    }
    renderProgress('error', err.message + ' Reopen the panel to retry.');
  }
}

async function init(){
  const saved = await chrome.storage.local.get(['server','job']);
  server = saved.server || localServer;
  $('server').value = server;
  $('notice').textContent = 'Sends the article title, link, date and up to 8,000 characters to ' + server +
    ' for analysis with OpenAI, including a conversation, comic and memes. Reports are available for 30 days.';
  $('status').textContent = '';
  if (saved.job?.server === server) watch(saved.job);
}
void init();
