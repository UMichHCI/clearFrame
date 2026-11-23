// Display saved conversations and legacy maps using the supplied article registry.
globalThis.ClearFramePerspectives = (() => {
  let dispose = () => {};
  let activeContainer = null, activeQuestion = null;

  function element(tag, className, text){
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function validateConversationMap(map){
    const validText = value => typeof value === 'string' && Boolean(value.trim());
    const invalid = () => { throw new Error('Invalid map conversations'); };
    if (map?.version !== 3 || !Array.isArray(map.speakers) || !Array.isArray(map.article_references) ||
        !Array.isArray(map.questions) || !map.questions.length) invalid();
    const references = new Set(map.article_references.map(article => article?.id));
    if (references.size !== map.article_references.length || references.has(undefined) ||
        map.article_references.some(article => !validText(article.id))) invalid();
    const speakers = new Map();
    for (const speaker of map.speakers){
      if (!validText(speaker?.id) || typeof speaker.country !== 'string' || speakers.has(speaker.id) ||
          !Array.isArray(speaker.article_ids) || !speaker.article_ids.every(id => references.has(id))) invalid();
      speakers.set(speaker.id, new Set(speaker.article_ids));
    }
    if (!speakers.has('source') || speakers.size < 2) invalid();
    const questionIds = new Set();
    for (const question of map.questions){
      if (!validText(question?.id) || !validText(question.question) || questionIds.has(question.id) ||
          !Array.isArray(question.turns)) invalid();
      questionIds.add(question.id);
      if (!question.turns.length) continue;
      question.turns.forEach((turn, index) => {
        const ids = speakers.get(turn?.speaker_id);
        if (!ids || !validText(turn.text) || !Array.isArray(turn.article_ids) ||
            !turn.article_ids.every(id => ids.has(id))) invalid();
        if (turn.reply_to === null){
          if (turn.relation !== null) invalid();
        } else {
          if (!Number.isInteger(turn.reply_to) || turn.reply_to < 1 || turn.reply_to > index ||
              question.turns[turn.reply_to - 1].speaker_id === turn.speaker_id ||
              !['reply', 'shared', 'contrast'].includes(turn.relation) ||
              (turn.relation !== 'reply' && !validText(turn.comparison))) invalid();
        }
      });
    }
    return map;
  }

  function render(container, map, { onRetry, articles = [] } = {}){
    const isConversation = map?.version === 3;
    if (isConversation) validateConversationMap(map);
    else if (map && !Array.isArray(map.perspectives)) throw new Error('Invalid saved map');

    const previousFocus = document.activeElement?.id === 'retryMapQuestion';
    if (container !== activeContainer) activeQuestion = null;
    dispose(); container.replaceChildren(); activeContainer = container;
    const references = new Map((map?.article_references || []).map(article => [article.id, article]));
    const sourcesFor = ids => (ids || []).map(id => references.get(id)).filter(Boolean);
    const labelFor = article => {
      if (article.outlet) return article.outlet;
      try { return new URL(article.url).hostname.replace(/^www\./, ''); }
      catch (_error) { return article.title || 'Article'; }
    };
    function appendSources(target, ids){
      const sources = sourcesFor(ids);
      if (!sources.length) return;
      target.append(element('h4', '', 'Supporting articles'));
      appendSourceList(target, sources);
    }
    function appendSourceList(target, sources){
      const list = element('ul', 'article-list');
      sources.forEach(article => {
        const item = element('li'), url = safeHttpUrl(article.url);
        const title = element(url ? 'a' : 'span', '', article.title || labelFor(article));
        if (url) { title.href = url; title.target = '_blank'; title.rel = 'noopener noreferrer'; }
        item.append(title);
        const metadata = [article.outlet, article.source_country].filter(Boolean).join(' / ');
        if (metadata) item.append(element('span', 'article-meta', metadata));
        list.append(item);
      });
      target.append(list);
    }
    const wrapper = element('div', 'perspective-map');
    const world = element('section');
    let worldView;
    dispose = () => { worldView?.destroy(); container.replaceChildren(); };
    container.append(wrapper);
    if (!map){
      const countries = [...new Set(articles.map(article => article.source_country?.trim()).filter(Boolean))];
      wrapper.append(world);
      worldView = globalThis.ClearFrameWorldMap?.mount(world, {
        perspectives: countries.map(country => ({ id: country, country })), conversation: true,
      });
      return;
    }
    if (!isConversation){
      wrapper.append(world);
      worldView = globalThis.ClearFrameWorldMap?.mount(world, {
        perspectives: map.perspectives, connections: map.connections, question: map.question, appendSources,
      });
      return;
    }

    const questionPicker = element('div', 'map-question-picker');
    questionPicker.setAttribute('role', 'group'); questionPicker.setAttribute('aria-label', 'Conversation questions');
    const stage = element('div', 'map-conversation-stage');
    stage.id = 'map-conversation-stage';
    const playback = element('div', 'map-playback');
    playback.setAttribute('role', 'group'); playback.setAttribute('aria-label', 'Conversation steps');
    const previous = element('button', 'map-step', '← Previous');
    const next = element('button', 'map-step', 'Next →');
    previous.type = 'button'; next.type = 'button';
    const counter = element('span', 'map-step-counter');
    counter.setAttribute('aria-hidden', 'true');
    const announcement = element('span', 'map-step-announcement');
    announcement.setAttribute('role', 'status');
    playback.append(previous, counter, next, announcement);
    wrapper.append(questionPicker, playback, world, stage);
    const perspectives = map.speakers.map(speaker => ({ ...speaker, label: speaker.country || 'Source article' }));
    let step = () => {};
    let selectTurn = () => {};
    let currentTurns = [];
    previous.addEventListener('click', () => step(-1));
    next.addEventListener('click', () => step(1));
    worldView = globalThis.ClearFrameWorldMap?.mount(world, {
      perspectives, conversation: true,
      onCountrySelect: id => selectTurn(currentTurns.findIndex(turn => turn.speaker_id === id)),
      onConnectionSelect: turnIndex => selectTurn(turnIndex),
    });
    const buttons = map.questions.map(question => {
      const button = element('button', 'map-question', question.question);
      button.type = 'button'; button.setAttribute('aria-controls', stage.id);
      button.addEventListener('click', () => showQuestion(question));
      questionPicker.append(button);
      return button;
    });

    function showQuestion(question){
      activeQuestion = question?.id || null;
      buttons.forEach((button, index) => {
        button.setAttribute('aria-pressed', String(map.questions[index] === question));
      });
      stage.replaceChildren();
      currentTurns = question?.turns || [];
      playback.hidden = !currentTurns.length;
      announcement.textContent = '';
      step = () => {};
      selectTurn = () => {};
      if (!currentTurns.length){
        worldView?.setConnections([]);
        worldView?.showTurn(null);
      }
      if (!question){
        return;
      }
      if (!currentTurns.length){
        const message = element('p', 'map-conversation-note', 'We could not write this conversation. Try this question again.');
        message.setAttribute('role', 'status');
        const retry = element('button', 'generate-memes', 'Retry this question');
        retry.id = 'retryMapQuestion'; retry.type = 'button';
        retry.addEventListener('click', () => onRetry?.(question.id));
        stage.append(message, retry);
        return;
      }

      const transcript = element('section', 'map-transcript');
      transcript.id = 'map-transcript'; transcript.setAttribute('aria-label', 'Conversation transcript');
      const heading = element('h3', '', question.question);
      const turns = element('ol', 'map-turns');
      transcript.append(heading, element('p', 'map-conversation-note', 'Based on the articles'), turns);
      stage.append(transcript);

      const connections = new Map();
      const turnNodes = currentTurns.map((turn, turnIndex) => {
        const reply = currentTurns[turn.reply_to - 1];
        if (turn.relation === 'shared' || turn.relation === 'contrast'){
          const pair = [reply.speaker_id, turn.speaker_id].sort().join('|');
          if (!connections.has(pair)) connections.set(pair, {
            from: reply.speaker_id, to: turn.speaker_id, kind: turn.relation,
            label: turn.comparison, explanation: turn.text,
            turnIndex,
          });
        }
        const index = perspectives.findIndex(speaker => speaker.id === turn.speaker_id);
        const speaker = perspectives[index];
        const item = element('li', 'map-turn');
        item.style.setProperty('--perspective-hue', String((index * 137.508 + 24) % 360));
        const line = element('div', 'map-turn-heading');
        const label = speaker.id === 'source' && speaker.country ? 'Source article · ' + speaker.country : speaker.label;
        const speakerButton = element('button', 'map-turn-speaker', label);
        speakerButton.type = 'button';
        speakerButton.addEventListener('click', () => focusTurn(turnIndex));
        line.append(speakerButton);
        if (reply){
          const previousSpeaker = perspectives.find(perspective => perspective.id === reply.speaker_id);
          const replyLabel = previousSpeaker.id === 'source' ? 'source article' : previousSpeaker.label;
          const replyButton = element('button', 'map-turn-reply', 'Reply to ' + replyLabel);
          replyButton.type = 'button';
          replyButton.addEventListener('click', () => focusTurn(turn.reply_to - 1));
          line.append(replyButton);
        }
        item.append(line, element('p', 'map-turn-text', turn.text));
        const sources = sourcesFor(turn.article_ids);
        if (sources.length){
          const sourceList = element('details', 'map-turn-sources');
          sourceList.append(element('summary', '', 'Sources'));
          appendSourceList(sourceList, sources);
          item.append(sourceList);
        }
        turns.append(item);
        return { item, speakerButton, label };
      });

      function focusTurn(index){
        selectTurn(index);
        world.scrollIntoView({ block: 'nearest' });
      }
      let turnIndex = -1;
      selectTurn = index => {
        const turn = currentTurns[index];
        if (!turn || index === turnIndex) return;
        if (turnIndex >= 0){
          turnNodes[turnIndex].item.classList.remove('is-selected');
          turnNodes[turnIndex].speakerButton.removeAttribute('aria-current');
        }
        turnIndex = index;
        const { item, speakerButton, label } = turnNodes[index];
        item.classList.add('is-selected');
        speakerButton.setAttribute('aria-current', 'step');
        previous.disabled = index === 0;
        next.disabled = index === currentTurns.length - 1;
        counter.textContent = (index + 1) + ' of ' + currentTurns.length;
        announcement.textContent = 'Turn ' + counter.textContent + '. ' + label + '. ' + turn.text;
        worldView?.showTurn(turn.speaker_id, label, turn.text);
      };
      step = direction => selectTurn(turnIndex + direction);
      worldView?.setConnections([...connections.values()]);
      selectTurn(0);
    }

    const selected = map.questions.find(question => question.id === activeQuestion);
    showQuestion(selected);
    if (previousFocus && selected){
      (document.getElementById('retryMapQuestion') || buttons[map.questions.indexOf(selected)]).focus();
    }
  }

  function clear(){
    dispose(); dispose = () => {}; activeContainer = null; activeQuestion = null;
  }
  return { render, clear, validateConversationMap };
})();
