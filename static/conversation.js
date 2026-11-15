// A shared discussion, streamed one country at a time. Saved entirely with results.
globalThis.ClearFrameConversation = (() => {
  let dispose = () => {};
  function node(tag, className, text){
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text != null) element.textContent = text;
    return element;
  }
  function mount(container, { data, getApiKey, focusKey }){
    dispose(); container.replaceChildren();
    let active = true, busy = false, controller = null, currentRound = null;
    const saved = data.socratic_conversation;
    const state = saved && Array.isArray(saved.rounds) ? saved : {version:1, rounds:[], article_references:[]};
    let references = new Map((state.article_references || []).map(article => [article.id, article]));
    const allArticles = [...(data.analysis_articles || []), ...(data.summary_supporting_articles || []),
      ...(data.categories || []).flatMap(category => category.supporting_articles || [])];
    const countries = [...new Set(allArticles.map(article => (article.source_country || '').trim()).filter(Boolean))];
    const turnElements = new Map(), queueElements = new Map();
    const heading = node('header', 'socratic-heading');
    heading.append(node('h3', '', 'A conversation between perspectives'), node('p', '', 'Ask a question or challenge an assumption. Every country gets one turn, in a shuffled order, and can respond to earlier speakers. These voices are reconstructed from this comparison.'));
    const roster = node('div', 'socratic-roster'); roster.setAttribute('aria-label', 'Countries in the conversation');
    countries.forEach((country, index) => {
      const badge = node('span', 'socratic-country', country); badge.style.setProperty('--country-hue', String((index * 137.508 + 24) % 360)); roster.append(badge);
    });
    const toolbar = node('div', 'socratic-toolbar');
    const cost = node('p', '', countries.length + ' countries · ' + countries.length + ' model calls per question');
    const reset = node('button', '', 'New conversation'); reset.type = 'button'; toolbar.append(cost, reset);
    const log = node('div', 'socratic-log'); log.setAttribute('role', 'log'); log.setAttribute('aria-label', 'Conversation transcript'); log.setAttribute('aria-live', 'off');
    const status = node('p', 'socratic-status'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
    const form = node('form', 'socratic-composer');
    const label = node('label', '', 'Your question'); label.htmlFor = 'socratic-question';
    const input = node('textarea'); input.id = 'socratic-question'; input.rows = 3; input.maxLength = 10000; input.required = true;
    input.placeholder = 'Ask about a viewpoint, challenge its reasoning, or respond to the discussion…';
    input.setAttribute('aria-describedby', 'socratic-privacy');
    const privacy = node('p', 'socratic-privacy', 'Sending shares the analysis and conversation with OpenAI using your key. Each country makes one request; there are no automatic retries.'); privacy.id = 'socratic-privacy';
    const send = node('button', 'socratic-send', 'Send to all countries'); send.type = 'submit';
    form.append(label, input, privacy, send); container.append(heading, roster, toolbar, log, status, form);
    input.value = typeof state.draft === 'string' ? state.draft : '';

    function messageText(target, text){
      target.replaceChildren();
      String(text || '').split(/(\[article-\d+\])/g).forEach(part => {
        const id = /^\[(article-\d+)\]$/.exec(part)?.[1], article = references.get(id);
        const url = article && safeHttpUrl(article.url);
        if (!url) { target.append(document.createTextNode(part)); return; }
        const link = node('a', 'socratic-citation', '[' + id.slice(8) + ']');
        link.href = url; link.target = '_blank'; link.rel = 'noopener noreferrer'; link.title = article.title || 'Supporting article'; target.append(link);
      });
    }
    function addSources(target, turn){
      target.replaceChildren();
      const articles = (turn.article_ids || []).map(id => references.get(id)).filter(Boolean);
      target.hidden = !articles.length;
      if (!articles.length) return;
      target.append(node('summary', '', 'Sources'));
      const list = node('ul', 'article-list');
      articles.forEach(article => {
        const item = node('li'), url = safeHttpUrl(article.url);
        const title = node(url ? 'a' : 'span', '', article.title || article.outlet || 'Supporting article');
        if (url) { title.href = url; title.target = '_blank'; title.rel = 'noopener noreferrer'; }
        item.append(title, node('span', 'article-meta', [article.outlet, article.source_country].filter(Boolean).join(' / '))); list.append(item);
      });
      target.append(list);
    }
    function addTurn(roundElement, turn){
      const element = node('article', 'socratic-turn');
      element.style.setProperty('--country-hue', String((Math.max(0, countries.indexOf(turn.country)) * 137.508 + 24) % 360));
      const speaker = node('h5', '', turn.country); const text = node('div', 'socratic-response');
      const note = node('p', 'socratic-turn-status'); const sources = node('details', 'socratic-sources'); sources.hidden = true;
      element.append(speaker, text, note, sources); roundElement.append(element);
      const elements = {element, text, note, sources}; turnElements.set(turn, elements); updateTurn(turn); return elements;
    }
    function updateTurn(turn){
      const entry = turnElements.get(turn); if (!entry) return;
      const follow = log.scrollHeight - log.scrollTop - log.clientHeight < 90;
      messageText(entry.text, turn.text);
      entry.element.dataset.state = turn.status;
      entry.note.textContent = turn.status === 'streaming' ? 'Responding…' : turn.status === 'error' ? turn.error : turn.status === 'interrupted' ? 'This turn was interrupted and has not been retried.' : '';
      entry.note.hidden = !entry.note.textContent; addSources(entry.sources, turn);
      if (follow) log.scrollTop = log.scrollHeight;
    }
    function addRound(round, index){
      const element = node('section', 'socratic-round');
      element.append(node('h4', '', 'Round ' + (index + 1)));
      const user = node('article', 'socratic-user'); const text = node('p', '', round.question || '');
      user.append(node('h5', '', 'You'), text); element.append(user);
      const order = node('ol', 'socratic-order'); order.setAttribute('aria-label', 'Speaking order for round ' + (index + 1));
      element.append(order); queueElements.set(round, {element, order});
      (round.turns || []).forEach(turn => addTurn(element, turn));
      log.append(element); updateQueue(round);
    }
    function updateQueue(round){
      const entry = queueElements.get(round); if (!entry) return;
      entry.order.replaceChildren();
      (round.order || []).forEach(country => {
        const turn = round.turns.find(item => item.country === country);
        const item = node('li', '', country); item.dataset.state = turn?.status || 'waiting';
        if (turn?.status === 'streaming') item.setAttribute('aria-current', 'step');
        entry.order.append(item);
      });
      entry.order.hidden = !round.order?.length;
    }
    function refreshControls(){
      input.disabled = busy || !countries.length; send.disabled = busy || !countries.length; reset.disabled = busy || !state.rounds.length;
      send.textContent = busy ? 'Round in progress…' : 'Send to all countries';
    }
    function showHistory(){
      log.replaceChildren(); turnElements.clear(); queueElements.clear();
      if (!state.rounds.length) log.append(node('p', 'socratic-empty', 'The conversation will appear here. Try asking what justifies a position, where the perspectives disagree, or what would change their reasoning.'));
      state.rounds.forEach((round, index) => {
        round.turns ||= [];
        if (['starting', 'running'].includes(round.status)) round.status = 'interrupted';
        round.turns.forEach(turn => { if (turn.status === 'streaming') turn.status = 'interrupted'; });
        addRound(round, index);
      });
      status.textContent = !countries.length ? 'These results do not list any source countries.' : state.rounds.some(round => round.status === 'interrupted') ?
        'Saved replies are restored. An unfinished round was not resumed or retried.' : '';
      refreshControls();
    }
    function interrupt(round){
      if (!round || ['done', 'partial'].includes(round.status)) return;
      round.status = 'interrupted';
      round.turns.forEach(turn => { if (turn.status === 'streaming') { turn.status = 'interrupted'; updateTurn(turn); } });
      updateQueue(round);
    }
    function handle(event, round){
      if (event.type === 'round'){
        round.id = event.id; round.order = event.order; round.created_at = event.created_at; round.model = event.model; round.status = 'running';
        state.article_references = event.article_references; references = new Map(event.article_references.map(article => [article.id, article])); updateQueue(round);
      } else if (event.type === 'speaker'){
        const turn = {country:event.country, status:'streaming', text:'', article_ids:[]}; round.turns.push(turn);
        addTurn(queueElements.get(round).element, turn); updateQueue(round);
        status.textContent = event.country + ' responding · ' + event.position + ' of ' + event.total;
      } else if (event.type === 'delta'){
        const turn = round.turns.find(item => item.country === event.country);
        if (turn) { turn.text += event.text; updateTurn(turn); }
      } else if (event.type === 'turn' || event.type === 'turn_error'){
        const turn = round.turns.find(item => item.country === event.country);
        if (turn){ Object.assign(turn, {text:event.text, status:event.type === 'turn' ? 'done' : 'error', article_ids:event.article_ids || [], error:event.error || ''}); updateTurn(turn); updateQueue(round); }
      } else if (event.type === 'done'){
        round.status = event.status;
        status.textContent = event.failed_turns ? 'Round finished with ' + event.failed_turns + ' incomplete turn(s). No turns were retried.' : 'Every country has had its turn. Ask another question to continue.';
      } else if (event.type === 'error') throw new Error(event.text);
    }
    async function submit(event){
      event.preventDefault();
      const question = input.value.trim(); if (!question || busy || !countries.length) return;
      const apiKey = getApiKey();
      if (!apiKey){ status.textContent = 'Enter your OpenAI key on the left, then send your question.'; status.dataset.state = 'error'; focusKey(); return; }
      const history = state.rounds.slice();
      const round = {question, status:'starting', order:[], turns:[]};
      if (!state.rounds.length) log.replaceChildren();
      state.rounds.push(round); state.draft = ''; data.socratic_conversation = state;
      currentRound = round; busy = true; input.value = ''; status.dataset.state = ''; status.textContent = 'Choosing the speaking order…';
      addRound(round, state.rounds.length - 1); log.scrollTop = log.scrollHeight; refreshControls();
      const request = new AbortController(); controller = request;
      const results = {summary:data.summary, categories:data.categories, analysis_articles:data.analysis_articles, summary_supporting_articles:data.summary_supporting_articles,
        structural_note:data.structural_note, perspective_map:data.perspective_map, llm_analysis:data.llm_analysis};
      let reader;
      try {
        const response = await fetch('/conversation', {method:'POST', headers:{'Content-Type':'application/json'},
          body:JSON.stringify({api_key:apiKey, question, rounds:history, results}), signal:request.signal});
        if (!active) return;
        if (!response.ok){
          const error = await response.json().catch(() => ({}));
          throw new Error(response.status === 404 ? 'Restart app.py to load the Conversation feature, then send a new question.' : error.error || 'The conversation could not start. Your other results are still available.');
        }
        if (!response.body) throw new Error('The conversation stream is unavailable.');
        reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = '', finished = false;
        while (!finished){
          const chunk = await reader.read(); if (!active) return;
          buffer += decoder.decode(chunk.value || new Uint8Array(), {stream:!chunk.done}).replace(/\r\n/g, '\n');
          let boundary;
          while ((boundary = buffer.indexOf('\n\n')) !== -1){
            const frame = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2);
            const raw = frame.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
            if (!raw) continue;
            const message = JSON.parse(raw); handle(message, round);
            if (message.type === 'done') { finished = true; break; }
          }
          if (chunk.done && !finished) throw new Error('The connection ended before every country completed its turn. Completed replies are saved; the round will not be retried.');
        }
      } catch (error){
        if (!active) return;
        interrupt(round); status.dataset.state = 'error';
        status.textContent = request.signal.aborted ? 'Round stopped. Completed replies are still available.' : error instanceof TypeError ? 'The connection was interrupted. Completed replies are still available; no turns were retried.' : error.message;
      } finally {
        if (reader){ try { await reader.cancel(); } catch (_error) {} reader.releaseLock(); }
        if (controller === request) controller = null;
        busy = false; currentRound = null;
        if (active) { refreshControls(); input.focus(); }
      }
    }
    form.addEventListener('submit', submit);
    input.addEventListener('input', () => { state.draft = input.value; });
    input.addEventListener('keydown', event => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !busy) { event.preventDefault(); form.requestSubmit(); } });
    reset.addEventListener('click', () => { state.rounds = []; state.draft = ''; input.value = ''; data.socratic_conversation = state; showHistory(); input.focus(); });
    showHistory();
    dispose = () => { active = false; controller?.abort(); interrupt(currentRound); };
  }
  return { mount, clear: () => dispose() };
})();
