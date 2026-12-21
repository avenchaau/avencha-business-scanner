/* Avencha map editor
 * Create, edit, duplicate and publish adventure maps and their stops.
 * Plain JS, no build step (served as static files like the rest of this repo).
 */
(function () {
  'use strict';

  const sb = window.supabase.createClient(CONFIG.SUPABASE_URL, CONFIG.SUPABASE_ANON_KEY);
  const P = window.AvenchaPuzzles;
  const BUCKET = 'avencha_images';
  const app = document.getElementById('app');

  // ---------------------------------------------------------------------------
  // Puzzle types the app can show (step_navigation_service.dart)
  // ---------------------------------------------------------------------------
  const TYPES = [
    { value: 'clue', label: 'Riddle', blurb: 'Lines of a riddle, they type the answer' },
    { value: 'wordscramble', label: 'Word scramble', blurb: 'Unscramble the place name' },
    { value: 'cipher', label: 'Cipher', blurb: 'Spin letter wheels to spell it' },
    { value: 'wordsearch', label: 'Word search', blurb: '9×9 grid, up to 9 letters a word' },
    { value: 'crossword', label: 'Crossword', blurb: 'A few linked answers' },
    { value: 'jumpgame', label: 'Jump game', blurb: 'Mini game, no answer needed' },
  ];
  const TYPE_LABEL = Object.fromEntries(TYPES.map((t) => [t.value, t.label]));

  const DEFAULT_SNIPPETS = [
    'Entry is free, so just walk right in!',
    'You’ll need a car to get here.',
    'Best visited before 4pm.',
    'Wear comfortable shoes, it’s a short walk from the car park.',
    'There’s free parking right out the front.',
    'It can be a bit tricky to find, but it’s well worth it.',
  ];

  // ---------------------------------------------------------------------------
  // Small helpers
  // ---------------------------------------------------------------------------
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const publicUrl = (p) => (!p ? '' : /^https?:/.test(p) ? p : p.startsWith('/storage/') ? CONFIG.SUPABASE_URL + p : '');
  const slugify = (s) => (s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40);
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const parseJson = (v) => { if (v == null || v === '') return null; if (typeof v === 'object') return v; try { return JSON.parse(v); } catch { return null; } };
  const money = (n) => `$${Number(n || 0).toFixed(Number(n) % 1 ? 2 : 0)}`;

  function toast(msg, isErr = false) {
    const t = $('#toast');
    t.textContent = msg;
    t.className = 'toast' + (isErr ? ' err' : '');
    t.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { t.hidden = true; }, isErr ? 6000 : 3000);
  }

  function loadSnippets() {
    try { return JSON.parse(localStorage.getItem('avencha_snippets')) || DEFAULT_SNIPPETS.slice(); } catch { return DEFAULT_SNIPPETS.slice(); }
  }
  function saveSnippets(list) { try { localStorage.setItem('avencha_snippets', JSON.stringify(list)); } catch { /* ignore */ } }

  // ---------------------------------------------------------------------------
  // State
  // ---------------------------------------------------------------------------
  const state = {
    user: null,
    map: null,        // editable map object
    steps: [],        // editable stops
    removedStepIds: [],
    dirty: false,
    open: new Set(),  // indexes of open stops (by uid)
    stripe: null,     // last Stripe check result
    leaflet: {},      // uid -> leaflet map
  };
  let uidCounter = 0;
  const newUid = () => `s${++uidCounter}`;

  function blankMap() {
    return {
      id: null, name: '', cost: 5, description: '', location: '', duration_hours: '',
      completion_hours: '', number_of_attendees: '', image_url: '', product_id: '',
      start_map_words: '', is_published: false, tags: [], requirements: [], inclusions: [],
    };
  }
  function blankStep() {
    return {
      uid: newUid(), id: null, location: '', step_type: 'clue', latitude: null, longitude: null,
      use_coords: false, opening_hours: '', notes: '', description: '', final_words: '',
      map_url: '', directions_image: '', inclusion_title: '', inclusion_options: '', inclusion_instructions: '',
      puzzle: { clue: { textList: [''], answer: '', hint: '' } },
    };
  }

  // DB row -> editor step
  function stepFromRow(r) {
    const type = r.step_type === 'clues' ? 'clue' : (TYPE_LABEL[r.step_type] ? r.step_type : 'clue');
    const puzzle = {};
    const clues = parseJson(r.clues); if (clues) puzzle.clue = { textList: clues.textList || [''], answer: clues.answer || '', hint: clues.hint || '' };
    const ws = parseJson(r.word_scramble); if (ws) puzzle.wordscramble = ws;
    const ci = parseJson(r.cipher); if (ci) puzzle.cipher = ci;
    const wsr = parseJson(r.word_search); if (wsr) puzzle.wordsearch = wsr;
    const cw = parseJson(r.crossword); if (cw) puzzle.crossword = { ...cw, entries: (cw.clues || []).map((c) => ({ clue: c.clue, answer: c.answer })) };
    const jg = parseJson(r.jump_game); if (jg) puzzle.jumpgame = jg;
    if (!puzzle[type]) puzzle[type] = defaultPuzzle(type);
    return {
      uid: newUid(), id: r.id, location: r.location || '', step_type: type,
      latitude: r.latitude ? Number(r.latitude) : null, longitude: r.longitude ? Number(r.longitude) : null,
      use_coords: !!r.use_coords, opening_hours: r.opening_hours || '', notes: r.notes || '',
      description: r.description || '', final_words: r.final_words || '', map_url: r.map_url || '',
      directions_image: r.directions_image || '', inclusion_title: r.inclusion_title || '',
      inclusion_options: r.inclusion_options || '', inclusion_instructions: r.inclusion_instructions || '',
      puzzle,
    };
  }

  function defaultPuzzle(type) {
    switch (type) {
      case 'clue': return { textList: [''], answer: '', hint: '' };
      case 'wordscramble': return { answer: '', clue: '', hint: '' };
      case 'cipher': return { answer: '', textList: [], hint: [] };
      case 'wordsearch': return { answer: '', wordsearch: '', hint: '', numberOfWords: '' };
      case 'crossword': return { entries: [{ clue: '', answer: '' }, { clue: '', answer: '' }], clues: [], gridSize: 5 };
      case 'jumpgame': return { variant: 1 };
      default: return {};
    }
  }

  function puzzleData(step) { return step.puzzle[step.step_type] || defaultPuzzle(step.step_type); }

  // editor step -> DB row
  function stepToRow(step, index, mapId) {
    const d = puzzleData(step);
    const row = {
      map_id: mapId, step_number: index, location: step.location.trim(), step_type: step.step_type,
      latitude: step.latitude, longitude: step.longitude, use_coords: !!step.use_coords,
      opening_hours: step.opening_hours.trim() || null, notes: step.notes.trim() || null,
      description: step.description.trim() || null, final_words: step.final_words.trim() || null,
      map_url: step.map_url || null, directions_image: step.directions_image || null,
      inclusion_title: step.inclusion_title.trim() || null, inclusion_options: step.inclusion_options.trim() || null,
      inclusion_instructions: step.inclusion_instructions.trim() || null,
      clues: null, word_scramble: null, cipher: null, word_search: null, crossword: null, jump_game: null,
      multiple_choice_options: null,
    };
    switch (step.step_type) {
      case 'clue': row.clues = { textList: (d.textList || []).map((t) => t.trim()).filter(Boolean), answer: d.answer.trim(), hint: (d.hint || '').trim() }; break;
      case 'wordscramble': row.word_scramble = { answer: d.answer, clue: d.clue, hint: d.hint }; break;
      case 'cipher': row.cipher = { answer: d.answer, textList: d.textList, hint: d.hint }; break;
      case 'wordsearch': row.word_search = { answer: d.answer, wordsearch: d.wordsearch, hint: d.hint || '', numberOfWords: d.numberOfWords }; break;
      case 'crossword': row.crossword = { clues: d.clues, gridSize: d.gridSize }; break;
      case 'jumpgame': row.jump_game = { variant: Number(d.variant) || 1 }; break;
    }
    if (step.id) row.id = step.id;
    return row;
  }

  function markDirty() {
    state.dirty = true;
    const s = $('#saveState');
    if (s) { s.textContent = 'Unsaved changes'; s.classList.add('dirty'); }
    refreshSide();
  }
  window.addEventListener('beforeunload', (e) => { if (state.dirty) { e.preventDefault(); e.returnValue = ''; } });

  // ---------------------------------------------------------------------------
  // Auth
  // ---------------------------------------------------------------------------
  async function requireAdmin() {
    const { data: { session } } = await sb.auth.getSession();
    if (!session) { window.location.href = 'index.html'; return false; }
    const { data: adminRow } = await sb.from('admin_users').select('email').eq('email', session.user.email).maybeSingle();
    if (!adminRow) { await sb.auth.signOut(); window.location.href = 'index.html'; return false; }
    state.user = session.user;
    $('#whoami').textContent = session.user.email;
    return true;
  }
  $('#logoutBtn').addEventListener('click', async () => {
    if (state.dirty && !confirm('You have unsaved changes. Log out anyway?')) return;
    state.dirty = false;
    await sb.auth.signOut();
    window.location.href = 'index.html';
  });

  // ---------------------------------------------------------------------------
  // Router
  // ---------------------------------------------------------------------------
  let currentHash = null;
  async function route() {
    const hash = location.hash || '#/';
    if (state.dirty && currentHash && hash !== currentHash) {
      if (!confirm('You have unsaved changes. Leave without saving?')) { history.replaceState(null, '', currentHash); return; }
      state.dirty = false;
    }
    currentHash = hash;
    destroyLeaflets();
    const m = hash.match(/^#\/map\/(new|\d+)$/);
    if (m) return m[1] === 'new' ? openEditor(null) : openEditor(Number(m[1]));
    return renderList();
  }
  window.addEventListener('hashchange', route);

  // ---------------------------------------------------------------------------
  // Map list
  // ---------------------------------------------------------------------------
  async function renderList() {
    app.innerHTML = '<p class="muted center pad-40">Loading maps…</p>';
    const { data, error } = await sb.from('adventure_maps')
      .select('id, name, cost, location, image_url, is_published, product_id, created_at, map_steps(count)')
      .order('is_published', { ascending: false }).order('created_at', { ascending: false });
    if (error) { app.innerHTML = `<div class="notice notice-err">Couldn't load maps: ${esc(error.message)}</div>`; return; }
    const live = data.filter((m) => m.is_published).length;
    app.innerHTML = `
      <div class="list-header">
        <div>
          <h1>Maps</h1>
          <p class="muted">${live} live, ${data.length - live} in draft. Players only see live maps.</p>
        </div>
        <a class="btn btn-primary row-end" href="#/map/new">+ New map</a>
      </div>
      <div class="map-grid">
        ${data.map((m) => `
          <article class="card map-tile">
            <div class="cover" style="background-image:url('${esc(publicUrl(m.image_url))}')">
              <span class="pill ${m.is_published ? 'pill-live' : 'pill-draft'}">${m.is_published ? 'Live' : 'Draft'}</span>
            </div>
            <div class="body">
              <h3>${esc(m.name || 'Untitled map')}</h3>
              <p class="muted small">${esc(m.location || 'No area set')} · ${money(m.cost)} · ${m.map_steps?.[0]?.count ?? 0} stops</p>
              <div class="actions">
                <a class="btn btn-secondary btn-sm" href="#/map/${m.id}">Edit</a>
                <button class="btn btn-text btn-sm" data-dup="${m.id}" type="button">Duplicate</button>
              </div>
            </div>
          </article>`).join('')}
      </div>`;
    $$('[data-dup]', app).forEach((b) => b.addEventListener('click', () => duplicateMap(Number(b.dataset.dup))));
  }

  async function fetchFullMap(id) {
    const { data, error } = await sb.from('adventure_maps')
      .select('*, map_tags(tag), map_requirements(requirement), map_inclusions(inclusion), map_steps(*)')
      .eq('id', id).maybeSingle();
    if (error) throw error;
    return data;
  }

  async function duplicateMap(id) {
    try {
      const src = await fetchFullMap(id);
      if (!src) return toast('Map not found', true);
      state.map = {
        ...blankMap(),
        name: `${src.name} (copy)`, cost: src.cost, description: src.description || '', location: src.location || '',
        duration_hours: src.duration_hours || '', completion_hours: src.completion_hours || '',
        number_of_attendees: src.number_of_attendees || '', image_url: src.image_url || '',
        start_map_words: src.start_map_words || '',
        tags: (src.map_tags || []).map((t) => t.tag), requirements: (src.map_requirements || []).map((r) => r.requirement),
        inclusions: (src.map_inclusions || []).map((i) => i.inclusion),
      };
      state.steps = (src.map_steps || []).sort((a, b) => (a.step_number ?? 0) - (b.step_number ?? 0))
        .map((r) => ({ ...stepFromRow(r), id: null }));
      state.removedStepIds = [];
      state.stripe = null;
      currentHash = '#/map/new';
      history.replaceState(null, '', '#/map/new');
      renderEditor();
      markDirty();
      toast('Copied. Change the name and stops, then save.');
    } catch (e) { toast(`Couldn't duplicate: ${e.message}`, true); }
  }

  // ---------------------------------------------------------------------------
  // Editor
  // ---------------------------------------------------------------------------
  async function openEditor(id) {
    state.removedStepIds = [];
    state.open = new Set();
    state.stripe = null;
    state.dirty = false;
    if (id === null) {
      state.map = blankMap();
      state.steps = [blankStep()];
      state.open.add(state.steps[0].uid);
      renderEditor();
      return;
    }
    app.innerHTML = '<p class="muted center pad-40">Loading map…</p>';
    try {
      const m = await fetchFullMap(id);
      if (!m) { app.innerHTML = '<div class="notice notice-err">Map not found.</div>'; return; }
      state.map = {
        id: m.id, name: m.name || '', cost: Number(m.cost) || 0, description: m.description || '', location: m.location || '',
        duration_hours: m.duration_hours || '', completion_hours: m.completion_hours || '',
        number_of_attendees: m.number_of_attendees || '', image_url: m.image_url || '', product_id: m.product_id || '',
        start_map_words: m.start_map_words || '', is_published: !!m.is_published,
        tags: (m.map_tags || []).map((t) => t.tag), requirements: (m.map_requirements || []).map((r) => r.requirement),
        inclusions: (m.map_inclusions || []).map((i) => i.inclusion),
      };
      state.steps = (m.map_steps || []).sort((a, b) => (a.step_number ?? 0) - (b.step_number ?? 0)).map(stepFromRow);
      renderEditor();
      checkStripe();
    } catch (e) {
      app.innerHTML = `<div class="notice notice-err">Couldn't load this map: ${esc(e.message)}</div>`;
    }
  }

  function renderEditor() {
    destroyLeaflets();
    const m = state.map;
    app.innerHTML = `
      <div class="editor-head">
        <a href="#/" class="btn btn-text">← All maps</a>
        <h1>${esc(m.name || 'New map')}</h1>
        <span class="pill ${m.is_published ? 'pill-live' : 'pill-draft'}">${m.is_published ? 'Live' : 'Draft'}</span>
        <span id="saveState" class="save-state ${state.dirty ? 'dirty' : ''}">${state.dirty ? 'Unsaved changes' : (m.id ? 'All changes saved' : 'Not saved yet')}</span>
        <div class="row row-end">
          <button class="btn btn-secondary" id="previewBtn" type="button">Preview</button>
          <button class="btn btn-primary" id="saveBtn" type="button">Save</button>
        </div>
      </div>

      <div class="editor-layout">
        <div class="stack-24">
          ${renderMapDetails()}
          <section>
            <div class="section-title"><h2>Stops</h2><p>Drag ⠿ to reorder. Players visit them in this order.</p></div>
            <div class="stops" id="stops">${state.steps.map((s, i) => renderStop(s, i)).join('')}</div>
            <div class="row" style="margin-top:16px">
              <button class="btn btn-secondary" id="addStopBtn" type="button">+ Add stop</button>
            </div>
          </section>
        </div>
        <aside class="side" id="side"></aside>
      </div>`;

    bindMapDetails();
    state.steps.forEach((s, i) => bindStop(s, i));
    $('#addStopBtn').addEventListener('click', () => {
      const s = blankStep();
      state.steps.push(s);
      state.open.add(s.uid);
      markDirty();
      rerenderStops();
      document.getElementById(`stop-${s.uid}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    $('#saveBtn').addEventListener('click', save);
    $('#previewBtn').addEventListener('click', openPreview);
    initSortable();
    refreshSide();
  }

  function rerenderStops() {
    destroyLeaflets();
    const box = $('#stops');
    box.innerHTML = state.steps.map((s, i) => renderStop(s, i)).join('');
    state.steps.forEach((s, i) => bindStop(s, i));
    initSortable();
    refreshSide();
  }

  function initSortable() {
    if (!window.Sortable) return;
    Sortable.create($('#stops'), {
      handle: '.handle', animation: 150, ghostClass: 'sortable-ghost',
      onEnd: (evt) => {
        if (evt.oldIndex === evt.newIndex) return;
        const [moved] = state.steps.splice(evt.oldIndex, 1);
        state.steps.splice(evt.newIndex, 0, moved);
        markDirty();
        rerenderStops();
      },
    });
  }

  // ---------- Map details ----------
  function field(label, html, help = '') {
    return `<div class="field"><label>${label}</label>${html}${help ? `<span class="help">${help}</span>` : ''}</div>`;
  }

  function renderMapDetails() {
    const m = state.map;
    return `
      <section class="card stack-16">
        <div class="section-title"><h2>Map details</h2><p>What players see on the home screen and before they start.</p></div>
        <div class="grid-2">
          ${field('Map name', `<input type="text" data-m="name" value="${esc(m.name)}" placeholder="e.g. Crumbs &amp; Clouds">`)}
          ${field('Price per person', `<div class="input-prefix"><span>A$</span><input type="number" min="0" step="0.5" data-m="cost" value="${esc(m.cost)}"></div>`, 'Stripe is updated to match when you sync the price.')}
        </div>
        <div class="grid-2">
          ${field('Area', `<input type="text" data-m="location" value="${esc(m.location)}" placeholder="e.g. The Dandenongs">`, 'Shown as “<b>Area</b> | first tag”.')}
          ${field('Tags', chipInput('tags', m.tags, 'e.g. Driving & Nature'), 'The first tag shows on the home card. Press Enter to add.')}
        </div>
        ${field('Description', `<textarea data-m="description" rows="3" placeholder="One or two sentences that make someone want to go.">${esc(m.description)}</textarea><div class="counter" data-count="description"></div>`,
          '<span class="example">Ascend for a bird’s-eye view, wander through a hidden woodland sanctuary, and lose yourself in the mist of a mountain cascade.</span>')}
        <div class="drop" data-drop="map-image">
          <div class="thumb" style="background-image:url('${esc(publicUrl(m.image_url))}')"></div>
          <div><b>Cover image</b><p class="help small muted">Drop an image here or click to choose. Landscape works best.</p></div>
          <input type="file" accept="image/*" hidden>
        </div>
        <div class="grid-3">
          ${field('How long it takes', `<div class="input-prefix"><input type="text" data-m="duration_hours" value="${esc(m.duration_hours)}" placeholder="e.g. 3-4" style="border-radius:8px 0 0 8px"><span style="border-radius:0 8px 8px 0;border-left:none;border-right:1px solid var(--line)">hours</span></div>`)}
          ${field('When to start', `<input type="text" data-m="completion_hours" value="${esc(m.completion_hours)}" placeholder="e.g. Latest start time is 2pm">`)}
          ${field('Group size (optional)', `<input type="text" data-m="number_of_attendees" value="${esc(m.number_of_attendees)}" placeholder="e.g. 1-4 people">`)}
        </div>
        <div class="grid-2">
          ${field('What to bring', chipInput('requirements', m.requirements, 'e.g. Comfortable shoes'), 'Press Enter to add each one.')}
          ${field('What’s included', chipInput('inclusions', m.inclusions, 'e.g. 3 stops'), 'Press Enter to add each one.')}
        </div>
        ${field('Welcome message', `<textarea data-m="start_map_words" rows="2" placeholder="Shown on the first screen after they start.">${esc(m.start_map_words)}</textarea>`,
          '<span class="example">This Avencha is all around the Melbourne CBD. It’s quite walkable, but you can also hop onto trams to get around faster. Good luck and most of all, enjoy!</span>')}
        <details class="more">
          <summary>Advanced</summary>
          ${field('Product ID', `<input type="text" data-m="product_id" value="${esc(m.product_id)}" placeholder="${esc('map_' + (slugify(m.name) || 'name'))}">`, 'Links this map to its Stripe product. Filled in automatically from the name if left empty. Don’t change it once a map is live.')}
        </details>
      </section>`;
  }

  function chipInput(key, values, placeholder) {
    return `<div class="stack-8" data-chips="${key}">
      <div class="chips">${values.map((v, i) => `<span class="chip">${esc(v)}<button type="button" class="x" data-chip-remove="${i}" aria-label="Remove ${esc(v)}">×</button></span>`).join('')}</div>
      <input type="text" placeholder="${esc(placeholder)}">
    </div>`;
  }

  function bindChipInput(root, arr, onChange) {
    const input = $('input', root);
    input.addEventListener('keydown', (e) => {
      if ((e.key === 'Enter' || e.key === ',') && input.value.trim()) {
        e.preventDefault();
        const v = input.value.trim().replace(/,$/, '');
        input.value = '';
        if (!arr.includes(v)) arr.push(v);
        onChange();
      }
    });
    input.addEventListener('blur', () => {
      const v = input.value.trim();
      if (!v) return;
      input.value = '';
      if (!arr.includes(v)) arr.push(v);
      onChange();
    });
    $$('[data-chip-remove]', root).forEach((b) => b.addEventListener('click', () => { arr.splice(Number(b.dataset.chipRemove), 1); onChange(); }));
  }

  function bindMapDetails() {
    const m = state.map;
    $$('[data-m]', app).forEach((el) => {
      el.addEventListener('input', () => {
        const k = el.dataset.m;
        m[k] = k === 'cost' ? (el.value === '' ? '' : Number(el.value)) : el.value;
        if (k === 'name') $('.editor-head h1').textContent = el.value || 'New map';
        if (k === 'description') updateCounter('description', el.value, 160);
        if (k === 'cost' || k === 'name' || k === 'product_id') state.stripe = null;
        markDirty();
      });
    });
    updateCounter('description', m.description, 160);
    ['tags', 'requirements', 'inclusions'].forEach((k) => rebindChips(k));
    bindDrop($('[data-drop="map-image"]', app), async (file) => {
      const path = await uploadImage(file, 'cover');
      if (!path) return;
      m.image_url = path;
      $('[data-drop="map-image"] .thumb', app).style.backgroundImage = `url('${publicUrl(path)}')`;
      markDirty();
    });
  }

  function rebindChips(k) {
    const m = state.map;
    const root = $(`[data-chips="${k}"]`, app);
    const fresh = root.cloneNode(true);
    root.replaceWith(fresh);
    const placeholder = $('input', fresh).placeholder;
    bindChipInput(fresh, m[k], () => {
      markDirty();
      const tmp = document.createElement('div');
      tmp.innerHTML = chipInput(k, m[k], placeholder);
      $(`[data-chips="${k}"]`, app).replaceWith(tmp.firstElementChild);
      rebindChips(k);
      $(`[data-chips="${k}"] input`, app).focus();
    });
  }

  function updateCounter(key, value, soft) {
    const el = $(`[data-count="${key}"]`, app);
    if (!el) return;
    const n = (value || '').length;
    el.textContent = `${n} characters${n > soft ? ' · consider trimming, the home card shows about 3 lines' : ''}`;
  }

  // ---------- Stops ----------
  function stepIssues(step) {
    const issues = [];
    if (!step.location.trim()) issues.push('Add the place name');
    if (step.latitude == null || step.longitude == null) issues.push('Set the location pin');
    if (!step.map_url) issues.push('Add the area map image');
    const err = P.validate(step.step_type, puzzleData(step));
    if (err) issues.push(err);
    return issues;
  }

  function renderStop(step, i) {
    const open = state.open.has(step.uid);
    const issues = stepIssues(step);
    return `
      <article class="card stop ${open ? 'open' : ''}" id="stop-${step.uid}" data-uid="${step.uid}">
        <div class="stop-head" data-toggle>
          <span class="handle" title="Drag to reorder" aria-label="Drag to reorder">⠿</span>
          <span class="num">${i + 1}</span>
          <div>
            <div class="title">${esc(step.location || 'New stop')}</div>
            <div class="meta">${esc(TYPE_LABEL[step.step_type])}${step.latitude != null ? ' · pin set' : ''}</div>
          </div>
          <span class="issues">${issues.length ? `<span class="pill pill-draft">${issues.length} to do</span>` : '<span class="pill pill-live">Ready</span>'}</span>
          <span class="chev">›</span>
        </div>
        <div class="stop-body stack-16">${open ? renderStopBody(step, i) : ''}</div>
      </article>`;
  }

  function renderStopBody(step, i) {
    const isLast = i === state.steps.length - 1;
    const snippets = loadSnippets();
    return `
      <div class="stop-section stack-16">
        <h4>1. The place</h4>
        <p class="where">Search for it, paste a Google Maps link, or click the map to drop the pin.</p>
        ${field('Place name', `<input type="text" data-s="location" value="${esc(step.location)}" placeholder="e.g. Olinda Falls">`, 'This is the answer players are working towards, and the name shown when they arrive.')}
        <div class="row">
          <input type="search" data-search placeholder="Search a place, or paste a Google Maps link / coordinates" style="flex:1">
          <button class="btn btn-secondary" type="button" data-search-btn>Find</button>
        </div>
        <ul class="results" data-results hidden></ul>
        <div class="loc-map" data-leaflet></div>
        <div class="row small">
          <span class="muted" data-coords>${step.latitude != null ? `Pin: ${step.latitude.toFixed(6)}, ${step.longitude.toFixed(6)}` : 'No pin yet'}</span>
          <label class="switch row-end"><input type="checkbox" data-s="use_coords" ${step.use_coords ? 'checked' : ''}> Directions go to the exact pin</label>
        </div>
        <p class="help small muted">Leave the switch off to send players to the place name (best for venues). Turn it on for spots Maps doesn't know by name, like a lookout or a hidden path.</p>
        ${field('Opening hours (optional)', `<input type="text" data-s="opening_hours" value="${esc(step.opening_hours)}" placeholder="e.g. 10am - 5pm">`)}
      </div>

      <div class="stop-section stack-16">
        <h4>2. The puzzle</h4>
        <p class="where">Players solve this to work out where the stop is.</p>
        <div class="type-picker">${TYPES.map((t) => `<button type="button" class="type-opt ${step.step_type === t.value ? 'active' : ''}" data-type="${t.value}"><b>${t.label}</b><span>${t.blurb}</span></button>`).join('')}</div>
        <div data-puzzle>${renderPuzzle(step)}</div>
      </div>

      <div class="stop-section stack-16">
        <h4>3. Before the clue: area map</h4>
        <p class="where">A square map shown just before players get this stop's clue. Show the general area, not the exact spot.</p>
        <div class="drop" data-drop="map_url">
          <div class="thumb tall" style="background-image:url('${esc(publicUrl(step.map_url))}');flex-basis:120px;height:120px"></div>
          <div><b>Area map image</b><p class="help small muted">Drop a square image here, or click to choose.</p></div>
          <input type="file" accept="image/*" hidden>
        </div>
        <div class="row"><button class="btn btn-accent btn-sm" type="button" data-snapshot>Generate area map</button><span class="help small muted">Draws the area shown in the map above in the Avencha style. Zoom out until the spot isn't obvious, then click.</span></div>
        <details class="more">
          <summary>Area map style</summary>
          <div class="row">
            <label class="switch"><input type="checkbox" data-art="tracks" ${artPrefs().tracks ? 'checked' : ''}> Walking tracks</label>
            <label class="switch"><input type="checkbox" data-art="streams" ${artPrefs().streams ? 'checked' : ''}> Creeks</label>
            <label class="switch">Background <input type="color" data-art="background" value="${esc(artPrefs().background)}"></label>
            <label class="switch">Lines <input type="color" data-art="line" value="${esc(artPrefs().line)}"></label>
          </div>
        </details>
        <div class="art-preview" data-art-preview hidden>
          <img alt="Generated area map preview">
          <div class="stack-8">
            <b>Use this map?</b>
            <p class="help small muted">Check it doesn't give the exact spot away.</p>
            <div class="row">
              <button class="btn btn-primary btn-sm" type="button" data-art-use>Use this map</button>
              <button class="btn btn-text btn-sm" type="button" data-art-cancel>Cancel</button>
            </div>
          </div>
        </div>
      </div>

      <div class="stop-section stack-16">
        <h4>4. When they arrive</h4>
        <p class="where">Shown after they solve the puzzle, under the place name, with a Directions button.</p>
        ${field('Quick tip', `<textarea data-s="notes" rows="2" placeholder="e.g. Entry is free, so just walk right in!">${esc(step.notes)}</textarea>`, 'Shown first. Keep it to one or two lines.')}
        <div class="snippets">${snippets.map((sn, k) => `<span class="chip"><button type="button" class="x" style="padding:0;color:inherit" data-snippet="${k}" title="Add to quick tip">+ ${esc(sn)}</button><button type="button" class="x" data-snippet-del="${k}" aria-label="Delete this shortcut" title="Delete this shortcut">×</button></span>`).join('')}
          <button type="button" class="btn btn-text btn-sm" data-snippet-save>Save the quick tip as a shortcut</button></div>
        ${field('About this spot & getting there', `<textarea data-s="description" rows="4" placeholder="What makes it special, and anything they need to know to find it.">${esc(step.description)}</textarea>`,
          '<span class="example">To get there, you’ll want to park at Osprey Track and take the Kayeema Track 350 metres to the left until you get to the lookout.</span>')}
        <details class="more">
          <summary>Parking and walking helper</summary>
          <div class="stack-8">
            <div class="grid-2">
              ${field('Park at', '<input type="text" data-park placeholder="e.g. Osprey Track">')}
              ${field('Then', '<input type="text" data-walk placeholder="e.g. take the Kayeema Track 350 metres to the left">')}
            </div>
            <button class="btn btn-secondary btn-sm" type="button" data-park-insert>Add to “getting there”</button>
          </div>
        </details>
        <div class="drop" data-drop="directions_image">
          <div class="thumb" style="background-image:url('${esc(publicUrl(step.directions_image))}')"></div>
          <div><b>Directions image (optional)</b><p class="help small muted">For hard-to-find spots, e.g. a photo with an arrow.</p></div>
          <input type="file" accept="image/*" hidden>
        </div>
        ${step.directions_image ? '<button class="btn btn-danger" type="button" data-clear="directions_image">Remove directions image</button>' : ''}
      </div>

      <div class="stop-section stack-16">
        <h4>5. When they leave</h4>
        <p class="where">${isLast ? 'This is the last stop: shown on the finish screen after “We hope you enjoyed …”.' : 'Shown on the “Ready for your next spot?” screen.'}</p>
        ${field('Send-off', `<textarea data-s="final_words" rows="3" placeholder="A warm sign-off, maybe a reason to come back.">${esc(step.final_words)}</textarea>`,
          '<span class="example">We hope you enjoyed Olinda Falls! It’s a peaceful little waterfall surrounded by the best of Australian nature.</span>')}
      </div>

      <details class="more">
        <summary>Venue inclusion (for partner venues)</summary>
        <div class="stack-16">
          ${field('What’s included', `<input type="text" data-s="inclusion_title" value="${esc(step.inclusion_title)}" placeholder="e.g. 1 drink for each person">`)}
          ${field('Options', `<input type="text" data-s="inclusion_options" value="${esc(step.inclusion_options)}" placeholder="e.g. Aperol Spritz, Pint of Beer or Soft Drink">`)}
          ${field('Instructions', `<textarea data-s="inclusion_instructions" rows="2" placeholder="e.g. The staff will scan the QR code above to redeem your drink">${esc(step.inclusion_instructions)}</textarea>`)}
        </div>
      </details>

      <div class="row">
        <button class="btn btn-danger" type="button" data-remove-stop>Remove this stop</button>
      </div>`;
  }

  // ---------- Puzzle editors ----------
  function renderPuzzle(step) {
    const d = puzzleData(step);
    switch (step.step_type) {
      case 'clue':
        return `<div class="stack-16">
          ${field('Answer', `<input type="text" data-p="answer" value="${esc(d.answer)}" placeholder="e.g. Burke's Lookout">`, 'Players can be up to 2 letters off, and a leading “The” is ignored.')}
          <div class="field"><label>Riddle lines</label>
            <div class="stack-8" data-lines>${(d.textList.length ? d.textList : ['']).map((t, k) => `<div class="row"><textarea data-line="${k}" rows="2" style="flex:1" placeholder="Line ${k + 1}">${esc(t)}</textarea><button type="button" class="btn btn-danger" data-line-remove="${k}" aria-label="Remove line">×</button></div>`).join('')}</div>
            <button type="button" class="btn btn-text" data-line-add style="align-self:flex-start">+ Add a line</button>
            <span class="help">Each line is revealed one at a time.</span>
          </div>
          ${field('Hint', `<textarea data-p="hint" rows="2" placeholder="A more direct nudge if they're stuck.">${esc(d.hint)}</textarea>`)}
        </div>`;
      case 'wordscramble':
        return `<div class="stack-16">
          ${field('Answer', `<input type="text" data-p="answer" value="${esc(d.answer)}" placeholder="e.g. Hamer Hall Lookout">`)}
          <div class="row"><button class="btn btn-accent btn-sm" type="button" data-generate>${d.clue ? 'Scramble again' : 'Scramble it'}</button><span class="help small muted">The hint keeps 2 letters per word in the right place (shown in gold in the app).</span></div>
          ${d.clue ? `<div class="puzzle-preview stack-8"><div><span class="label">Puzzle:</span> ${esc(d.clue.toUpperCase())}</div><div><span class="label">Hint:</span> ${esc(d.hint.toUpperCase())}</div></div>` : ''}
        </div>`;
      case 'cipher': {
        const answerOk = d.answer && d.textList?.length;
        return `<div class="stack-16">
          ${field('Answer', `<input type="text" data-p="answer" value="${esc(d.answer)}" placeholder="e.g. Waterfall">`, 'Letters only, one wheel per letter. Shorter words (under 10 letters) work best.')}
          <div class="row"><button class="btn btn-accent btn-sm" type="button" data-generate>${answerOk ? 'Make new wheels' : 'Make the wheels'}</button></div>
          ${answerOk ? `<div class="puzzle-preview stack-8"><span class="label">Wheels (right letter in gold):</span>
            <div class="cipher-cols">${d.textList.map((col, k) => `<div>${col.split('').map((ch) => `<span class="${ch === d.answer[k] ? 'right' : ''}">${ch}</span>`).join('')}</div>`).join('')}</div>
            <span class="label">After a hint:</span>
            <div class="cipher-cols">${d.hint.map((col, k) => `<div>${col.split('').map((ch) => `<span class="${ch === d.answer[k] ? 'right' : ''}">${ch}</span>`).join('')}</div>`).join('')}</div></div>` : ''}
        </div>`;
      }
      case 'wordsearch': {
        const has = d.wordsearch && d.wordsearch.length === 81;
        return `<div class="stack-16">
          ${field('Words to find', `<input type="text" data-p="answer" value="${esc(d.answer)}" placeholder="e.g. Koorie Heritage Trust">`, 'Separate words with spaces. Each word up to 9 letters. Together they should name the place.')}
          <div class="row"><button class="btn btn-accent btn-sm" type="button" data-generate>${has ? 'Make a new grid' : 'Make the grid'}</button>
          <label class="switch"><input type="checkbox" data-ws-easy> Easier (no backwards words)</label></div>
          ${has ? `<div class="puzzle-preview stack-8"><span class="label">${esc(d.numberOfWords)} words to find (highlighted):</span>${wordSearchGrid(d)}</div>` : ''}
        </div>`;
      }
      case 'crossword':
        return `<div class="stack-16">
          <div class="field"><label>Answers and clues</label>
            <div class="stack-8">${(d.entries || []).map((e, k) => `<div class="grid-2"><input type="text" data-cw-answer="${k}" value="${esc(e.answer)}" placeholder="Answer ${k + 1}"><div class="row"><input type="text" data-cw-clue="${k}" value="${esc(e.clue)}" placeholder="Clue for answer ${k + 1}" style="flex:1"><button type="button" class="btn btn-danger" data-cw-remove="${k}" aria-label="Remove">×</button></div></div>`).join('')}</div>
            <button type="button" class="btn btn-text" data-cw-add style="align-self:flex-start">+ Add an answer</button>
            <span class="help">Each answer needs a letter in common with another one so they can cross.</span>
          </div>
          <div class="row"><button class="btn btn-accent btn-sm" type="button" data-generate>${d.clues?.length ? 'Lay it out again' : 'Lay out the crossword'}</button></div>
          ${d.clues?.length ? `<div class="puzzle-preview stack-8">${crosswordGrid(d)}<div class="small">${d.clues.map((c) => `<div><span class="label">${c.number} ${c.direction}:</span> ${esc(c.clue)} (${c.answer.length})</div>`).join('')}</div></div>` : ''}
        </div>`;
      case 'jumpgame':
        return `<div class="stack-16"><p class="muted small">A mini game. Players reach the end to reveal the stop, so there's nothing to set up.</p></div>`;
      default: return '';
    }
  }

  function wordSearchGrid(d) {
    const size = 9;
    const words = (d.answer || '').toUpperCase().split(/\s+/).map(P.lettersOnly).filter(Boolean);
    const hits = new Set();
    const dirs = [[0, 1], [1, 0], [1, 1], [-1, 1], [0, -1], [-1, 0], [-1, -1], [1, -1]];
    const at = (r, c) => d.wordsearch[r * size + c];
    for (const w of words) for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) for (const [dr, dc] of dirs) {
      let ok = true;
      for (let i = 0; i < w.length; i++) { const rr = r + dr * i, cc = c + dc * i; if (rr < 0 || rr >= size || cc < 0 || cc >= size || at(rr, cc) !== w[i]) { ok = false; break; } }
      if (ok) for (let i = 0; i < w.length; i++) hits.add((r + dr * i) * size + (c + dc * i));
    }
    return `<div class="ws-grid" style="grid-template-columns:repeat(9,24px)">${d.wordsearch.split('').map((ch, k) => `<div class="${hits.has(k) ? 'hit' : ''}">${ch}</div>`).join('')}</div>`;
  }

  function crosswordGrid(d) {
    const n = d.gridSize;
    const cells = {};
    const nums = {};
    d.clues.forEach((c) => {
      nums[`${c.startRow},${c.startCol}`] = c.number;
      for (let i = 0; i < c.answer.length; i++) {
        const r = c.startRow + (c.direction === 'down' ? i : 0), col = c.startCol + (c.direction === 'across' ? i : 0);
        cells[`${r},${col}`] = c.answer[i];
      }
    });
    let html = '';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
      const v = cells[`${r},${c}`];
      html += `<div class="${v ? 'cell' : ''}" title="${nums[`${r},${c}`] || ''}">${v || ''}</div>`;
    }
    return `<div class="cw-grid" style="grid-template-columns:repeat(${n},24px)">${html}</div>`;
  }

  function generatePuzzle(step, root) {
    const d = puzzleData(step);
    switch (step.step_type) {
      case 'wordscramble':
        if (!d.answer.trim()) return toast('Type the answer first.', true);
        Object.assign(d, P.wordScramble(d.answer));
        break;
      case 'cipher': {
        const letters = P.lettersOnly(d.answer);
        if (!letters) return toast('Type the answer first.', true);
        if (letters.length > 14) toast('That’s a lot of wheels. Consider a shorter answer.');
        Object.assign(d, P.cipher(d.answer));
        break;
      }
      case 'wordsearch': {
        if (!d.answer.trim()) return toast('Type the words first.', true);
        const easy = $('[data-ws-easy]', root)?.checked;
        const res = P.wordSearch(d.answer, { easy });
        if (res.error) return toast(res.error, true);
        Object.assign(d, res);
        break;
      }
      case 'crossword': {
        const res = P.crossword(d.entries);
        if (res.error) return toast(res.error, true);
        d.clues = res.clues; d.gridSize = res.gridSize;
        break;
      }
    }
    step.puzzle[step.step_type] = d;
    markDirty();
    $('[data-puzzle]', root).innerHTML = renderPuzzle(step);
    bindPuzzle(step, root);
  }

  function bindPuzzle(step, root) {
    const box = $('[data-puzzle]', root);
    const d = puzzleData(step);
    step.puzzle[step.step_type] = d;
    const rerender = () => { box.innerHTML = renderPuzzle(step); bindPuzzle(step, root); markDirty(); refreshStopHead(step); };

    $$('[data-p]', box).forEach((el) => el.addEventListener('input', () => {
      d[el.dataset.p] = el.value;
      // answer changed: generated parts are stale
      if (el.dataset.p === 'answer') {
        if (step.step_type === 'wordscramble') { d.clue = ''; d.hint = ''; }
        if (step.step_type === 'cipher') { d.textList = []; d.hint = []; }
        if (step.step_type === 'wordsearch') { d.wordsearch = ''; }
        const prev = box.querySelector('.puzzle-preview');
        if (prev) prev.remove();
      }
      markDirty(); refreshStopHead(step);
    }));
    $$('[data-line]', box).forEach((el) => el.addEventListener('input', () => { d.textList[Number(el.dataset.line)] = el.value; markDirty(); refreshStopHead(step); }));
    $('[data-line-add]', box)?.addEventListener('click', () => { d.textList.push(''); rerender(); });
    $$('[data-line-remove]', box).forEach((b) => b.addEventListener('click', () => { d.textList.splice(Number(b.dataset.lineRemove), 1); if (!d.textList.length) d.textList.push(''); rerender(); }));
    $$('[data-cw-answer]', box).forEach((el) => el.addEventListener('input', () => { d.entries[Number(el.dataset.cwAnswer)].answer = el.value; d.clues = []; markDirty(); }));
    $$('[data-cw-clue]', box).forEach((el) => el.addEventListener('input', () => {
      const k = Number(el.dataset.cwClue);
      d.entries[k].clue = el.value;
      const ans = P.lettersOnly(d.entries[k].answer);
      (d.clues || []).forEach((c) => { if (c.answer === ans) c.clue = el.value; });
      markDirty();
    }));
    $('[data-cw-add]', box)?.addEventListener('click', () => { d.entries.push({ clue: '', answer: '' }); rerender(); });
    $$('[data-cw-remove]', box).forEach((b) => b.addEventListener('click', () => { d.entries.splice(Number(b.dataset.cwRemove), 1); d.clues = []; rerender(); }));
    $('[data-generate]', box)?.addEventListener('click', () => { generatePuzzle(step, root); refreshStopHead(step); });
  }

  // ---------- Bind a stop ----------
  function bindStop(step, i) {
    const root = document.getElementById(`stop-${step.uid}`);
    $('[data-toggle]', root).addEventListener('click', (e) => {
      if (e.target.closest('.handle')) return;
      if (state.open.has(step.uid)) state.open.delete(step.uid); else state.open.add(step.uid);
      const body = $('.stop-body', root);
      if (state.open.has(step.uid)) {
        root.classList.add('open');
        body.innerHTML = renderStopBody(step, state.steps.indexOf(step));
        bindStopBody(step, root);
      } else {
        root.classList.remove('open');
        destroyLeaflet(step.uid);
        body.innerHTML = '';
      }
    });
    if (state.open.has(step.uid)) bindStopBody(step, root);
  }

  function refreshStopHead(step) {
    const root = document.getElementById(`stop-${step.uid}`);
    if (!root) return;
    const issues = stepIssues(step);
    $('.title', root).textContent = step.location || 'New stop';
    $('.meta', root).textContent = `${TYPE_LABEL[step.step_type]}${step.latitude != null ? ' · pin set' : ''}`;
    $('.issues', root).innerHTML = issues.length ? `<span class="pill pill-draft">${issues.length} to do</span>` : '<span class="pill pill-live">Ready</span>';
  }

  function bindStopBody(step, root) {
    $$('[data-s]', root).forEach((el) => {
      const evt = el.type === 'checkbox' ? 'change' : 'input';
      el.addEventListener(evt, () => {
        step[el.dataset.s] = el.type === 'checkbox' ? el.checked : el.value;
        markDirty();
        refreshStopHead(step);
      });
    });
    // puzzle type
    $$('[data-type]', root).forEach((b) => b.addEventListener('click', () => {
      const t = b.dataset.type;
      if (t === step.step_type) return;
      const prevAnswer = (puzzleData(step).answer || step.location || '').toString();
      step.step_type = t;
      if (!step.puzzle[t]) {
        step.puzzle[t] = defaultPuzzle(t);
        if ('answer' in step.puzzle[t] && prevAnswer) step.puzzle[t].answer = prevAnswer;
      }
      $$('[data-type]', root).forEach((x) => x.classList.toggle('active', x.dataset.type === t));
      $('[data-puzzle]', root).innerHTML = renderPuzzle(step);
      bindPuzzle(step, root);
      markDirty(); refreshStopHead(step);
    }));
    bindPuzzle(step, root);

    // snippets
    $$('[data-snippet]', root).forEach((b) => b.addEventListener('click', () => {
      const text = loadSnippets()[Number(b.dataset.snippet)];
      const ta = $('[data-s="notes"]', root);
      ta.value = ta.value.trim() ? `${ta.value.trim()} ${text}` : text;
      step.notes = ta.value;
      markDirty();
    }));
    const redrawSnippets = () => {
      const body = $('.stop-body', root);
      const scroll = window.scrollY;
      destroyLeaflet(step.uid);
      body.innerHTML = renderStopBody(step, state.steps.indexOf(step));
      bindStopBody(step, root);
      window.scrollTo(0, scroll);
    };
    $$('[data-snippet-del]', root).forEach((b) => b.addEventListener('click', () => {
      const list = loadSnippets(); list.splice(Number(b.dataset.snippetDel), 1); saveSnippets(list); redrawSnippets();
    }));
    $('[data-snippet-save]', root).addEventListener('click', () => {
      const text = step.notes.trim();
      if (!text) return toast('Write a quick tip first, then save it as a shortcut.', true);
      const list = loadSnippets();
      if (!list.includes(text)) { list.push(text); saveSnippets(list); }
      toast('Saved as a shortcut for every stop');
      redrawSnippets();
    });
    // parking helper
    $('[data-park-insert]', root).addEventListener('click', () => {
      const park = $('[data-park]', root).value.trim();
      const walk = $('[data-walk]', root).value.trim();
      if (!park && !walk) return toast('Fill in where to park and/or what to do next.', true);
      let sentence = park ? `To get there, park at ${park}` : 'To get there,';
      if (walk) sentence += park ? ` and ${walk}` : ` ${walk}`;
      sentence = sentence.replace(/\s+/g, ' ').trim();
      if (!/[.!?]$/.test(sentence)) sentence += '.';
      const ta = $('[data-s="description"]', root);
      ta.value = ta.value.trim() ? `${ta.value.trim()}\n\n${sentence}` : sentence;
      step.description = ta.value;
      $('[data-park]', root).value = ''; $('[data-walk]', root).value = '';
      markDirty();
    });
    // images
    ['map_url', 'directions_image'].forEach((key) => {
      const drop = $(`[data-drop="${key}"]`, root);
      bindDrop(drop, async (file) => {
        const path = await uploadImage(file, key === 'map_url' ? 'area' : 'directions');
        if (!path) return;
        step[key] = path;
        $('.thumb', drop).style.backgroundImage = `url('${publicUrl(path)}')`;
        markDirty(); refreshStopHead(step);
      });
    });
    $('[data-clear="directions_image"]', root)?.addEventListener('click', (e) => {
      step.directions_image = '';
      $('[data-drop="directions_image"] .thumb', root).style.backgroundImage = '';
      e.target.remove();
      markDirty();
    });
    $('[data-snapshot]', root).addEventListener('click', () => snapshotArea(step, root));
    $$('[data-art]', root).forEach((el) => el.addEventListener('change', () => {
      const p = artPrefs();
      p[el.dataset.art] = el.type === 'checkbox' ? el.checked : el.value;
      saveArtPrefs(p);
    }));
    $('[data-remove-stop]', root).addEventListener('click', () => {
      if (!confirm(`Remove “${step.location || 'this stop'}”? It's only deleted when you save.`)) return;
      if (step.id) state.removedStepIds.push(step.id);
      state.steps.splice(state.steps.indexOf(step), 1);
      state.open.delete(step.uid);
      markDirty();
      rerenderStops();
    });

    // location search + map
    const search = $('[data-search]', root);
    const doSearch = () => findPlace(step, root, search.value);
    $('[data-search-btn]', root).addEventListener('click', doSearch);
    search.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doSearch(); } });
    initLeaflet(step, root);
  }

  // ---------------------------------------------------------------------------
  // Locations
  // ---------------------------------------------------------------------------
  function parseCoordinates(text) {
    const t = (text || '').trim();
    let m = t.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/); // a place's own pin in a Google Maps link
    if (m) return [Number(m[1]), Number(m[2])];
    m = t.match(/[?&](?:q|query|ll|destination)=(-?\d+\.\d+),\s*(-?\d+\.\d+)/);
    if (m) return [Number(m[1]), Number(m[2])];
    m = t.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/); // map centre
    if (m) return [Number(m[1]), Number(m[2])];
    m = t.match(/^(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)$/); // plain "lat, lng"
    if (m) return [Number(m[1]), Number(m[2])];
    return null;
  }
  function placeNameFromGoogleLink(text) {
    const m = (text || '').match(/\/maps\/place\/([^/@]+)/);
    return m ? decodeURIComponent(m[1].replace(/\+/g, ' ')) : '';
  }

  async function findPlace(step, root, text) {
    const results = $('[data-results]', root);
    results.hidden = true;
    const q = (text || '').trim();
    if (!q) return;
    if (/maps\.app\.goo\.gl|goo\.gl\/maps/.test(q)) {
      return toast('Short Google links can’t be read. Open the link, then copy the full address from the browser bar and paste that.', true);
    }
    const coords = parseCoordinates(q);
    if (coords) {
      const name = placeNameFromGoogleLink(q);
      setPin(step, root, coords[0], coords[1], true);
      if (name && !step.location) { step.location = name; $('[data-s="location"]', root).value = name; }
      toast(name ? `Pin set for ${name}` : 'Pin set from coordinates');
      refreshStopHead(step);
      return;
    }
    try {
      const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&countrycodes=au&q=${encodeURIComponent(q)}`;
      const res = await fetch(url, { headers: { Accept: 'application/json' } });
      const data = await res.json();
      if (!data.length) { toast('No matches. Try adding the suburb, or paste a Google Maps link.', true); return; }
      results.innerHTML = data.map((r, k) => `<li data-k="${k}"><b>${esc(r.name || r.display_name.split(',')[0])}</b><br><span class="muted">${esc(r.display_name)}</span></li>`).join('');
      results.hidden = false;
      $$('li', results).forEach((li) => li.addEventListener('click', () => {
        const r = data[Number(li.dataset.k)];
        setPin(step, root, Number(r.lat), Number(r.lon), true);
        if (!step.location) { step.location = r.name || r.display_name.split(',')[0]; $('[data-s="location"]', root).value = step.location; }
        results.hidden = true;
        refreshStopHead(step);
      }));
    } catch (e) {
      toast('Place search isn’t available right now. Paste a Google Maps link instead.', true);
    }
  }

  function initLeaflet(step, root) {
    const el = $('[data-leaflet]', root);
    if (!el || !window.L) return;
    const has = step.latitude != null && step.longitude != null;
    const map = L.map(el, { scrollWheelZoom: false }).setView(has ? [step.latitude, step.longitude] : [-37.8136, 144.9631], has ? 15 : 10);
    // Google-like street map by default, with a satellite option for car parks, tracks and lookouts.
    // Esri tiles need no API key (CARTO's now do).
    const esri = (svc) => `https://server.arcgisonline.com/ArcGIS/rest/services/${svc}/MapServer/tile/{z}/{y}/{x}`;
    const streets = L.tileLayer(esri('World_Street_Map'), {
      maxZoom: 19, attribution: 'Map © Esri, HERE, Garmin, OpenStreetMap contributors',
    });
    const satellite = L.tileLayer(esri('World_Imagery'), {
      maxZoom: 19, attribution: 'Imagery © Esri, Maxar, Earthstar Geographics',
    });
    const roads = L.tileLayer(esri('Reference/World_Transportation'), { maxZoom: 19, pane: 'overlayPane' });
    const labels = L.tileLayer(esri('Reference/World_Boundaries_and_Places'), { maxZoom: 19, pane: 'overlayPane' });
    streets.addTo(map);
    L.control.layers({ Map: streets, Satellite: L.layerGroup([satellite, roads, labels]) }, null, { position: 'topright', collapsed: false }).addTo(map);
    state.leaflet[step.uid] = { map, marker: null };
    if (has) addMarker(step, root);
    map.on('click', (e) => setPin(step, root, e.latlng.lat, e.latlng.lng, false));
    setTimeout(() => map.invalidateSize(), 50);
  }

  function addMarker(step, root) {
    const lf = state.leaflet[step.uid];
    if (!lf) return;
    if (lf.marker) lf.marker.remove();
    lf.marker = L.marker([step.latitude, step.longitude], { draggable: true }).addTo(lf.map);
    lf.marker.on('dragend', () => { const p = lf.marker.getLatLng(); setPin(step, root, p.lat, p.lng, false); });
  }

  function setPin(step, root, lat, lng, recentre) {
    step.latitude = Number(lat.toFixed(8));
    step.longitude = Number(lng.toFixed(8));
    const c = $('[data-coords]', root);
    if (c) c.textContent = `Pin: ${step.latitude.toFixed(6)}, ${step.longitude.toFixed(6)}`;
    addMarker(step, root);
    if (recentre && state.leaflet[step.uid]) state.leaflet[step.uid].map.setView([lat, lng], 16);
    markDirty(); refreshStopHead(step);
  }

  function destroyLeaflet(uid) { const lf = state.leaflet[uid]; if (lf) { lf.map.remove(); delete state.leaflet[uid]; } }
  function destroyLeaflets() { Object.keys(state.leaflet).forEach(destroyLeaflet); }

  // ---------- Area map generator (map-art.js) ----------
  const ART_DEFAULTS = { tracks: true, streams: true, background: '#061831', line: '#4AAEEB' };
  function artPrefs() {
    try { return { ...ART_DEFAULTS, ...(JSON.parse(localStorage.getItem('avencha_art')) || {}) }; } catch { return { ...ART_DEFAULTS }; }
  }
  function saveArtPrefs(p) { try { localStorage.setItem('avencha_art', JSON.stringify(p)); } catch { /* ignore */ } }

  async function snapshotArea(step, root) {
    const lf = state.leaflet[step.uid];
    if (!lf || !window.AvenchaMapArt) return;
    const btn = $('[data-snapshot]', root);
    const preview = $('[data-art-preview]', root);
    btn.disabled = true; btn.textContent = 'Drawing map… (can take up to a minute)';
    preview.hidden = true;
    try {
      const prefs = artPrefs();
      const bounds = AvenchaMapArt.boundsFromLeaflet(lf.map);
      const canvas = await AvenchaMapArt.render(bounds, { size: 1024, ...prefs });
      const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
      const url = URL.createObjectURL(blob);
      $('img', preview).src = url;
      $('img', preview).onclick = () => openLightbox(url);
      $('img', preview).title = 'Click to view larger';
      preview.hidden = false;
      preview.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      $('[data-art-cancel]', preview).onclick = () => { preview.hidden = true; URL.revokeObjectURL(url); };
      $('[data-art-use]', preview).onclick = async () => {
        const file = new File([blob], `${slugify(step.location) || 'stop'}-area.png`, { type: 'image/png' });
        const path = await uploadImage(file, 'area');
        if (!path) return;
        step.map_url = path;
        $('[data-drop="map_url"] .thumb', root).style.backgroundImage = `url('${publicUrl(path)}')`;
        preview.hidden = true;
        URL.revokeObjectURL(url);
        markDirty(); refreshStopHead(step);
        toast('Area map added');
      };
    } catch (e) {
      toast(e && /No roads/.test(e.message) ? e.message : 'Couldn’t reach the map data service. Try again in a minute, or upload an image instead.', true);
    } finally {
      btn.disabled = false; btn.textContent = 'Generate area map';
    }
  }

  // ---------------------------------------------------------------------------
  // Images
  // ---------------------------------------------------------------------------
  // Full-size image preview (click any thumbnail)
  function openLightbox(url) {
    if (!url) return;
    const box = document.createElement('div');
    box.className = 'lightbox';
    box.innerHTML = `<figure><img src="${esc(url)}" alt="Full-size preview"><figcaption>Shown at about the size it appears in the app. Click anywhere or press Esc to close.</figcaption></figure>`;
    const close = () => { box.remove(); document.removeEventListener('keydown', onKey); };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    box.addEventListener('click', close);
    document.addEventListener('keydown', onKey);
    document.body.appendChild(box);
  }
  const thumbUrl = (el) => { const m = (el?.style.backgroundImage || '').match(/url\(["']?(.*?)["']?\)/); return m && m[1] ? m[1] : ''; };

  function bindDrop(drop, onFile) {
    if (!drop) return;
    const input = $('input[type=file]', drop);
    const thumb = $('.thumb', drop);
    if (thumb) {
      thumb.title = 'Click to view larger';
      thumb.addEventListener('click', (e) => {
        const url = thumbUrl(thumb);
        if (!url) return; // no image yet: fall through to choosing a file
        e.stopPropagation();
        openLightbox(url);
      });
    }
    drop.addEventListener('click', (e) => { if (e.target !== input) input.click(); });
    input.addEventListener('change', () => { if (input.files[0]) onFile(input.files[0]); input.value = ''; });
    drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('over'));
    drop.addEventListener('drop', (e) => {
      e.preventDefault(); drop.classList.remove('over');
      const f = e.dataTransfer.files[0];
      if (f && f.type.startsWith('image/')) onFile(f); else toast('That isn’t an image.', true);
    });
  }

  async function shrinkImage(file, maxSide = 1600) {
    if (!/^image\/(png|jpe?g|webp)$/.test(file.type)) return file;
    const bmp = await createImageBitmap(file).catch(() => null);
    if (!bmp || Math.max(bmp.width, bmp.height) <= maxSide) return file;
    const scale = maxSide / Math.max(bmp.width, bmp.height);
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const type = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
    const blob = await new Promise((r) => c.toBlob(r, type, 0.85));
    return new File([blob], file.name, { type });
  }

  async function uploadImage(file, kind) {
    if (file.size > 15 * 1024 * 1024) { toast('That image is over 15 MB. Use a smaller one.', true); return null; }
    toast('Uploading image…');
    try {
      const small = await shrinkImage(file);
      const folder = slugify(state.map.name) || 'untitled';
      const ext = (small.name.split('.').pop() || 'png').toLowerCase().replace(/[^a-z0-9]/g, '');
      const name = `${folder}/${kind}-${Date.now()}.${ext}`;
      const { error } = await sb.storage.from(BUCKET).upload(name, small, { contentType: small.type, upsert: false });
      if (error) throw error;
      toast('Image uploaded');
      return `/storage/v1/object/public/${BUCKET}/${name}`;
    } catch (e) {
      toast(`Upload failed: ${e.message}`, true);
      return null;
    }
  }

  // ---------------------------------------------------------------------------
  // Side panel: preview, checklist, Stripe, publish
  // ---------------------------------------------------------------------------
  function mapIssues() {
    const m = state.map;
    const list = [];
    const push = (ok, text, level = 'bad') => list.push({ ok, text, level });
    push(!!m.name.trim(), 'Map name');
    push(Number(m.cost) >= 0.5, 'Price of at least $0.50');
    push(!!m.location.trim(), 'Area');
    push(m.tags.length > 0, 'At least one tag');
    push(!!m.description.trim(), 'Description');
    push(!!m.image_url, 'Cover image');
    push(!!m.duration_hours.trim(), 'How long it takes', 'warn');
    push(state.steps.length > 0, 'At least one stop');
    state.steps.forEach((s, i) => {
      const issues = stepIssues(s);
      push(!issues.length, `Stop ${i + 1}${s.location ? ` (${s.location})` : ''}${issues.length ? `: ${issues.join(', ').toLowerCase()}` : ''}`);
    });
    const st = state.stripe;
    if (!m.id) push(false, 'Save the map, then set up its Stripe price', 'warn');
    else if (!st) push(false, 'Checking the Stripe price…', 'warn');
    else if (st.error) push(false, `Stripe: ${st.error}`);
    else push(st.status === 'ok', st.status === 'ok' ? `Stripe price ${money(st.amountCents / 100)} (${st.livemode ? 'live' : 'test mode'})` : st.status === 'missing' ? 'No Stripe product yet' : `Stripe price is ${money(st.amountCents / 100)}, map says ${money(m.cost)}`);
    return list;
  }

  function refreshSide() {
    const side = $('#side');
    if (!side) return;
    const m = state.map;
    const issues = mapIssues();
    const blocking = issues.filter((x) => !x.ok && x.level === 'bad');
    const stripeNeedsSync = m.id && state.stripe && !state.stripe.error && state.stripe.status !== 'ok';
    side.innerHTML = `
      <div class="phone">
        <div class="phone-card">
          <div class="img" style="background-image:url('${esc(publicUrl(m.image_url))}')"><span class="price">${money(m.cost)}</span></div>
          <div class="txt">
            <span class="name">${esc(m.name || 'Map name')}</span>
            <span class="loc">${esc(m.location || 'Area')}${m.tags[0] ? ` | ${esc(m.tags[0])}` : ''}</span>
            <span class="desc">${esc(m.description || 'Description')}</span>
            <span class="sel">SELECT</span>
          </div>
        </div>
      </div>
      <div class="card stack-16">
        <h3>${m.is_published ? 'Live' : 'Ready to publish?'}</h3>
        <ul class="checklist">${issues.map((x) => `<li class="${x.ok ? 'ok' : x.level}"><span class="dot">${x.ok ? '✓' : x.level === 'warn' ? '!' : '×'}</span><span>${esc(x.text)}</span></li>`).join('')}</ul>
        ${stripeNeedsSync ? '<button class="btn btn-secondary" id="syncStripe" type="button">Set up Stripe price</button>' : ''}
        ${m.id && state.stripe?.status === 'ok' ? '<button class="btn btn-text" id="recheckStripe" type="button">Check Stripe again</button>' : ''}
        ${m.is_published
          ? '<button class="btn btn-secondary" id="publishBtn" type="button">Unpublish (hide from players)</button>'
          : `<button class="btn btn-primary" id="publishBtn" type="button" ${blocking.length || !m.id || state.stripe?.status !== 'ok' ? 'disabled' : ''}>Publish</button>
             ${blocking.length || !m.id || state.stripe?.status !== 'ok' ? '<p class="help small muted">Finish the items above to publish. You can save drafts any time.</p>' : ''}`}
      </div>`;
    $('#syncStripe')?.addEventListener('click', syncStripe);
    $('#recheckStripe')?.addEventListener('click', () => checkStripe(true));
    $('#publishBtn')?.addEventListener('click', togglePublish);
  }

  async function callSync(dryRun) {
    const { data, error } = await sb.functions.invoke('admin_sync_map_product', { body: { mapId: state.map.id, dryRun } });
    if (error) {
      let msg = error.message;
      try { const body = await error.context?.json?.(); if (body?.error) msg = body.error; } catch { /* ignore */ }
      return { error: msg };
    }
    return data;
  }

  async function checkStripe(force) {
    if (!state.map?.id) return;
    if (state.stripe && !force) return;
    state.stripe = null; refreshSide();
    state.stripe = await callSync(true);
    refreshSide();
  }

  async function syncStripe() {
    if (state.dirty) { const ok = await save(); if (!ok) return; }
    const btn = $('#syncStripe'); if (btn) { btn.disabled = true; btn.textContent = 'Setting up…'; }
    const res = await callSync(false);
    if (res.error) { toast(`Stripe: ${res.error}`, true); }
    else toast(`Stripe ${res.changed.length ? res.changed.join(', ') : 'already up to date'}`);
    state.stripe = res.error ? res : { ...res, status: 'ok' };
    refreshSide();
  }

  async function togglePublish() {
    const m = state.map;
    const goingLive = !m.is_published;
    if (goingLive && !confirm(`Publish “${m.name}”? It will appear in the app for everyone.`)) return;
    if (!goingLive && !confirm(`Hide “${m.name}” from players? People who bought it keep access.`)) return;
    if (state.dirty) { const ok = await save(); if (!ok) return; }
    const { error } = await sb.from('adventure_maps').update({ is_published: goingLive }).eq('id', m.id);
    if (error) return toast(`Couldn't ${goingLive ? 'publish' : 'unpublish'}: ${error.message}`, true);
    m.is_published = goingLive;
    toast(goingLive ? 'Published. It’s now in the app.' : 'Hidden from players.');
    renderEditor();
  }

  // ---------------------------------------------------------------------------
  // Preview: click through the map as a player would (preview.js)
  // ---------------------------------------------------------------------------
  function openPreview() {
    if (!window.AvenchaPreview) return toast('Preview couldn’t load. Refresh the page.', true);
    if (!state.steps.length) return toast('Add at least one stop to preview.', true);
    AvenchaPreview.open({
      map: clone(state.map),
      steps: state.steps.map((s) => ({ ...clone(s), puzzle: clone(puzzleData(s)) })),
      publicUrl,
    });
  }

  // ---------------------------------------------------------------------------
  // Save
  // ---------------------------------------------------------------------------
  let saving = false;
  async function save() {
    if (saving) return false;
    const m = state.map;
    if (!m.name.trim()) { toast('Give the map a name first.', true); return false; }
    if (m.is_published) {
      const blocking = mapIssues().filter((x) => !x.ok && x.level === 'bad' && !x.text.startsWith('Stripe') && !x.text.startsWith('Checking'));
      if (blocking.length && !confirm(`This map is live and has ${blocking.length} problem(s), e.g. “${blocking[0].text}”. Players will see these changes as soon as you save. Save anyway?`)) return false;
    }
    saving = true;
    const btn = $('#saveBtn'); if (btn) { btn.disabled = true; btn.textContent = 'Saving…'; }
    try {
      if (!m.product_id.trim()) m.product_id = `map_${slugify(m.name)}`;
      const row = {
        name: m.name.trim(), cost: Number(m.cost) || 0, description: m.description.trim(), location: m.location.trim(),
        duration_hours: m.duration_hours.trim(), completion_hours: m.completion_hours.trim(),
        number_of_attendees: m.number_of_attendees.trim() || null, image_url: m.image_url || null,
        product_id: m.product_id.trim(), start_map_words: m.start_map_words.trim() || null,
      };
      let mapId = m.id;
      if (mapId) {
        const { error } = await sb.from('adventure_maps').update(row).eq('id', mapId);
        if (error) throw error;
      } else {
        const { data, error } = await sb.from('adventure_maps').insert({ ...row, is_published: false }).select('id').single();
        if (error) throw error;
        mapId = data.id; m.id = mapId;
      }

      // tags / requirements / inclusions: replace
      for (const [table, col, values] of [['map_tags', 'tag', m.tags], ['map_requirements', 'requirement', m.requirements], ['map_inclusions', 'inclusion', m.inclusions]]) {
        const { error: delErr } = await sb.from(table).delete().eq('map_id', mapId);
        if (delErr) throw delErr;
        if (values.length) {
          const { error: insErr } = await sb.from(table).insert(values.map((v) => ({ map_id: mapId, [col]: v })));
          if (insErr) throw insErr;
        }
      }

      // stops
      if (state.removedStepIds.length) {
        const { error } = await sb.from('map_steps').delete().in('id', state.removedStepIds);
        if (error) throw error;
        state.removedStepIds = [];
      }
      for (let i = 0; i < state.steps.length; i++) {
        const s = state.steps[i];
        const row = stepToRow(s, i, mapId);
        if (s.id) {
          const { id, ...rest } = row;
          const { error } = await sb.from('map_steps').update(rest).eq('id', id);
          if (error) throw error;
        } else {
          const { data, error } = await sb.from('map_steps').insert(row).select('id').single();
          if (error) throw error;
          s.id = data.id;
        }
      }

      state.dirty = false;
      if (currentHash !== `#/map/${mapId}`) { currentHash = `#/map/${mapId}`; history.replaceState(null, '', currentHash); }
      const s = $('#saveState'); if (s) { s.textContent = 'All changes saved'; s.classList.remove('dirty'); }
      toast('Saved');
      state.stripe = null;
      checkStripe();
      return true;
    } catch (e) {
      toast(`Save failed: ${e.message}`, true);
      return false;
    } finally {
      saving = false;
      if (btn) { btn.disabled = false; btn.textContent = 'Save'; }
      refreshSide();
    }
  }

  // Ctrl/Cmd+S saves
  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's' && state.map && $('#saveBtn')) { e.preventDefault(); save(); }
  });

  // ---------------------------------------------------------------------------
  (async function init() {
    if (!(await requireAdmin())) return;
    route();
  })();
})();
