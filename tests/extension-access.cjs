// Run with Node and playwright-core against a recent Chromium build.
const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const {chromium} = require('playwright-core');

test('the toolbar grants access to a new article while the panel remains open', async t => {
  const extension = path.resolve(__dirname, '../extension');
  const context = await chromium.launchPersistentContext('', {
    headless: true, channel: 'chromium', executablePath: process.env.CHROMIUM_PATH,
    args: ['--enable-unsafe-extension-debugging', '--disable-extensions-except=' + extension,
      '--load-extension=' + extension],
  });
  t.after(() => context.close());
  context.setDefaultTimeout(6000);
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const id = new URL(worker.url()).host;
  const panel = await context.newPage();
  await panel.goto('chrome-extension://' + id + '/panel.html');
  await panel.evaluate(() => {
    window.fetch = async (url, options) => {
      if (url.endsWith('/api/reports/delete')){
        window.deleted = JSON.parse(options.body);
        return Response.json({deleted:1});
      }
      if (url.endsWith('/api/analyze')){
        window.submitted = JSON.parse(options.body);
        return Response.json({job_id: 'a'.repeat(48)});
      }
      if (url.includes('/api/jobs/')){
        return Response.json({status: window.finished ? 'complete' : 'running', step:3,
          lines:['[1/9] Reading', 'Extracted 1000 characters.', '[3/9] Searching']});
      }
      return Response.json({summary:'Short overview.', articles:8, countries:4,
        categories:[{title:'Hidden category',lead:'Hidden opening.'}]});
    };
  });
  const page = await context.newPage();
  const url = 'https://news.example/story';
  const paragraph = 'An example paragraph with a description of the story, the people involved, and their perspectives.';
  await page.route(url, route => route.fulfill({contentType: 'text/html',
    body: '<title>Sample headline</title><article><h1>Sample headline</h1>' +
      ('<p>' + paragraph + '</p>').repeat(10) + '</article>'}));
  await page.goto(url);
  await page.bringToFront();
  const analyze = () => panel.evaluate(() => document.getElementById('analyze').click());
  await analyze();
  await panel.waitForFunction(() => document.getElementById('status').textContent.includes('needs access'));
  assert.equal(await panel.evaluate(() => window.submitted), undefined);

  const browser = await context.browser().newBrowserCDPSession();
  const {targetInfos} = await browser.send('Target.getTargets', {filter: [{type:'tab'}]});
  const {targetId} = targetInfos.find(tab => tab.url === url);
  await browser.send('Extensions.triggerAction', {id, targetId});
  await panel.waitForFunction(async () => {
    const [tab] = await chrome.tabs.query({active:true, currentWindow:true});
    return Boolean(tab.url);
  });
  await analyze();
  await panel.waitForFunction(() => Boolean(window.submitted));
  const article = await panel.evaluate(() => window.submitted);
  assert.equal(article.url, url);
  assert.ok(article.text.includes(paragraph));
  await panel.waitForFunction(() => document.querySelector('#progressTitle').textContent === 'Find related coverage');
  assert.equal(await panel.locator('#progressSteps details').count(), 9);
  assert.match(await panel.locator('#stepUpdate-1').textContent(), /characters/);
  await panel.evaluate(() => { window.finished = true; });
  await panel.waitForSelector('#full');
  assert.equal(await panel.locator('#progress').getAttribute('open'), null);
  assert.match(await panel.locator('#findings').innerText(), /Short overview/);
  assert.doesNotMatch(await panel.locator('#findings').innerText(), /Hidden|How the articles differ/);
  await panel.bringToFront();
  await panel.click('#settings');
  await panel.click('#deleteHistory');
  await panel.getByRole('button', {name:'Cancel'}).click();
  assert.equal(await panel.evaluate(() => window.deleted), undefined);
  assert.ok(await panel.isVisible('#full'));
  await panel.click('#deleteHistory');
  await panel.click('.confirm-delete');
  await panel.waitForSelector('#start');
  assert.deepEqual(await panel.evaluate(() => window.deleted), {confirm:true});
  assert.deepEqual(await panel.evaluate(() => chrome.storage.local.get('job')), {});
  assert.equal(await panel.locator('#findings').innerText(), '');
});
