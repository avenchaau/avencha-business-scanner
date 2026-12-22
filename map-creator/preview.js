/* Avencha map preview
 * Walks through a map the way a player sees it, in a phone frame, using the
 * editor's current (unsaved) data. Wording mirrors the Flutter app screens:
 * start_map_screen, stop_0, stop_half, the puzzle screens, success_screen and
 * finish_map_screen.
 *
 *   AvenchaPreview.open({ map, steps, publicUrl })
 *     map:   { name, cost, location, tags[], description, image_url, duration_hours,
 *              completion_hours, requirements[], inclusions[], start_map_words }
 *     steps: [{ location, step_type, puzzle, latitude, longitude, use_coords,
 *              opening_hours, notes, description, final_words, map_url,
 *              directions_image, inclusion_title, inclusion_options, inclusion_instructions }]
 */
(function (root) {
  'use strict';

  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const nl2br = (v) => esc(v).replace(/\n/g, '<br>');
  const money = (n) => `$${Number(n || 0).toFixed(Number(n) % 1 ? 2 : 0)}`;
  const letters = (s) => (s || '').toUpperCase().replace(/[^A-Z]/g, '');
  const ORDINAL = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'];

  // Same fuzzy rule as the app's clue screen: ignore case, a leading "the",
  // punctuation and spaces; allow up to 2 letters off.
  function normalise(s) { return (s || '').toLowerCase().trim().replace(/^the\s+/, '').replace(/[^a-z0-9]/g, ''); }
  function levenshtein(a, b) {
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    return d[a.length][b.length];
  }
  function answerMatches(type, guess, answer) {
    if (type === 'clue') return levenshtein(normalise(guess), normalise(answer)) <= 2;
    return normalise(guess) === normalise(answer);
  }

  // Same link the iPhone app opens: a pin at the stop, labelled with its name.
  function directionsUrl(step) {
    const name = String(step.location || '').trim();
    if (step.latitude == null || step.longitude == null) return `https://maps.apple.com/?q=${encodeURIComponent(name)}`;
    const coords = `${step.latitude},${step.longitude}`;
    return `https://maps.apple.com/?ll=${coords}&q=${encodeURIComponent(name || coords)}`;
  }

  // ---------------------------------------------------------------------------
  function buildScreens(map, steps) {
    const screens = [];
    screens.push({ id: 'home', label: 'Home screen card' });
    screens.push({ id: 'start', label: 'Before you head off' });
    steps.forEach((s, i) => {
      screens.push({ id: i === 0 ? 'stop0' : 'half', i, label: i === 0 ? 'Welcome & first area map' : `Stop ${i + 1} · Ready for your next spot?` });
      screens.push({ id: 'puzzle', i, label: `Stop ${i + 1} · Puzzle` });
      screens.push({ id: 'success', i, label: `Stop ${i + 1} · Arrived` });
    });
    screens.push({ id: 'finish', label: 'Finish' });
    return screens;
  }

  function warn(text) { return `<div class="pv-warn">⚠ ${esc(text)}</div>`; }

  function areaMap(step, publicUrl, overlay) {
    const url = publicUrl(step.map_url);
    return `<div class="pv-area">${url ? `<img src="${esc(url)}" alt="">` : '<div class="pv-area-missing">No area map yet</div>'}${overlay ? `<div class="pv-area-overlay">${overlay}</div>` : ''}</div>`;
  }

  function renderScreen(sc, ctx) {
    const { map, steps, publicUrl } = ctx;
    const step = sc.i != null ? steps[sc.i] : null;
    switch (sc.id) {
      case 'home':
        return `<div class="pv-navy"><div class="pv-card">
            <div class="pv-card-img" style="background-image:url('${esc(publicUrl(map.image_url))}')"><span class="pv-price">${money(map.cost)}</span></div>
            <div class="pv-card-txt">
              <b class="pv-card-name">${esc(map.name || 'Map name')}</b>
              <span class="pv-card-loc">${esc(map.location || 'Area')}${map.tags?.[0] ? ` | ${esc(map.tags[0])}` : ''}</span>
              <span class="pv-card-desc">${esc(map.description || '')}</span>
              <button class="pv-btn pv-btn-sm" data-next>SELECT</button>
            </div></div>
            ${!map.image_url ? warn('No cover image') : ''}${!map.description ? warn('No description') : ''}</div>`;
      case 'start':
        return `<div class="pv-pad">
            ${map.image_url ? `<div class="pv-hero" style="background-image:url('${esc(publicUrl(map.image_url))}')"></div>` : ''}
            <h2 class="pv-h-coral">CONGRATULATIONS!</h2>
            <p class="pv-b">Before you head off, check you've got:</p>
            ${(map.requirements || []).length ? `<ul class="pv-list">${map.requirements.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>` : warn('Nothing listed under “What to bring”')}
            ${map.duration_hours ? `<p>Your Avencha will take ${esc(map.duration_hours)} hours</p>` : warn('“How long it takes” is empty')}
            ${map.completion_hours ? `<p class="pv-muted">${esc(map.completion_hours)}</p>` : ''}
            <button class="pv-btn" data-next>BEGIN AVENCHA</button></div>`;
      case 'stop0':
        return `${areaMap(step, publicUrl, `Get your ${ORDINAL[0]} clue`)}<div class="pv-pad">
            <h2>Welcome to ${esc(map.name || 'your Avencha')}</h2>
            <p class="pv-b">There are ${steps.length} spots included in your Avencha. In a moment you'll receive your first clue.</p>
            <p>If you're struggling to solve a clue, find the 'Hint' button for some help.</p>
            <p>If you close the app, you can come back to your Avencha at any time via the app's home page</p>
            ${map.start_map_words ? `<p>${nl2br(map.start_map_words)}</p>` : warn('No welcome message, so the app shows its generic one')}
            <button class="pv-btn" data-next>BEGIN YOUR FIRST CLUE</button></div>`;
      case 'half': {
        const prev = steps[sc.i - 1];
        return `${areaMap(step, publicUrl, `Get your ${ORDINAL[sc.i] || `${sc.i + 1}th`} clue`)}<div class="pv-pad">
            <h2>Ready for your next spot?</h2>
            ${prev.final_words ? `<p class="pv-grey">${nl2br(prev.final_words)}</p>` : warn(`Stop ${sc.i} has no send-off`)}
            <button class="pv-btn" data-next>NEXT CLUE</button></div>`;
      }
      case 'puzzle': return renderPuzzle(step, sc.i);
      case 'success': {
        const isLast = sc.i === steps.length - 1;
        const dir = publicUrl(step.directions_image);
        return `<div class="pv-pad">
            <h2 class="pv-h-coral pv-center">Congratulations!</h2>
            <div class="pv-pin">📍</div>
            <p class="pv-b">You're headed to <b>${esc(step.location || '(no place name)')}</b></p>
            ${step.opening_hours ? `<p>Today's opening hours: <b>${esc(step.opening_hours)}</b></p>` : ''}
            ${step.notes ? `<p>${nl2br(step.notes)}</p>` : ''}
            ${step.description ? `<p>${nl2br(step.description)}</p>` : warn('No “About this spot & getting there” text')}
            ${step.inclusion_title ? `<div class="pv-incl"><b>What's Included</b><p>${esc(step.inclusion_title)}</p><p>${esc(step.inclusion_options)}</p><p class="pv-muted">${esc(step.inclusion_instructions)}</p></div>` : ''}
            ${dir ? `<img class="pv-dir" src="${esc(dir)}" alt="">` : ''}
            ${step.latitude == null ? warn('No pin set, so directions can’t find this spot') : ''}
            <a class="pv-btn pv-btn-outline" href="${esc(directionsUrl(step))}" target="_blank" rel="noopener">GET DIRECTIONS</a>
            <p class="pv-tiny">Opens Apple Maps at your pin, like the app, so you can check it lands in the right place.</p>
            <button class="pv-btn" data-next>${isLast ? 'NEXT' : 'NEXT CLUE'}</button></div>`;
      }
      case 'finish': {
        const last = steps[steps.length - 1] || {};
        return `<div class="pv-pad pv-center">
            <h2 class="pv-h-coral">CONGRATULATIONS</h2>
            <p class="pv-b">You have completed this Avencha!</p>
            <p>We hope you enjoyed ${esc(last.location || '')}!</p>
            ${last.final_words ? `<p>${nl2br(last.final_words)}</p>` : warn('Last stop has no send-off')}
            <button class="pv-btn" data-close>FINISH</button>
            <button class="pv-btn pv-btn-outline" disabled>LEAVE FEEDBACK</button></div>`;
      }
      default: return '';
    }
  }

  function answerBox(type) {
    return `<div class="pv-answer">
        <input type="text" placeholder="Your Answer" data-guess>
        <div class="pv-row"><button class="pv-btn" data-solve>SOLVE</button><button class="pv-btn pv-btn-outline" data-hint>GET A HINT</button></div>
        <div class="pv-feedback" data-feedback></div>
        <button class="pv-link" data-reveal>Skip (preview only): show the answer</button></div>`;
  }

  function renderPuzzle(step, i) {
    const d = step.puzzle || {};
    const head = (t) => `<p class="pv-b">${t}</p>`;
    let body = '';
    switch (step.step_type) {
      case 'clue': {
        const lines = (d.textList || []).filter(Boolean);
        body = (lines.length ? lines.map((l) => `<p class="pv-clue">${nl2br(l)}</p>`).join('') : warn('No riddle lines')) + answerBox('clue');
        break;
      }
      case 'wordscramble':
        body = head('Correctly arrange each of these words to discover the name of your next spot!') +
          (d.clue ? `<div class="pv-scramble">${esc(d.clue.toUpperCase())}</div>` : warn('Scramble not generated')) + answerBox('wordscramble');
        break;
      case 'cipher':
        body = head('Decode the Cipher to discover your next stop') +
          (d.textList?.length ? `<div class="pv-cipher">${d.textList.map((col) => `<div>${col.split('').map((c) => `<span>${c}</span>`).join('')}</div>`).join('')}</div>` : warn('Cipher wheels not generated')) + answerBox('cipher');
        break;
      case 'wordsearch':
        body = head(`Find ${esc(d.numberOfWords || '')} words in the wordsearch to discover your next stop! Hint: they can be diagonal, vertical or horizontal`) +
          (d.wordsearch?.length === 81 ? `<div class="pv-ws">${d.wordsearch.split('').map((c) => `<span>${c}</span>`).join('')}</div>` : warn('Grid not generated')) + answerBox('wordsearch');
        break;
      case 'crossword': {
        const n = d.gridSize || 0, cells = {};
        (d.clues || []).forEach((c) => { for (let k = 0; k < c.answer.length; k++) cells[`${c.startRow + (c.direction === 'down' ? k : 0)},${c.startCol + (c.direction === 'across' ? k : 0)}`] = c.answer[k]; });
        let grid = '';
        for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) grid += `<span class="${cells[`${r},${c}`] ? 'on' : ''}"></span>`;
        body = head('Solve the crossword to discover your next stop') +
          (n ? `<div class="pv-cw" style="grid-template-columns:repeat(${n},1fr)">${grid}</div>
               <div class="pv-small">${d.clues.map((c) => `<p><b>${c.number} ${c.direction}</b> ${esc(c.clue)} (${c.answer.length})</p>`).join('')}</div>` : warn('Crossword not laid out')) +
          `<button class="pv-link" data-reveal>Skip (preview only): show the answer</button>`;
        break;
      }
      case 'jumpgame':
        body = head('Jump over the obstacles and get to the end to reveal your destination!') +
          '<div class="pv-game">🏃 &nbsp; ▲ &nbsp;&nbsp; ▲ &nbsp;&nbsp;&nbsp; ▲ &nbsp; 🏁</div><button class="pv-btn" data-next>START</button><p class="pv-tiny">The real mini game plays in the app.</p>';
        break;
      default: body = warn('No puzzle type set');
    }
    return `<div class="pv-pad"><p class="pv-kicker">Stop ${i + 1}</p>${body}</div>`;
  }

  // ---------------------------------------------------------------------------
  function open({ map, steps, publicUrl }) {
    const ctx = { map, steps, publicUrl };
    const screens = buildScreens(map, steps);
    let idx = 0;

    const overlay = document.createElement('div');
    overlay.className = 'pv-overlay';
    overlay.innerHTML = `
      <div class="pv-shell" role="dialog" aria-label="Map preview">
        <div class="pv-top">
          <b>Preview: ${esc(map.name || 'Untitled map')}</b>
          <span class="pv-muted">Uses your unsaved changes. Nothing is saved or charged.</span>
          <button class="pv-x" data-close aria-label="Close preview">×</button>
        </div>
        <div class="pv-body">
          <ol class="pv-steps"></ol>
          <div class="pv-phone"><div class="pv-bar"><span class="pv-logo">▲ AVENCHA</span></div><div class="pv-screen"></div></div>
        </div>
        <div class="pv-nav">
          <button class="pv-navbtn" data-prev>← Back</button>
          <span class="pv-count"></span>
          <button class="pv-navbtn" data-fwd>Next →</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    document.body.style.overflow = 'hidden';

    const screenEl = overlay.querySelector('.pv-screen');
    const listEl = overlay.querySelector('.pv-steps');
    listEl.innerHTML = screens.map((s, k) => `<li data-go="${k}">${esc(s.label)}</li>`).join('');

    function close() {
      overlay.remove();
      document.body.style.overflow = '';
      document.removeEventListener('keydown', onKey);
    }
    function go(k) {
      idx = Math.max(0, Math.min(screens.length - 1, k));
      const sc = screens[idx];
      screenEl.innerHTML = renderScreen(sc, ctx);
      screenEl.scrollTop = 0;
      overlay.querySelector('.pv-count').textContent = `${idx + 1} of ${screens.length}`;
      overlay.querySelector('[data-prev]').disabled = idx === 0;
      overlay.querySelector('[data-fwd]').disabled = idx === screens.length - 1;
      listEl.querySelectorAll('li').forEach((li, k2) => li.classList.toggle('on', k2 === idx));
      listEl.querySelector('li.on')?.scrollIntoView({ block: 'nearest' });
      bindScreen(sc);
    }
    function bindScreen(sc) {
      screenEl.querySelectorAll('[data-next]').forEach((b) => b.addEventListener('click', () => go(idx + 1)));
      screenEl.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', close));
      if (sc.id !== 'puzzle') return;
      const step = steps[sc.i];
      const d = step.puzzle || {};
      const answer = d.answer || '';
      const fb = screenEl.querySelector('[data-feedback]');
      const guess = screenEl.querySelector('[data-guess]');
      const solve = () => {
        if (!guess) return;
        if (answerMatches(step.step_type, guess.value, answer)) { fb.className = 'pv-feedback ok'; fb.textContent = 'Correct!'; setTimeout(() => go(idx + 1), 700); }
        else { fb.className = 'pv-feedback bad'; fb.textContent = 'Not quite, try again.'; }
      };
      screenEl.querySelector('[data-solve]')?.addEventListener('click', solve);
      guess?.addEventListener('keydown', (e) => { if (e.key === 'Enter') solve(); });
      screenEl.querySelector('[data-hint]')?.addEventListener('click', () => {
        fb.className = 'pv-feedback';
        if (step.step_type === 'clue') fb.innerHTML = d.hint ? `<b>Hint:</b> ${nl2br(d.hint)}` : '⚠ No hint written';
        else if (step.step_type === 'wordscramble') fb.innerHTML = d.hint ? `<b>Your hint:</b> ${esc(d.hint.toUpperCase())}` : '⚠ No hint';
        else if (step.step_type === 'cipher') fb.innerHTML = d.hint?.length ? `<b>Hint:</b> the wheels narrow to ${d.hint.map((h) => esc(h)).join(' · ')}` : '⚠ No hint';
        else if (step.step_type === 'wordsearch') fb.innerHTML = d.hint ? esc(d.hint) : 'The app highlights part of a word.';
      });
      screenEl.querySelector('[data-reveal]')?.addEventListener('click', () => {
        const shown = step.step_type === 'crossword' ? (d.clues || []).map((c) => c.answer).join(', ') : answer;
        fb ? (fb.className = 'pv-feedback', fb.innerHTML = `Answer: <b>${esc(shown)}</b>`) : null;
        if (!fb) { const p = document.createElement('p'); p.innerHTML = `Answer: <b>${esc(shown)}</b>`; screenEl.querySelector('.pv-pad').appendChild(p); }
        setTimeout(() => go(idx + 1), 900);
      });
    }
    function onKey(e) {
      if (e.target.tagName === 'INPUT') return;
      if (e.key === 'Escape') close();
      if (e.key === 'ArrowRight') go(idx + 1);
      if (e.key === 'ArrowLeft') go(idx - 1);
    }
    overlay.querySelector('[data-close]').addEventListener('click', close);
    overlay.querySelector('[data-prev]').addEventListener('click', () => go(idx - 1));
    overlay.querySelector('[data-fwd]').addEventListener('click', () => go(idx + 1));
    listEl.addEventListener('click', (e) => { const li = e.target.closest('[data-go]'); if (li) go(Number(li.dataset.go)); });
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
    document.addEventListener('keydown', onKey);
    go(0);
    return { close, go, screens };
  }

  const api = { open, answerMatches, buildScreens, directionsUrl, levenshtein };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.AvenchaPreview = api;
})(typeof window !== 'undefined' ? window : globalThis);
