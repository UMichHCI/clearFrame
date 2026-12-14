importScripts('api.js');

// Let Chrome dispatch the toolbar action so it grants activeTab before opening
// the panel. Clicking again on a newly selected article should keep it open.
chrome.sidePanel.setPanelBehavior({openPanelOnActionClick: false});
chrome.action.onClicked.addListener(tab => {
  chrome.sidePanel.open({windowId: tab.windowId}).catch(console.error);
});

async function updateBadge(){
  const {job} = await chrome.storage.local.get('job');
  if (!job) return;
  try {
    const {status} = await request(job.server, '/api/jobs/' + job.id);
    const current = (await chrome.storage.local.get('job')).job;
    if (current?.id !== job.id) return;
    if (status !== 'running') await chrome.alarms.clear('progress');
    await chrome.action.setBadgeBackgroundColor({color: '#1a6353'});
    await chrome.action.setBadgeText({text: status === 'running' ? '...' : status === 'complete' ? 'OK' : '!'});
  } catch {
    await chrome.action.setBadgeText({text: '!'});
    await chrome.alarms.clear('progress');
  }
}

chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === 'progress') void updateBadge();
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.job) return;
  if (changes.job.newValue){
    chrome.alarms.create('progress', {periodInMinutes: 1});
    void updateBadge();
  } else {
    chrome.alarms.clear('progress');
    chrome.action.setBadgeText({text: ''});
  }
});
