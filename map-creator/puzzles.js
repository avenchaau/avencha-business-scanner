// Avencha puzzle generators.
// Produce the exact JSON each puzzle screen in the app expects.
// Works in the browser (window.AvenchaPuzzles) and in Node (module.exports) for tests.
(function (root) {
  const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
  const WORD_SEARCH_SIZE = 9; // fixed in the app (word_search_widget.dart)

  const randInt = (n) => Math.floor(Math.random() * n);
  const randLetter = () => LETTERS[randInt(26)];
  const lettersOnly = (s) => (s || '').toUpperCase().replace(/[^A-Z]/g, '');

  function shuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = randInt(i + 1);
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  // Shuffle so that no letter (if avoidable) stays in place, except `keep` indexes.
  function scrambleWord(word, keep = new Set()) {
    const chars = word.split('');
    const free = chars.map((_, i) => i).filter((i) => !keep.has(i));
    if (free.length < 2) return word;
    for (let attempt = 0; attempt < 40; attempt++) {
      const picked = shuffle(free.map((i) => chars[i]));
      const out = chars.slice();
      free.forEach((idx, k) => { out[idx] = picked[k]; });
      const fixedCount = free.filter((idx) => out[idx] === chars[idx]).length;
      if (out.join('') !== word && (fixedCount === 0 || attempt > 30)) return out.join('');
    }
    return word.split('').reverse().join('');
  }

  // ---------- Word scramble ----------
  // clue: every word fully scrambled. hint: scrambled again, but with `revealPerWord`
  // letters per word in their correct place (the app shows those in gold).
  function wordScramble(answer, revealPerWord = 2) {
    const clean = (answer || '').trim().replace(/\s+/g, ' ');
    const words = clean.split(' ');
    const clue = words.map((w) => scrambleWord(w)).join(' ');
    const hint = words.map((w) => {
      const n = Math.min(revealPerWord, Math.max(0, w.length - 2));
      const keep = new Set(shuffle(w.split('').map((_, i) => i)).slice(0, n));
      return scrambleWord(w, keep);
    }).join(' ');
    return { answer: clean, clue, hint };
  }

  // ---------- Cipher ----------
  // One column per answer letter. Each column holds the right letter plus decoys.
  // hint: a shorter column (3 letters) per answer letter that still contains the right one.
  function cipher(answer, columnSize = 5, hintSize = 3) {
    const letters = lettersOnly(answer).split('');
    const column = (correct, size) => {
      const pool = shuffle(LETTERS.replace(correct, '').split('')).slice(0, size - 1);
      pool.splice(randInt(size), 0, correct);
      return pool.join('');
    };
    return {
      answer: lettersOnly(answer),
      textList: letters.map((l) => column(l, columnSize)),
      hint: letters.map((l) => column(l, hintSize)),
    };
  }

  // ---------- Word search ----------
  // 9x9 grid, words placed in any of 8 directions, the rest filled with random letters.
  const DIRS = [[0, 1], [1, 0], [1, 1], [-1, 1], [0, -1], [-1, 0], [-1, -1], [1, -1]];

  function wordSearch(answer, opts = {}) {
    const size = WORD_SEARCH_SIZE;
    const words = (answer || '').trim().split(/\s+/).map(lettersOnly).filter(Boolean);
    const problems = [];
    words.forEach((w) => { if (w.length > size) problems.push(`"${w}" is longer than ${size} letters`); });
    if (problems.length) return { error: problems.join('; ') };
    const dirs = opts.easy ? DIRS.slice(0, 4) : DIRS;

    for (let attempt = 0; attempt < 400; attempt++) {
      const grid = Array.from({ length: size }, () => Array(size).fill(null));
      let ok = true;
      // longest first places more reliably
      for (const word of words.slice().sort((a, b) => b.length - a.length)) {
        let placed = false;
        for (let t = 0; t < 200 && !placed; t++) {
          const [dr, dc] = dirs[randInt(dirs.length)];
          const r0 = randInt(size), c0 = randInt(size);
          const rEnd = r0 + dr * (word.length - 1), cEnd = c0 + dc * (word.length - 1);
          if (rEnd < 0 || rEnd >= size || cEnd < 0 || cEnd >= size) continue;
          let fits = true;
          for (let i = 0; i < word.length; i++) {
            const cell = grid[r0 + dr * i][c0 + dc * i];
            if (cell !== null && cell !== word[i]) { fits = false; break; }
          }
          if (!fits) continue;
          for (let i = 0; i < word.length; i++) grid[r0 + dr * i][c0 + dc * i] = word[i];
          placed = true;
        }
        if (!placed) { ok = false; break; }
      }
      if (!ok) continue;
      const filled = grid.map((row) => row.map((c) => c || randLetter()));
      const flat = filled.map((r) => r.join('')).join('');
      // make sure each word appears exactly once (no accidental duplicates)
      if (words.every((w) => countOccurrences(flat, w, size) === 1)) {
        return {
          answer: words.map(titleCase).join(' '),
          wordsearch: flat,
          hint: '',
          numberOfWords: NUMBER_WORDS[words.length] || String(words.length),
        };
      }
    }
    return { error: 'Could not fit those words in a 9x9 grid. Try fewer or shorter words.' };
  }

  function countOccurrences(flat, word, size) {
    let count = 0;
    const at = (r, c) => flat[r * size + c];
    for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) {
      for (const [dr, dc] of DIRS) {
        let ok = true;
        for (let i = 0; i < word.length; i++) {
          const rr = r + dr * i, cc = c + dc * i;
          if (rr < 0 || rr >= size || cc < 0 || cc >= size || at(rr, cc) !== word[i]) { ok = false; break; }
        }
        if (ok) count++;
      }
    }
    // palindromes are found forwards and backwards from opposite ends
    const isPal = word === word.split('').reverse().join('');
    return isPal && word.length > 1 ? count / 2 : count;
  }

  function titleCase(w) { return w.charAt(0) + w.slice(1).toLowerCase(); }

  // ---------- Crossword ----------
  // Auto-layout: place the first answer across, then attach each next answer by
  // crossing a shared letter. Returns { clues, gridSize } or { error }.
  function crossword(entries) {
    const list = (entries || [])
      .map((e) => ({ clue: (e.clue || '').trim(), answer: lettersOnly(e.answer) }))
      .filter((e) => e.answer);
    if (!list.length) return { error: 'Add at least one answer.' };

    const cells = new Map(); // "r,c" -> letter
    const placed = [];
    const key = (r, c) => `${r},${c}`;
    const canPlace = (word, r, c, dir) => {
      const [dr, dc] = dir === 'across' ? [0, 1] : [1, 0];
      // cell before and after must be empty
      if (cells.has(key(r - dr, c - dc)) || cells.has(key(r + dr * word.length, c + dc * word.length))) return false;
      let crossings = 0;
      for (let i = 0; i < word.length; i++) {
        const rr = r + dr * i, cc = c + dc * i;
        const existing = cells.get(key(rr, cc));
        if (existing) {
          if (existing !== word[i]) return false;
          crossings++;
        } else {
          // no side-by-side neighbours (keeps it a proper crossword)
          const [sr, sc] = dir === 'across' ? [1, 0] : [0, 1];
          if (cells.has(key(rr + sr, cc + sc)) || cells.has(key(rr - sr, cc - sc))) return false;
        }
      }
      return placed.length === 0 || crossings > 0;
    };
    const put = (entry, r, c, dir) => {
      const [dr, dc] = dir === 'across' ? [0, 1] : [1, 0];
      for (let i = 0; i < entry.answer.length; i++) cells.set(key(r + dr * i, c + dc * i), entry.answer[i]);
      placed.push({ ...entry, startRow: r, startCol: c, direction: dir });
    };

    put(list[0], 0, 0, 'across');
    const unplaced = [];
    for (const entry of list.slice(1)) {
      let done = false;
      for (const p of placed) {
        if (done) break;
        const dir = p.direction === 'across' ? 'down' : 'across';
        for (let i = 0; i < p.answer.length && !done; i++) {
          for (let j = 0; j < entry.answer.length && !done; j++) {
            if (p.answer[i] !== entry.answer[j]) continue;
            const r = p.direction === 'across' ? p.startRow - j : p.startRow + i;
            const c = p.direction === 'across' ? p.startCol + i : p.startCol - j;
            if (canPlace(entry.answer, r, c, dir)) { put(entry, r, c, dir); done = true; }
          }
        }
      }
      if (!done) unplaced.push(entry.answer);
    }
    if (unplaced.length) return { error: `Couldn't link ${unplaced.join(', ')} to the other answers. Each answer needs a letter in common with another.` };

    // shift to start at 0,0 and number like a real crossword
    const minR = Math.min(...placed.map((p) => p.startRow));
    const minC = Math.min(...placed.map((p) => p.startCol));
    placed.forEach((p) => { p.startRow -= minR; p.startCol -= minC; });
    const maxR = Math.max(...placed.map((p) => p.startRow + (p.direction === 'down' ? p.answer.length : 1)));
    const maxC = Math.max(...placed.map((p) => p.startCol + (p.direction === 'across' ? p.answer.length : 1)));
    const starts = [...new Set(placed.map((p) => p.startRow * 100 + p.startCol))].sort((a, b) => a - b);
    const clues = placed.map((p) => ({
      clue: p.clue,
      answer: p.answer,
      number: starts.indexOf(p.startRow * 100 + p.startCol) + 1,
      startRow: p.startRow,
      startCol: p.startCol,
      direction: p.direction,
    })).sort((a, b) => a.number - b.number);
    return { clues, gridSize: Math.max(maxR, maxC) };
  }

  // ---------- Validation used by the editor's publish check ----------
  function validate(stepType, data) {
    const d = data || {};
    switch (stepType) {
      case 'clue':
        if (!d.answer) return 'Add the answer.';
        if (!(d.textList || []).filter(Boolean).length) return 'Add at least one clue line.';
        return null;
      case 'wordscramble':
        return d.answer && d.clue && d.hint ? null : 'Generate the scramble.';
      case 'cipher':
        if (!d.answer || !(d.textList || []).length) return 'Generate the cipher.';
        if (d.textList.length !== lettersOnly(d.answer).length) return 'Regenerate the cipher: the answer changed.';
        return null;
      case 'wordsearch':
        return d.wordsearch && d.wordsearch.length === WORD_SEARCH_SIZE * WORD_SEARCH_SIZE ? null : 'Generate the word search.';
      case 'multipleChoice':
        if (!Array.isArray(d) || d.length < 2) return 'Add at least two options.';
        return d.some((o) => o.isCorrect) ? null : 'Mark the correct option.';
      case 'crossword':
        return d.clues && d.clues.length ? null : 'Generate the crossword.';
      case 'jumpgame':
        return null;
      default:
        return 'Choose a puzzle type.';
    }
  }

  const api = { wordScramble, cipher, wordSearch, crossword, validate, lettersOnly, WORD_SEARCH_SIZE };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.AvenchaPuzzles = api;
})(typeof window !== 'undefined' ? window : globalThis);
