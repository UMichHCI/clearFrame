// The model writes a storyboard; the app draws the same visual vocabulary on every page.
globalThis.ClearFrameComic = (() => {
  const props = {
    newspaper: '<path d="M-25-29H17V24H-25Z M17-20H25V19Q25 24 17 24 M-16-20H8 M-16-10H-5V4H-16Z M1-8H8 M1-2H8 M-16 11H8 M-16 17H8"/>',
    table: '<path d="M-32 2H32V9H-32Z M-24 9V30 M24 9V30 M-10-1V-10H10V-1 M-7-6H6"/>',
    door: '<path d="M-20 29V-31H21V29 M-17-26L10-19V27L-17 30Z M2 3H5 M-27 30H29"/>',
    ship: '<path d="M-33 8H34L23 23H-24Z M-19 8V-1H13V8 M-15-1V-12H-2V-1 M-9-12V-21 M-34 28Q-24 23-14 28T6 28T26 28T42 28"/>',
    scales: '<path d="M0-26V27 M-20 27H20 M-27-15L27-20 M-24-15L-35 7H-13Z M24-20L13 2H35Z M-35 7Q-24 20-13 7 M13 2Q24 15 35 2"/>',
    chart: '<path d="M-31-27H31V21H-31Z M-20-17V11H20 M-13 4L-4-3L4 2L18-13 M10-13H18V-6 M0 21V30 M-14 30H14"/>',
    clock: '<circle cx="0" cy="0" r="25"/><path d="M0-16V0L12 8 M0-22V-20 M21 0H23 M0 20V22 M-22 0H-20"/>',
    house: '<path d="M-33-3L0-29L33-3 M-25-8V27H25V-8 M-5 27V7H7V27 M-18 1H-10V10H-18Z M13 1H20V10H13Z"/>',
    basket: '<path d="M-29 0H29L22 24H-22Z M-19 0Q-10-25 0-6Q11-27 20 0 M-14 6L-10 18 M0 6V18 M14 6L10 18"/>',
    sign: '<path d="M-25-25H16L29-11L16 3H-25Z M0 3V28 M-15-11H15 M9-16L15-11L9-6"/>',
    road: '<path d="M-30 29L-8 4L-26-23 M28 29L9 4L27-23 M0 26V20 M0 12V7 M0-1V-7 M0-13V-19"/>',
    microphone: '<rect x="-7" y="-26" width="14" height="27" rx="7"/><path d="M-14-10V-4A14 14 0 0 0 14-4V-10 M0 10V26 M-14 26H14 M-5-15H5 M-5-9H5"/>',
    factory: '<path d="M-30 25V-3L-13-13V-3L5-13V-3L18-11V-26H26V25Z M-22 6H-15V15H-22Z M-6 6H1V15H-6Z M10 6H17V15H10Z"/>',
    barrier: '<path d="M-32-13H33V1H-32Z M-24 1V26 M25 1V26 M-24-13L-12 1 M-4-13L8 1 M16-13L28 1"/>',
    box: '<path d="M-26-14L0-26L27-14V16L0 28L-26 16Z M-26-14L0-2L27-14 M0-2V28 M-13-20L13-8"/>',
  };

  const poses = {
    stand: 'M-18 20L0 5L18 20 M-15 42L0 25L15 42',
    point: 'M-18 20L0 5L18-1L36-5 M33-8L36-5L32-3 M-15 42L0 25L15 42',
    question: 'M-23 1L-16 14L0 5L16 14L23 1 M-15 42L0 25L15 42',
    think: 'M-10-4L-17 11L0 5L13 20L-3 20 M-11 42L0 25L18 42',
    walk: 'M-19 8L0 5L12 17L24 10 M-21 39L0 25L12 33L23 43',
    hold: 'M-20 6L-15 19L0 5L15 19L20 6 M-15 42L0 25L15 42',
    raise: 'M-18 20L0 5L14-6L17-23 M-15 42L0 25L15 42',
  };

  const settings = {
    coast: 'M0 88H360 M0 102q15-5 30 0t30 0t30 0 M270 108q15-5 30 0t30 0t30 0 M254 63a17 17 0 1 0 34 0a17 17 0 1 0-34 0',
    city: 'M0 116V64H24V40H62V95H101V74H135V115H233V64H268V86H290V34H330V76H360 M34 51h15m-15 11h15m252-15h18m-18 12h18',
    home: 'M0 112H360 M25 32H107V88H25Z M66 32V88 M25 60H107 M276 109V68 M248 68H304L292 36H260Z M259 110H293',
    office: 'M0 110H360 M34 34H126V90H34Z M44 78L62 57L87 69L112 46 M270 110V34H340V110 M270 59H340M270 84H340 M301 46H309M301 71H309M301 96H309',
    countryside: 'M0 90Q70 40 198 98T360 84 M0 118Q225 54 360 97 M42 91V62 M22 62L42 29L62 62Z M256 93L353 125 M231 96L303 130',
  };

  function characterArt(character, x, facing, color, scale){
    const pose = Object.hasOwn(poses, character.pose) ? poses[character.pose] : poses.stand;
    return `<g transform="translate(${x} ${130 - 45 * scale}) scale(${facing * scale} ${scale})">
      <ellipse cx="0" cy="45" rx="23" ry="3" fill="${color}" opacity=".15" stroke="none"/>
      <circle cx="0" cy="-16" r="13" fill="#faf8f3"/>
      <path d="M0-3V25 ${pose}"/>
      <path d="M-6-18h.2 M5-18h.2" stroke-width="2.5"/><path d="M-3-12h6" stroke-width="1.4"/>
      <circle cx="0" cy="8" r="3.5" fill="${color}" stroke="none"/>
    </g>`;
  }

  function renderPanel(panel, colors){
    const palette = ['#477181', '#8e5737', '#61754b', '#765e87', '#977636', '#9b5560'];
    const cast = panel.characters;
    const split = panel.shot === 'split' && cast.length === 2;
    const scale = panel.shot === 'wide' ? .75 : panel.shot === 'close' ? 1.38 : 1;
    const prop = Object.hasOwn(props, panel.prop) ? props[panel.prop] : '';
    const setting = Object.hasOwn(settings, panel.setting) ? settings[panel.setting] : '';
    const drawing = cast.map((character, index) => {
      if (!colors.has(character.name)) colors.set(character.name, palette[colors.size % palette.length]);
      const x = split ? [45, 315][index] : cast.length > 1 ? [65, 295][index] : prop ? 105 : 180;
      return characterArt(character, x, index === 0 ? 1 : -1, colors.get(character.name), scale);
    }).join('');
    const propScale = cast.length ? scale : Math.min(1.6, scale * 1.45);
    const propArt = (split ? [128, 232] : [cast.length === 1 ? 245 : 180]).map(x =>
      `<g class="comic-prop" transform="translate(${x} 82) scale(${propScale})">${prop}</g>`).join('');
    const visualDescription = cast.map(character => character.name + ' (' + character.pose + ')');
    if (setting) visualDescription.unshift(panel.setting);
    if (split) visualDescription.unshift('Separate perspectives');
    if (prop) visualDescription.push(panel.prop_label ? panel.prop + ' labeled ' + panel.prop_label : panel.prop);
    const artwork = `<svg class="comic-art" viewBox="0 0 360 145" role="img" aria-label="${escapeAttribute(visualDescription.join(', ') || 'Comic illustration')}" focusable="false">
      <g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path class="comic-ground" d="M24 132Q178 128 336 132"/>
        ${setting ? `<path opacity=".18" stroke-width="1.5" d="${setting}"/>` : ''}
        ${split ? '<path d="M180 28V138" stroke-width="3"/>' : ''}
        ${prop ? propArt : ''}
        ${drawing}
      </g>
      ${panel.prop_label ? `<text x="180" y="20" text-anchor="middle">${escapeHtml(panel.prop_label)}</text>` : ''}
    </svg>`;
    const voices = cast.map(character => `<div class="comic-voice" style="--comic-actor:${colors.get(character.name)}">
      <span class="comic-actor">${escapeHtml(character.name)}</span>
      ${character.line ? `<p>${escapeHtml(character.line)}</p>` : ''}</div>`).join('');
    return `<li class="comic-panel">
      ${panel.caption ? `<p class="comic-caption">${escapeHtml(panel.caption)}</p>` : ''}
      ${artwork}${voices ? `<div class="comic-voices">${voices}</div>` : ''}
    </li>`;
  }

  function render(comic){
    const colors = new Map();
    const pages = comic.pages.map((page, index) => {
      const number = index + 1;
      return `<section class="comic-page" id="comic-page-${number}" aria-labelledby="comic-heading-${number}">
        <h4 id="comic-heading-${number}"><span>Page ${number} of ${comic.pages.length}</span>${escapeHtml(page.title)}</h4>
        <ol class="comic-panels">${page.panels.map(panel => renderPanel(panel, colors)).join('')}</ol>
      </section>`;
    });
    if (!pages.length) return '';
    const navigation = pages.map((_, index) => `<a href="#comic-page-${index + 1}" aria-label="Go to comic page ${index + 1}">${index + 1}</a>`).join('');
    return `<div class="comic-report"><header class="comic-heading"><h3>${escapeHtml(comic.title)}</h3>
      <p>Based on this comparison. Dialogue is reconstructed.</p></header>
      <nav class="comic-contents" aria-label="Comic pages">${navigation}</nav>${pages.join('')}</div>`;
  }

  let dispose = () => {};

  function mount(panel, {data, onChange}){
    dispose();
    const output = panel.querySelector('.comic-output');
    const status = panel.querySelector('.comic-status');
    const button = panel.querySelector('.comic-generate');
    const note = panel.querySelector('.comic-note');
    let request = null;
    const pending = data.pending_views?.includes('comic_view');
    if (pending) status.textContent = 'Writing the story and laying out its panels\u2026';

    function showComic(comic){
      const html = render(comic);
      if (!html) throw new Error('The comic came back without any pages. Try again.');
      output.innerHTML = html;
      data.comic_view = comic;
      status.textContent = '';
    }

    if (data.comic_view){
      try { showComic(data.comic_view); }
      catch (_error){
        delete data.comic_view;
        status.textContent = 'The saved comic could not be opened. You can make a new one.';
      }
    }

    function updateControls(){
      button.disabled = Boolean(request || pending);
      button.textContent = request || pending ? 'Making comic…' : data.comic_view ? 'Regenerate comic' : 'Generate comic';
      note.hidden = Boolean(request || pending);
      onChange();
    }

    button.onclick = async () => {
      if (request || pending) return;
      const controller = new AbortController();
      request = controller;
      status.textContent = 'Writing the story and laying out its panels…';
      updateControls();
      const {summary, categories, analysis_articles, summary_supporting_articles, structural_note} = data;
      try {
        const response = await fetch('/comic', {method:'POST', headers:{'Content-Type':'application/json'},
          body:JSON.stringify({results:{summary, categories, analysis_articles, summary_supporting_articles, structural_note}}),
          signal:controller.signal});
        const payload = await response.json().catch(() => ({}));
        if (controller.signal.aborted) return;
        if (!response.ok) throw new Error(response.status === 404 ? 'Restart the app server to load comic generation.' :
          payload.error || 'Could not make the comic. Try again.');
        showComic(payload.comic_view);
      } catch (error){
        if (!controller.signal.aborted) status.textContent = error instanceof TypeError ? 'Could not make the comic. Try again.' : error.message;
      } finally {
        request = null;
        if (!controller.signal.aborted) updateControls();
      }
    };
    updateControls();
    dispose = () => { request?.abort(); button.onclick = null; };
  }

  return {mount, clear: () => { dispose(); dispose = () => {}; }};
})();
