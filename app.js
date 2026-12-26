// ============================================================
// LEXICON LAB — app logic
// No backend required: speech synthesis/recognition run in the
// browser, progress & bookmarks persist in localStorage, books in IndexedDB.
// ============================================================

(function () {
  'use strict';

  const STORAGE_KEY = 'lexiconlab_progress_v1';
  const GRAMMAR_KEY = 'lexiconlab_grammar_progress_v1';
  const REVIEW_KEY = 'lexiconlab_review_v1';
  const STREAK_KEY = 'lexiconlab_streak_v1';
  const VOICE_KEY = 'lexiconlab_voice_v1';
  const THEME_KEY = 'lexiconlab_theme_v1';
  const BOOKS_KEY = 'lexiconlab_books_v1';
  const READER_KEY = 'lexiconlab_reader_v1';
  const BOOKMARKS_KEY = 'lexiconlab_bookmarks_v1';
  const BOOKS_DB_NAME = 'lexiconlab_books_db';
  const BOOKS_STORE = 'books';
  const REVIEW_INTERVALS_DAYS = [1, 2, 4, 7, 14]; // Leitner box 1..5
  const IMG_TOKEN_RE = /^\[\[IMG:([^\]]+)\]\]$/;

  const FEMALE_NAME_RE = /\b(female|aria|jenny|emma|ava|michelle|ana|zira|hazel|susan|libby|sonia|maisie|clara|molly|natasha|samantha|victoria|karen|serena|kate|moira|tessa|fiona|veena|allison|nicky|sara|elena|catherine|martha|kathy|zoe)\b|google us english/i;
  const MALE_NAME_RE = /\b(male|david|mark|guy|christopher|eric|roger|steffan|andrew|brian|ryan|george|daniel|alex|fred|oliver|arthur|liam|james|thomas|richard|paul|aaron|gordon)\b/i;
  const NATURAL_NAME_RE = /\b(natural|neural|online|premium|enhanced|wavenet|studio|siri)\b/i;
  const NOVELTY_NAME_RE = /\b(espeak|albert|bad news|bahh|bells|boing|bubbles|cellos|deranged|good news|hysterical|jester|junior|organ|superstar|trinoids|whisper|wobble|zarvox|ralph|eddy|flo|grandma|grandpa|reed|rocko|sandy|shelley)\b/i;

  let activeUtterance = null; // prevents Chromium GC from killing long speech

  const state = {
    view: 'dashboard',
    lessonIdx: 0,
    phraseIdx: 0,
    scores: [],       // scores collected during the current lesson run
    lastHeard: '',
    speaking: false,
    // grammar
    gLessonIdx: 0,
    gExerciseIdx: 0,
    gScores: [],
    gAnswered: false,
    // review
    reviewQueue: [],
    reviewIdx: 0,
    reviewRevealed: false,
    // module intro / gating
    pendingModule: null, // { type: 'speaking'|'grammar', index: number }
    // theme, voice, dictionary & reader
    appTheme: loadAppTheme(),
    voicePref: loadVoicePref(),
    dictLookupSeq: 0,
    readerLookupSeq: 0,
    customBooks: [],
    bookId: null,
    bookImages: {},
    bookCoverSrc: '',
    readerPages: [],
    readerPageIdx: 0,
    readerScrollRatio: 0,
    readerFontSize: 18,
    readerFontFamily: 'serif', // 'serif' | 'sans'
    readerTheme: 'slate',      // 'slate' | 'sepia'
    readerSpeed: 1,
    readerSpeakingRunId: 0,
    readerIsSpeaking: false,
    editingBookmarkId: null,
  };

  // ---------- app theme (light / dark) ----------
  function loadAppTheme() {
    try { return localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark'; }
    catch { return 'dark'; }
  }
  function applyAppTheme(theme) {
    state.appTheme = theme === 'light' ? 'light' : 'dark';
    if (state.appTheme === 'light') {
      document.documentElement.dataset.theme = 'light';
    } else {
      delete document.documentElement.dataset.theme;
    }
    try { localStorage.setItem(THEME_KEY, state.appTheme); } catch { /* ignore */ }
  }

  // ---------- persistence ----------
  function loadProgress() {
    try { return JSON.parse(localStorage.getItem(STORAGE_KEY)) || {}; }
    catch { return {}; }
  }
  function saveProgress(p) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(p));
  }
  function recordPhraseScore(lessonId, phraseIdx, score) {
    const p = loadProgress();
    p[lessonId] = p[lessonId] || {};
    const prevBest = p[lessonId][phraseIdx] || 0;
    p[lessonId][phraseIdx] = Math.max(prevBest, score);
    saveProgress(p);
    bumpStreak();
  }
  const MASTERY_THRESHOLD = 80;

  function isSpeakingLessonComplete(lesson) {
    const p = loadProgress();
    const entry = p[lesson.id];
    if (!entry) return false;
    for (let i = 0; i < lesson.phrases.length; i++) {
      if (!(entry[i] >= MASTERY_THRESHOLD)) return false;
    }
    return true;
  }
  function isGrammarLessonComplete(lesson) {
    const p = loadGrammarProgress();
    const entry = p[lesson.id];
    if (!entry) return false;
    for (let i = 0; i < lesson.exercises.length; i++) {
      if (entry[i] !== 1) return false;
    }
    return true;
  }
  // Module N is unlocked once module N-1 (of the same type) is 100% complete.
  function isSpeakingUnlocked(index) {
    return index === 0 || isSpeakingLessonComplete(LESSONS[index - 1]);
  }
  function isGrammarUnlocked(index) {
    return index === 0 || isGrammarLessonComplete(GRAMMAR_LESSONS[index - 1]);
  }

  function lessonAverage(lessonId, phraseCount) {
    const p = loadProgress();
    const entry = p[lessonId];
    if (!entry) return 0;
    const vals = Object.values(entry);
    if (!vals.length) return 0;
    const sum = vals.reduce((a, b) => a + b, 0);
    return Math.round(sum / phraseCount);
  }
  function totalMastered() {
    const p = loadProgress();
    let count = 0;
    Object.values(p).forEach(lesson => {
      Object.values(lesson).forEach(score => { if (score >= 80) count++; });
    });
    return count + totalGrammarCorrect();
  }

  function loadGrammarProgress() {
    try { return JSON.parse(localStorage.getItem(GRAMMAR_KEY)) || {}; }
    catch { return {}; }
  }
  function saveGrammarProgress(p) {
    localStorage.setItem(GRAMMAR_KEY, JSON.stringify(p));
  }
  function recordGrammarResult(lessonId, exerciseIdx, correct) {
    const p = loadGrammarProgress();
    p[lessonId] = p[lessonId] || {};
    const prevBest = p[lessonId][exerciseIdx] || 0;
    p[lessonId][exerciseIdx] = Math.max(prevBest, correct ? 1 : 0);
    saveGrammarProgress(p);
    bumpStreak();
  }
  function grammarLessonAverage(lessonId, exerciseCount) {
    const p = loadGrammarProgress();
    const entry = p[lessonId];
    if (!entry) return 0;
    const vals = Object.values(entry);
    if (!vals.length) return 0;
    const sum = vals.reduce((a, b) => a + b, 0);
    return Math.round((sum / exerciseCount) * 100);
  }
  function totalGrammarCorrect() {
    const p = loadGrammarProgress();
    let count = 0;
    Object.values(p).forEach(lesson => {
      Object.values(lesson).forEach(v => { if (v === 1) count++; });
    });
    return count;
  }

  // ---------- spaced repetition deck (Leitner system) ----------
  function loadReviewDeck() {
    try { return JSON.parse(localStorage.getItem(REVIEW_KEY)) || {}; }
    catch { return {}; }
  }
  function saveReviewDeck(d) {
    localStorage.setItem(REVIEW_KEY, JSON.stringify(d));
  }
  // Called automatically whenever a speaking phrase is scored.
  function addOrUpdateReviewItem(id, data, wasGood) {
    const deck = loadReviewDeck();
    const existing = deck[id];
    let box = existing ? existing.box : 0;
    box = wasGood ? Math.min(box + 1, 5) : 1;
    if (!existing && !wasGood) box = 1;
    const nextReview = Date.now() + REVIEW_INTERVALS_DAYS[box - 1] * 86400000;
    deck[id] = { text: data.text, ipa: data.ipa, ru: data.ru, box, nextReview };
    saveReviewDeck(deck);
  }
  // Called from a dedicated review session after the user self-rates recall.
  function rateReviewItem(id, rating) {
    const deck = loadReviewDeck();
    const item = deck[id];
    if (!item) return;
    if (rating === 'forgot') item.box = 1;
    else if (rating === 'good') item.box = Math.min(item.box + 1, 5);
    else if (rating === 'easy') item.box = Math.min(item.box + 2, 5);
    item.nextReview = Date.now() + REVIEW_INTERVALS_DAYS[item.box - 1] * 86400000;
    saveReviewDeck(deck);
    bumpStreak();
  }
  function getDueReviewItems() {
    const deck = loadReviewDeck();
    const now = Date.now();
    return Object.entries(deck)
      .filter(([, v]) => v.nextReview <= now)
      .sort((a, b) => a[1].nextReview - b[1].nextReview)
      .map(([id, v]) => ({ id, ...v }));
  }
  function getDeckSize() { return Object.keys(loadReviewDeck()).length; }
  function bumpStreak() {
    const today = new Date().toDateString();
    let s;
    try { s = JSON.parse(localStorage.getItem(STREAK_KEY)) || { last: null, count: 0 }; }
    catch { s = { last: null, count: 0 }; }
    if (s.last === today) return; // already counted today
    const yesterday = new Date(Date.now() - 86400000).toDateString();
    s.count = (s.last === yesterday) ? s.count + 1 : 1;
    s.last = today;
    localStorage.setItem(STREAK_KEY, JSON.stringify(s));
  }
  function getStreak() {
    try {
      const s = JSON.parse(localStorage.getItem(STREAK_KEY));
      return s ? s.count : 0;
    } catch { return 0; }
  }

  // ---------- speech synthesis & natural voice selection ----------
  function loadVoicePref() {
    try { return localStorage.getItem(VOICE_KEY) || 'female-natural'; }
    catch { return 'female-natural'; }
  }
  function saveVoicePref(pref) {
    try { localStorage.setItem(VOICE_KEY, pref); } catch { /* ignore */ }
  }

  function isFemaleVoice(v) {
    const n = v.name || '';
    if (/\bgoogle uk english male\b/i.test(n)) return false;
    return FEMALE_NAME_RE.test(n);
  }
  function isMaleVoice(v) {
    const n = v.name || '';
    if (isFemaleVoice(v)) return false;
    return MALE_NAME_RE.test(n);
  }

  function scoreVoice(v, pref) {
    const name = v.name || '';
    const lang = (v.lang || '').toLowerCase();
    let score = 0;

    if (NATURAL_NAME_RE.test(name)) score += 120;
    if (/google/i.test(name)) score += 90;
    if (!v.localService) score += 25;
    if (NOVELTY_NAME_RE.test(name)) score -= 250;

    if (pref === 'female-uk') {
      if (lang.startsWith('en-gb')) score += 60;
      else if (lang.startsWith('en-au') || lang.startsWith('en-ie')) score += 20;
      if (isFemaleVoice(v)) score += 100;
      if (isMaleVoice(v)) score -= 120;
    } else if (pref === 'male-natural') {
      if (lang.startsWith('en-us') || lang.startsWith('en-gb')) score += 35;
      if (isMaleVoice(v)) score += 100;
      if (isFemaleVoice(v)) score -= 120;
    } else {
      if (lang.startsWith('en-us')) score += 45;
      else if (lang.startsWith('en-gb')) score += 25;
      if (isFemaleVoice(v)) score += 100;
      if (isMaleVoice(v)) score -= 120;
    }

    return score;
  }

  function getEnglishVoices() {
    if (!('speechSynthesis' in window)) return [];
    return window.speechSynthesis.getVoices().filter(v => v.lang && v.lang.toLowerCase().startsWith('en'));
  }

  function resolveVoice() {
    const voices = getEnglishVoices();
    if (!voices.length) return { voice: null, pitch: 1 };

    const pref = state.voicePref || 'female-natural';
    if (pref.startsWith('uri:')) {
      const targetUri = pref.slice(4);
      const exact = voices.find(v => v.voiceURI === targetUri);
      if (exact) return { voice: exact, pitch: 1 };
    }

    const sorted = [...voices].sort((a, b) => scoreVoice(b, pref) - scoreVoice(a, pref));
    const best = sorted[0];

    const wantsFemale = pref === 'female-natural' || pref === 'female-uk';
    const pitch = (wantsFemale && best && !isFemaleVoice(best)) ? 1.12 : 1;
    return { voice: best, pitch };
  }

  function populateVoiceSelect() {
    const select = $('voiceSelect');
    if (!select) return;

    const voices = getEnglishVoices();
    const sorted = [...voices].sort((a, b) => scoreVoice(b, 'female-natural') - scoreVoice(a, 'female-natural'));

    select.innerHTML = `
      <option value="female-natural">Женский · Natural (US)</option>
      <option value="female-uk">Женский · British</option>
      <option value="male-natural">Мужской · Natural</option>
    `;

    const nonNovelty = sorted.filter(v => !NOVELTY_NAME_RE.test(v.name || ''));
    if (nonNovelty.length) {
      const group = document.createElement('optgroup');
      group.label = 'Голоса браузера';
      nonNovelty.slice(0, 14).forEach(v => {
        const opt = document.createElement('option');
        opt.value = 'uri:' + v.voiceURI;
        const cleanName = v.name
          .replace(/^Microsoft\s+/i, '')
          .replace(/\s+Online\s+\(Natural\)/i, ' ★')
          .replace(/\s+-\s+English.*$/i, '');
        opt.textContent = `${cleanName} (${v.lang})`;
        group.appendChild(opt);
      });
      select.appendChild(group);
    }

    const pref = state.voicePref || 'female-natural';
    const hasOption = [...select.options].some(o => o.value === pref);
    select.value = hasOption ? pref : 'female-natural';
  }

  function speak(text, rate, opts) {
    if (!('speechSynthesis' in window)) {
      toast('Синтез речи не поддерживается в этом браузере');
      return null;
    }
    if (!opts || !opts.skipCancel) {
      window.speechSynthesis.cancel();
    }
    const utter = new SpeechSynthesisUtterance(text);
    const { voice, pitch } = resolveVoice();
    utter.lang = voice?.lang || 'en-US';
    utter.rate = rate || 1;
    utter.pitch = pitch;
    if (voice) utter.voice = voice;
    activeUtterance = utter;
    return utter;
  }

  function playWithWave(text, rate, waveEl, btnEl) {
    const utter = speak(text, rate);
    if (!utter) return;
    waveEl && waveEl.classList.add('is-active');
    btnEl && btnEl.setAttribute('disabled', 'true');
    utter.onend = utter.onerror = () => {
      if (activeUtterance === utter) activeUtterance = null;
      waveEl && waveEl.classList.remove('is-active');
      btnEl && btnEl.removeAttribute('disabled');
    };
    window.speechSynthesis.speak(utter);
  }

  // ---------- speech recognition (speaking) ----------
  const SpeechRecognitionImpl = window.SpeechRecognition || window.webkitSpeechRecognition;
  const recognitionSupported = !!SpeechRecognitionImpl;
  let recognizer = null;
  if (recognitionSupported) {
    recognizer = new SpeechRecognitionImpl();
    recognizer.lang = 'en-US';
    recognizer.interimResults = false;
    recognizer.maxAlternatives = 1;
  }

  // ---------- scoring: normalized similarity 0-100 ----------
  function normalize(str) {
    return str.toLowerCase().replace(/[^a-z0-9' ]/g, '').replace(/\s+/g, ' ').trim();
  }
  function levenshtein(a, b) {
    const m = a.length, n = b.length;
    const dp = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
    for (let j = 0; j <= n; j++) dp[0][j] = j;
    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= n; j++) {
        dp[i][j] = a[i - 1] === b[j - 1]
          ? dp[i - 1][j - 1]
          : 1 + Math.min(dp[i - 1][j - 1], dp[i - 1][j], dp[i][j - 1]);
      }
    }
    return dp[m][n];
  }
  function similarityScore(target, heard) {
    const a = normalize(target), b = normalize(heard);
    if (!b) return 0;
    const dist = levenshtein(a, b);
    const maxLen = Math.max(a.length, b.length) || 1;
    return Math.max(0, Math.round((1 - dist / maxLen) * 100));
  }

  // ---------- DOM refs ----------
  const $ = (id) => document.getElementById(id);
  const viewDash = $('view-dashboard');
  const viewIntro = $('view-intro');
  const viewLesson = $('view-lesson');
  const viewGrammar = $('view-grammar');
  const viewReview = $('view-review');
  const viewReader = $('view-reader');
  const viewComplete = $('view-complete');
  const toastEl = $('toast');

  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('is-visible');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => toastEl.classList.remove('is-visible'), 2600);
  }

  // ---------- render: header stats ----------
  function renderStats() {
    $('streakValue').textContent = getStreak();
    $('masteredValue').textContent = totalMastered();
  }

  // ---------- render: dashboard ----------
  function renderDashboard() {
    const dayIdx = Math.floor(Date.now() / 86400000) % ENTRY_OF_DAY.length;
    const entry = ENTRY_OF_DAY[dayIdx];
    $('entryHeadword').textContent = entry.text;
    $('entryIpa').textContent = entry.ipa;
    $('entryTranslation').textContent = entry.ru;

    const grid = $('lessonGrid');
    grid.innerHTML = '';
    LESSONS.forEach((lesson, idx) => {
      const avg = lessonAverage(lesson.id, lesson.phrases.length);
      const unlocked = isSpeakingUnlocked(idx);
      const complete = unlocked && isSpeakingLessonComplete(lesson);
      const tile = document.createElement('button');
      tile.className = 'lesson-tile' + (unlocked ? '' : ' is-locked');
      tile.innerHTML = `
        <p class="lesson-tile__num">Модуль ${String(idx + 1).padStart(2, '0')}</p>
        <h3 class="lesson-tile__title">${lesson.title}</h3>
        <div class="lesson-tile__meta">
          <span class="${complete ? 'lesson-tile__done' : unlocked ? 'lesson-tile__count' : 'lesson-tile__lock'}">
            ${complete ? '✓ пройден' : unlocked ? lesson.phrases.length + ' фраз' : '🔒 заблокирован'}
          </span>
          <div class="lesson-tile__bar"><div class="lesson-tile__bar-fill" style="width:${avg}%"></div></div>
        </div>`;
      tile.addEventListener('click', () => {
        if (!unlocked) { toast('Сначала завершите предыдущий модуль на 100%'); return; }
        openModuleIntro('speaking', idx);
      });
      grid.appendChild(tile);
    });

    const gGrid = $('grammarGrid');
    gGrid.innerHTML = '';
    GRAMMAR_LESSONS.forEach((lesson, idx) => {
      const avg = grammarLessonAverage(lesson.id, lesson.exercises.length);
      const unlocked = isGrammarUnlocked(idx);
      const complete = unlocked && isGrammarLessonComplete(lesson);
      const tile = document.createElement('button');
      tile.className = 'lesson-tile' + (unlocked ? '' : ' is-locked');
      tile.innerHTML = `
        <p class="lesson-tile__num">Грамматика ${String(idx + 1).padStart(2, '0')}</p>
        <h3 class="lesson-tile__title">${lesson.title}</h3>
        <p class="lesson-tile__count" style="display:block;margin:0 0 10px;">${lesson.description}</p>
        <div class="lesson-tile__meta">
          <span class="${complete ? 'lesson-tile__done' : unlocked ? 'lesson-tile__count' : 'lesson-tile__lock'}">
            ${complete ? '✓ пройден' : unlocked ? lesson.exercises.length + ' упражнений' : '🔒 заблокирован'}
          </span>
          <div class="lesson-tile__bar"><div class="lesson-tile__bar-fill" style="width:${avg}%"></div></div>
        </div>`;
      tile.addEventListener('click', () => {
        if (!unlocked) { toast('Сначала завершите предыдущий модуль на 100%'); return; }
        openModuleIntro('grammar', idx);
      });
      gGrid.appendChild(tile);
    });

    renderReviewDashboard();
  }

  // ---------- module intro screen ----------
  function openModuleIntro(type, index) {
    state.pendingModule = { type, index };
    let title, eyebrow, points, examples;
    if (type === 'speaking') {
      const lesson = LESSONS[index];
      title = lesson.title;
      eyebrow = `Модуль ${String(index + 1).padStart(2, '0')} · Разговорная практика`;
      points = lesson.intro.points;
      examples = lesson.phrases.slice(0, 2).map(p => ({ en: p.text, ru: p.ru }));
    } else {
      const lesson = GRAMMAR_LESSONS[index];
      const rule = RULES.find(r => r.grammarId === lesson.id);
      title = lesson.title;
      eyebrow = `Грамматика ${String(index + 1).padStart(2, '0')}`;
      points = rule ? rule.points : [lesson.description];
      examples = rule ? rule.examples : [];
    }
    $('introEyebrow').textContent = eyebrow;
    $('introTitle').textContent = title;
    $('introPoints').innerHTML = points.map(p => `<li>${p}</li>`).join('');
    $('introExamples').innerHTML = examples.map(ex => `
      <div class="rule-card__example">
        <p class="rule-card__example-en">${ex.en}</p>
        <p class="rule-card__example-ru">${ex.ru}</p>
      </div>`).join('');
    switchView('intro');
  }

  // ---------- lesson flow ----------
  function startLesson(idx) {
    state.lessonIdx = idx;
    state.phraseIdx = 0;
    state.scores = [];
    switchView('lesson');
    renderPhrase();
  }

  function currentLesson() { return LESSONS[state.lessonIdx]; }
  function currentPhrase() { return currentLesson().phrases[state.phraseIdx]; }

  function renderPhrase() {
    const lesson = currentLesson();
    const phrase = currentPhrase();
    $('phraseTag').textContent = lesson.title;
    $('phraseText').textContent = phrase.text;
    $('phraseIpa').textContent = phrase.ipa;
    $('phraseTranslation').textContent = phrase.ru;
    $('micHint').textContent = recognitionSupported ? '' : 'Распознавание речи не поддерживается — можно ввести фразу вручную.';
    $('lessonCount').textContent = `${state.phraseIdx + 1} / ${lesson.phrases.length}`;
    $('lessonProgressFill').style.width = `${(state.phraseIdx / lesson.phrases.length) * 100}%`;
    $('feedback').classList.remove('is-visible');
    $('phraseWave').classList.remove('is-active');
    resetSpeakButton();
  }

  function resetSpeakButton() {
    state.speaking = false;
    const btn = $('btnSpeak');
    btn.classList.remove('is-recording');
    btn.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18"><path d="M12 15a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.93V21h2v-2.07A7 7 0 0 0 19 12z" fill="currentColor"/></svg> Повторить вслух`;
  }

  function showFeedback(heardText, score) {
    $('feedbackHeard').textContent = heardText || '—';
    $('feedbackScore').textContent = score + '%';
    const ring = $('feedbackRing');
    const circumference = 119;
    ring.style.strokeDashoffset = circumference - (circumference * score) / 100;
    ring.style.stroke = score >= 80 ? 'var(--sage)' : score >= 50 ? 'var(--amber)' : 'var(--coral)';
    const note = $('feedbackNote');
    if (score >= 80) note.textContent = 'Отлично! Произношение узнаваемо и чётко.';
    else if (score >= 50) note.textContent = 'Неплохо. Прослушайте ещё раз и попробуйте повторить точнее.';
    else note.textContent = 'Прослушайте фразу внимательно и попробуйте снова — по слогам, если нужно.';
    $('feedback').classList.add('is-visible');
  }

  function handleSpeechResult(transcript) {
    const score = similarityScore(currentPhrase().text, transcript);
    state.scores.push(score);
    recordPhraseScore(currentLesson().id, state.phraseIdx, score);
    addOrUpdateReviewItem(`${currentLesson().id}:${state.phraseIdx}`, currentPhrase(), score >= 70);
    showFeedback(transcript, score);
    renderStats();
  }

  function startRecording() {
    const btn = $('btnSpeak');
    if (!recognitionSupported) {
      const typed = window.prompt('Речевой ввод недоступен в этом браузере.\nВведите фразу так, как вы бы её произнесли:');
      if (typed !== null) handleSpeechResult(typed);
      return;
    }
    if (state.speaking) {
      try { recognizer.stop(); } catch { resetSpeakButton(); }
      return;
    }
    state.speaking = true;
    btn.classList.add('is-recording');
    btn.innerHTML = '<span>Слушаю…</span>';
    $('phraseWave').classList.add('is-active', 'is-listening');

    let finished = false;
    recognizer.onresult = (e) => {
      finished = true;
      const transcript = e.results[0][0].transcript;
      handleSpeechResult(transcript);
    };
    recognizer.onerror = () => {
      finished = true;
      toast('Не удалось распознать речь. Попробуйте ещё раз.');
    };
    recognizer.onend = () => {
      resetSpeakButton();
      $('phraseWave').classList.remove('is-active', 'is-listening');
      if (!finished) toast('Речь не обнаружена.');
    };
    try { recognizer.start(); }
    catch {
      toast('Микрофон уже используется.');
      resetSpeakButton();
      $('phraseWave').classList.remove('is-active', 'is-listening');
    }
  }

  function nextPhrase() {
    const lesson = currentLesson();
    if (state.phraseIdx < lesson.phrases.length - 1) {
      state.phraseIdx++;
      renderPhrase();
    } else {
      finishLesson();
    }
  }

  function finishLesson() {
    const lesson = currentLesson();
    const lessonIdx = state.lessonIdx;
    $('lessonProgressFill').style.width = '100%';
    const avg = state.scores.length
      ? Math.round(state.scores.reduce((a, b) => a + b, 0) / state.scores.length)
      : lessonAverage(lesson.id, lesson.phrases.length);
    const complete = isSpeakingLessonComplete(lesson);

    $('completeTitle').textContent = lesson.title;
    $('completeAvg').textContent = avg + '%';
    $('completeCount').textContent = lesson.phrases.length;

    const btn = $('btnBackToDash');
    if (complete) {
      $('completeEyebrow').textContent = 'Модуль пройден на 100%';
      $('completeNote').textContent = 'Следующий модуль открыт.';
      btn.textContent = 'К модулям';
      btn.onclick = () => { switchView('dashboard'); renderDashboard(); };
    } else {
      const mastered = Object.values(loadProgress()[lesson.id] || {}).filter(s => s >= MASTERY_THRESHOLD).length;
      $('completeEyebrow').textContent = 'Модуль пройден не полностью';
      $('completeNote').textContent = `Хорошо получилось ${mastered} из ${lesson.phrases.length} фраз. Чтобы открыть следующий модуль, пройдите этот ещё раз и доведите все фразы до нужного результата.`;
      btn.textContent = 'Попробовать снова';
      btn.onclick = () => startLesson(lessonIdx);
    }

    switchView('complete');
    renderDashboard();
    renderStats();
  }

  // ---------- grammar exercise engine ----------
  function startGrammarLesson(idx) {
    state.gLessonIdx = idx;
    state.gExerciseIdx = 0;
    state.gScores = [];
    switchView('grammar');
    renderGrammarExercise();
  }

  function currentGrammarLesson() { return GRAMMAR_LESSONS[state.gLessonIdx]; }
  function currentGrammarExercise() { return currentGrammarLesson().exercises[state.gExerciseIdx]; }

  function grammarNormalize(str) {
    return str.toLowerCase().replace(/[^a-z0-9' ]/g, '').replace(/\s+/g, ' ').trim();
  }

  function renderGrammarExercise() {
    const lesson = currentGrammarLesson();
    const ex = currentGrammarExercise();
    state.gAnswered = false;

    $('grammarTag').textContent = lesson.title;
    $('grammarPrompt').textContent = ex.prompt;
    $('grammarCount').textContent = `${state.gExerciseIdx + 1} / ${lesson.exercises.length}`;
    $('grammarProgressFill').style.width = `${(state.gExerciseIdx / lesson.exercises.length) * 100}%`;
    $('grammarFeedback').classList.remove('is-visible');

    const body = $('grammarBody');
    body.innerHTML = '';

    if (ex.type === 'multiple_choice') {
      const wrap = document.createElement('div');
      wrap.className = 'gr-options';
      ex.options.forEach(opt => {
        const btn = document.createElement('button');
        btn.className = 'gr-option';
        btn.textContent = opt;
        btn.addEventListener('click', () => handleMultipleChoice(opt, btn, wrap));
        wrap.appendChild(btn);
      });
      body.appendChild(wrap);
    }

    if (ex.type === 'fill_blank') {
      const wrap = document.createElement('div');
      wrap.className = 'gr-fill';
      wrap.innerHTML = `
        <input type="text" id="grammarInput" placeholder="введите ответ" autocomplete="off" spellcheck="false">
        <button class="ctrl-btn ctrl-btn--primary gr-check-btn" id="grammarFillCheck">Проверить</button>`;
      body.appendChild(wrap);
      const input = $('grammarInput');
      input.focus();
      const submit = () => handleFillBlank(input.value, input);
      $('grammarFillCheck').addEventListener('click', submit);
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
    }

    if (ex.type === 'reorder') {
      const wrap = document.createElement('div');
      const shuffled = [...ex.words].sort(() => Math.random() - 0.5);
      wrap.innerHTML = `
        <div class="gr-reorder-target" id="grReorderTarget"></div>
        <div class="gr-reorder-bank" id="grReorderBank"></div>
        <button class="ctrl-btn ctrl-btn--primary gr-check-btn" id="grReorderCheck">Проверить</button>`;
      body.appendChild(wrap);
      const target = $('grReorderTarget');
      const bank = $('grReorderBank');
      const placed = [];

      function renderBank() {
        bank.innerHTML = '';
        shuffled.forEach((word, i) => {
          const chip = document.createElement('button');
          chip.className = 'gr-chip' + (placed.includes(i) ? ' is-placed' : '');
          chip.textContent = word;
          chip.disabled = placed.includes(i);
          chip.addEventListener('click', () => {
            placed.push(i);
            renderTarget();
            renderBank();
          });
          bank.appendChild(chip);
        });
      }
      function renderTarget() {
        target.innerHTML = '';
        placed.forEach((i, pos) => {
          const chip = document.createElement('button');
          chip.className = 'gr-chip';
          chip.textContent = shuffled[i];
          chip.addEventListener('click', () => {
            placed.splice(pos, 1);
            renderTarget();
            renderBank();
          });
          target.appendChild(chip);
        });
      }
      renderBank();
      renderTarget();
      $('grReorderCheck').addEventListener('click', () => {
        const built = placed.map(i => shuffled[i]).join(' ');
        handleReorder(built, target);
      });
    }
  }

  function lockGrammarInputs() {
    document.querySelectorAll('.gr-option, .gr-check-btn, .gr-chip').forEach(el => el.disabled = true);
  }

  function showGrammarFeedback(correct, correctDisplay, explain) {
    $('grammarResultIcon').textContent = correct ? '✓' : '✕';
    const ring = $('grammarRing');
    const circumference = 119;
    ring.style.strokeDashoffset = correct ? 0 : circumference * 0.15;
    ring.style.stroke = correct ? 'var(--sage)' : 'var(--coral)';
    $('grammarResultLabel').textContent = correct ? 'Верно' : 'Правильный ответ:';
    $('grammarCorrectAnswer').textContent = correct ? '' : correctDisplay;
    $('grammarExplain').textContent = explain;
    $('grammarFeedback').classList.add('is-visible');
  }

  function finalizeGrammarAnswer(correct) {
    if (state.gAnswered) return;
    state.gAnswered = true;
    state.gScores.push(correct ? 100 : 0);
    recordGrammarResult(currentGrammarLesson().id, state.gExerciseIdx, correct);
    renderStats();
    lockGrammarInputs();
  }

  function handleMultipleChoice(selected, btn, wrap) {
    const ex = currentGrammarExercise();
    if (state.gAnswered) return;
    const correct = selected === ex.answer;
    finalizeGrammarAnswer(correct);
    [...wrap.children].forEach(b => {
      if (b.textContent === ex.answer) b.classList.add('is-correct');
      else if (b === btn) b.classList.add('is-wrong');
    });
    showGrammarFeedback(correct, ex.answer, ex.explain);
  }

  function handleFillBlank(value, input) {
    if (state.gAnswered) return;
    const ex = currentGrammarExercise();
    const correct = grammarNormalize(value) === grammarNormalize(ex.answer);
    finalizeGrammarAnswer(correct);
    input.classList.add(correct ? 'is-correct' : 'is-wrong');
    input.disabled = true;
    showGrammarFeedback(correct, ex.answer, ex.explain);
  }

  function handleReorder(built, target) {
    if (state.gAnswered) return;
    const ex = currentGrammarExercise();
    const correct = grammarNormalize(built) === grammarNormalize(ex.answer);
    finalizeGrammarAnswer(correct);
    target.classList.add(correct ? 'is-correct' : 'is-wrong');
    showGrammarFeedback(correct, ex.display, ex.explain);
  }

  function nextGrammarExercise() {
    const lesson = currentGrammarLesson();
    if (state.gExerciseIdx < lesson.exercises.length - 1) {
      state.gExerciseIdx++;
      renderGrammarExercise();
    } else {
      finishGrammarLesson();
    }
  }

  function finishGrammarLesson() {
    const lesson = currentGrammarLesson();
    const lessonIdx = state.gLessonIdx;
    $('grammarProgressFill').style.width = '100%';
    const avg = state.gScores.length
      ? Math.round(state.gScores.reduce((a, b) => a + b, 0) / state.gScores.length)
      : grammarLessonAverage(lesson.id, lesson.exercises.length);
    const complete = isGrammarLessonComplete(lesson);

    $('completeTitle').textContent = lesson.title;
    $('completeAvg').textContent = avg + '%';
    $('completeCount').textContent = lesson.exercises.length;

    const btn = $('btnBackToDash');
    if (complete) {
      $('completeEyebrow').textContent = 'Модуль пройден на 100%';
      $('completeNote').textContent = 'Следующий модуль открыт.';
      btn.textContent = 'К модулям';
      btn.onclick = () => { switchView('dashboard'); renderDashboard(); };
    } else {
      const solved = Object.values(loadGrammarProgress()[lesson.id] || {}).filter(v => v === 1).length;
      $('completeEyebrow').textContent = 'Модуль пройден не полностью';
      $('completeNote').textContent = `Правильно решено ${solved} из ${lesson.exercises.length}. Чтобы открыть следующий модуль, пройдите этот ещё раз и решите все упражнения верно.`;
      btn.textContent = 'Попробовать снова';
      btn.onclick = () => startGrammarLesson(lessonIdx);
    }

    switchView('complete');
    renderDashboard();
    renderStats();
  }

  // ---------- rules reference ----------
  function renderRules() {
    const list = $('rulesList');
    list.innerHTML = '';
    RULES.forEach(rule => {
      const card = document.createElement('div');
      card.className = 'rule-card';
      const grammarIdx = GRAMMAR_LESSONS.findIndex(l => l.id === rule.grammarId);
      card.innerHTML = `
        <button class="rule-card__head">
          <div>
            <h3 class="rule-card__title">${rule.title}</h3>
          </div>
          <svg class="rule-card__chevron" viewBox="0 0 24 24" width="18" height="18"><path d="M7 10l5 5 5-5" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </button>
        <div class="rule-card__body">
          <ul class="rule-card__points">${rule.points.map(p => `<li>${p}</li>`).join('')}</ul>
          <div class="rule-card__examples">
            ${rule.examples.map(ex => `
              <div class="rule-card__example">
                <p class="rule-card__example-en">${ex.en}</p>
                <p class="rule-card__example-ru">${ex.ru}</p>
              </div>`).join('')}
          </div>
          ${grammarIdx >= 0 ? `<button class="ctrl-btn ctrl-btn--primary rule-card__practice">Потренироваться</button>` : ''}
        </div>`;
      card.querySelector('.rule-card__head').addEventListener('click', () => {
        card.classList.toggle('is-open');
      });
      if (grammarIdx >= 0) {
        card.querySelector('.rule-card__practice').addEventListener('click', () => startGrammarLesson(grammarIdx));
      }
      list.appendChild(card);
    });
  }

  // ---------- review session ----------
  function renderReviewDashboard() {
    const due = getDueReviewItems().length;
    const size = getDeckSize();
    $('reviewDueCount').textContent = due;
    $('reviewDeckSize').textContent = size;
    const card = $('reviewSummaryCard');
    const emptyHint = $('reviewEmptyHint');
    const btn = $('btnStartReview');
    if (size === 0) {
      card.style.display = 'none';
      emptyHint.style.display = 'block';
    } else {
      card.style.display = 'flex';
      emptyHint.style.display = 'none';
      btn.disabled = due === 0;
      btn.textContent = due === 0 ? 'Сегодня нечего повторять' : 'Начать повторение';
    }
  }

  function startReviewSession() {
    const queue = getDueReviewItems();
    if (!queue.length) return;
    state.reviewQueue = queue;
    state.reviewIdx = 0;
    switchView('review');
    renderReviewCard();
  }

  function currentReviewItem() { return state.reviewQueue[state.reviewIdx]; }

  function renderReviewCard() {
    const item = currentReviewItem();
    state.reviewRevealed = false;
    $('reviewText').textContent = item.text;
    $('reviewIpa').textContent = item.ipa;
    $('reviewTranslation').textContent = item.ru;
    $('reviewIpa').classList.remove('is-revealed');
    $('reviewTranslation').classList.remove('is-revealed');
    $('reviewRating').classList.remove('is-visible');
    $('btnReviewReveal').style.display = 'inline-flex';
    $('reviewCount').textContent = `${state.reviewIdx + 1} / ${state.reviewQueue.length}`;
    $('reviewProgressFill').style.width = `${(state.reviewIdx / state.reviewQueue.length) * 100}%`;
  }

  function revealReview() {
    state.reviewRevealed = true;
    $('reviewIpa').classList.add('is-revealed');
    $('reviewTranslation').classList.add('is-revealed');
    $('reviewRating').classList.add('is-visible');
    $('btnReviewReveal').style.display = 'none';
  }

  function handleReviewRating(rating) {
    if (!state.reviewRevealed) return;
    const item = currentReviewItem();
    rateReviewItem(item.id, rating);
    renderStats();
    if (state.reviewIdx < state.reviewQueue.length - 1) {
      state.reviewIdx++;
      renderReviewCard();
    } else {
      $('reviewProgressFill').style.width = '100%';
      toast(`Повторено фраз: ${state.reviewQueue.length}. Отличная работа!`);
      switchView('dashboard');
      renderDashboard();
      switchTab('review');
    }
  }

  // ---------- dictionary tool (Free Dictionary API + Datamuse, no key needed) ----------
  const DICT_API = 'https://api.dictionaryapi.dev/api/v2/entries/en/';
  const DATAMUSE_API = 'https://api.datamuse.com/words';

  function renderDictLoading(word) {
    $('dictResults').innerHTML = `<p class="dict-loading"><span class="dict-spinner"></span> Ищу «${escapeHtml(word)}»…</p>`;
  }
  function renderDictError(word) {
    $('dictResults').innerHTML = `<p class="dict-error">Слово «${escapeHtml(word)}» не найдено в словаре. Проверьте написание — учитываются только слова в базовой форме (например, "go", а не "went").</p>`;
  }
  function renderDictNetworkError() {
    $('dictResults').innerHTML = `<p class="dict-error">Не удалось связаться со словарным сервисом. Проверьте подключение к интернету и попробуйте ещё раз.</p>`;
  }

  async function lookupDictionaryWord(word) {
    word = word.trim().toLowerCase();
    if (!word) return;
    const seq = ++state.dictLookupSeq;
    renderDictLoading(word);
    let entries;
    try {
      const res = await fetch(DICT_API + encodeURIComponent(word));
      if (seq !== state.dictLookupSeq) return;
      if (res.status === 404) { renderDictError(word); return; }
      if (!res.ok) { renderDictNetworkError(); return; }
      entries = await res.json();
    } catch {
      if (seq === state.dictLookupSeq) renderDictNetworkError();
      return;
    }
    if (seq !== state.dictLookupSeq) return;
    let related = [];
    try {
      const relRes = await fetch(`${DATAMUSE_API}?ml=${encodeURIComponent(word)}&max=8`);
      if (relRes.ok) related = (await relRes.json()).map(r => r.word).filter(w => w !== word);
    } catch { /* related words are a nice-to-have; fail silently */ }
    if (seq !== state.dictLookupSeq) return;
    renderDictEntry(entries[0], related);
  }

  function renderDictEntry(entry, related) {
    const phoneticObj = entry.phonetics.find(p => p.audio) || entry.phonetics[0] || {};
    const ipaText = entry.phonetic || phoneticObj.text || '';
    const audioUrl = phoneticObj.audio ? (phoneticObj.audio.startsWith('//') ? 'https:' + phoneticObj.audio : phoneticObj.audio) : '';

    const meaningsHtml = entry.meanings.map(m => `
      <div class="dict-meaning">
        <span class="dict-meaning__pos">${escapeHtml(m.partOfSpeech)}</span>
        ${m.definitions.slice(0, 3).map(d => `
          <p class="dict-def">${escapeHtml(d.definition)}</p>
          ${d.example ? `<p class="dict-def__example">"${escapeHtml(d.example)}"</p>` : ''}
        `).join('')}
      </div>`).join('');

    const chipsHtml = related.length
      ? `<div class="dict-related"><p class="dict-related__label">Похожие по смыслу слова</p>
         <div class="dict-chips">${related.map(w => `<button class="dict-chip" data-lookup="${escapeHtml(w)}">${escapeHtml(w)}</button>`).join('')}</div></div>`
      : '';

    $('dictResults').innerHTML = `
      <article class="dict-entry">
        <div class="dict-entry__head">
          <h3 class="dict-entry__word">${escapeHtml(entry.word)}</h3>
          ${ipaText ? `<span class="dict-entry__ipa">[${escapeHtml(ipaText.replace(/\//g, ''))}]</span>` : ''}
          <div class="dict-entry__actions">
            <button class="play-btn" id="dictPlayBtn" aria-label="Прослушать" data-audio="${escapeHtml(audioUrl)}" data-word="${escapeHtml(entry.word)}">
              <svg viewBox="0 0 24 24" width="18" height="18"><path d="M8 5v14l11-7z" fill="currentColor"/></svg>
            </button>
            <button class="ctrl-btn ctrl-btn--ghost" id="dictAddReview" data-word="${escapeHtml(entry.word)}" data-ipa="${escapeHtml(ipaText)}">+ В повторение</button>
          </div>
        </div>
        ${meaningsHtml}
        ${chipsHtml}
      </article>`;
  }

  function playDictAudio(url, fallbackWord) {
    if (url) {
      const audio = new Audio(url);
      audio.play().catch(() => playWithWave(fallbackWord, 1));
    } else {
      playWithWave(fallbackWord, 1);
    }
  }

  $('dictSearchForm').addEventListener('submit', (e) => {
    e.preventDefault();
    lookupDictionaryWord($('dictInput').value);
  });

  // event delegation: covers the static hint buttons and all dynamically injected results
  $('dictResults').addEventListener('click', (e) => {
    const exampleBtn = e.target.closest('.dict-example');
    const chipBtn = e.target.closest('.dict-chip');
    const playBtn = e.target.closest('#dictPlayBtn');
    const addBtn = e.target.closest('#dictAddReview');
    if (exampleBtn) {
      $('dictInput').value = exampleBtn.dataset.word;
      lookupDictionaryWord(exampleBtn.dataset.word);
    } else if (chipBtn) {
      $('dictInput').value = chipBtn.dataset.lookup;
      lookupDictionaryWord(chipBtn.dataset.lookup);
    } else if (playBtn) {
      playDictAudio(playBtn.dataset.audio, playBtn.dataset.word);
    } else if (addBtn) {
      const word = addBtn.dataset.word;
      const ipa = addBtn.dataset.ipa;
      const firstDef = $('dictResults').querySelector('.dict-def')?.textContent || '';
      addOrUpdateReviewItem(`dict:${word}`, { text: word, ipa: ipa ? `[${ipa.replace(/\//g, '')}]` : '', ru: firstDef }, true);
      bumpStreak();
      renderStats();
      toast(`«${word}» добавлено в колоду повторения`);
    }
  });

  // ---------- book library & reader (IndexedDB + TXT / EPUB / PDF / FB2 + Covers & Images + Bookmarks) ----------
  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, ch => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[ch]));
  }

  function openBooksDB() {
    return new Promise((resolve, reject) => {
      if (!('indexedDB' in window)) return reject(new Error('No IndexedDB'));
      const req = indexedDB.open(BOOKS_DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(BOOKS_STORE)) {
          db.createObjectStore(BOOKS_STORE, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function idbGetAllBooks() {
    const db = await openBooksDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(BOOKS_STORE, 'readonly');
      const req = tx.objectStore(BOOKS_STORE).getAll();
      req.onsuccess = () => resolve((req.result || []).sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0)));
      req.onerror = () => reject(req.error);
    });
  }

  async function idbPutBook(book) {
    const db = await openBooksDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(BOOKS_STORE, 'readwrite');
      tx.objectStore(BOOKS_STORE).put(book);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function idbDeleteBook(id) {
    const db = await openBooksDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(BOOKS_STORE, 'readwrite');
      tx.objectStore(BOOKS_STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function initCustomBooks() {
    let legacy = [];
    try { legacy = JSON.parse(localStorage.getItem(BOOKS_KEY)) || []; }
    catch { legacy = []; }

    try {
      if (legacy.length) {
        for (const b of legacy) await idbPutBook({ ...b, addedAt: b.addedAt || Date.now() });
        localStorage.removeItem(BOOKS_KEY);
      }
      state.customBooks = await idbGetAllBooks();
    } catch {
      state.customBooks = legacy;
    }
    if (!$('paneReading').classList.contains('mode-pane--hidden')) {
      renderBooks();
    }
  }

  function countBookWords(text) {
    return text.replace(/\[\[IMG:[^\]]+\]\]/g, ' ').trim().split(/\s+/).filter(Boolean).length;
  }

  function getBookCoverSrc(book) {
    if (!book) return '';
    if (book.cover) return book.cover;
    if (book.coverId && book.images?.[book.coverId]?.src) return book.images[book.coverId].src;
    return '';
  }

  async function addCustomBook(book) {
    const pages = paginateText(book.text);
    const wordCount = countBookWords(book.text);
    const entry = {
      ...book,
      images: book.images || {},
      addedAt: Date.now(),
      pageCount: pages.length,
      wordCount,
    };
    try {
      await idbPutBook(entry);
    } catch {
      const lsBooks = (() => { try { return JSON.parse(localStorage.getItem(BOOKS_KEY)) || []; } catch { return []; } })();
      try {
        lsBooks.unshift(entry);
        localStorage.setItem(BOOKS_KEY, JSON.stringify(lsBooks));
      } catch {
        lsBooks[0] = { ...entry, images: {}, cover: '' };
        localStorage.setItem(BOOKS_KEY, JSON.stringify(lsBooks));
      }
    }
    state.customBooks = [entry, ...state.customBooks.filter(b => b.id !== entry.id)];
    return entry;
  }

  function getAllBooks() {
    const builtIn = (typeof BOOKS !== 'undefined' ? BOOKS : []).map(b => ({ ...b, custom: false }));
    const custom = state.customBooks.map(b => ({ ...b, custom: true }));
    return [...custom, ...builtIn];
  }

  async function deleteCustomBook(id) {
    try { await idbDeleteBook(id); } catch { /* ignore */ }
    try {
      const lsBooks = JSON.parse(localStorage.getItem(BOOKS_KEY)) || [];
      localStorage.setItem(BOOKS_KEY, JSON.stringify(lsBooks.filter(b => b.id !== id)));
    } catch { /* ignore */ }

    state.customBooks = state.customBooks.filter(b => b.id !== id);
    const prefs = loadReaderPrefs();
    if (prefs.books && prefs.books[id] !== undefined) {
      delete prefs.books[id];
      saveReaderPrefs(prefs);
    }
    saveBookmarks(loadBookmarks().filter(bm => bm.bookId !== id));
    renderBooks();
    toast('Книга удалена из библиотеки');
  }

  function loadReaderPrefs() {
    try {
      const raw = JSON.parse(localStorage.getItem(READER_KEY));
      return { fontSize: 18, fontFamily: 'serif', theme: 'slate', books: {}, ...(raw || {}) };
    } catch {
      return { fontSize: 18, fontFamily: 'serif', theme: 'slate', books: {} };
    }
  }
  function saveReaderPrefs(p) {
    localStorage.setItem(READER_KEY, JSON.stringify(p));
  }
  function getSavedBookPos(prefs, bookId) {
    const raw = prefs.books?.[bookId];
    if (typeof raw === 'number') return { page: raw, scrollRatio: 0, started: true };
    if (raw && typeof raw === 'object') {
      return { page: raw.page || 0, scrollRatio: raw.scrollRatio || 0, started: true };
    }
    return { page: 0, scrollRatio: 0, started: false };
  }
  function computeCurrentScrollRatio() {
    const pageEl = $('readerPage');
    if (!pageEl) return 0;
    const rect = pageEl.getBoundingClientRect();
    const pageTop = rect.top + window.scrollY;
    const maxOffset = Math.max(1, pageEl.offsetHeight - window.innerHeight * 0.45);
    const scrolledIntoPage = window.scrollY - (pageTop - 80);
    if (scrolledIntoPage <= 10) return 0;
    return Math.max(0, Math.min(1, Number((scrolledIntoPage / maxOffset).toFixed(3))));
  }
  function persistCurrentReadingPosition(overrideRatio) {
    if (!state.bookId) return;
    const ratio = typeof overrideRatio === 'number' ? overrideRatio : computeCurrentScrollRatio();
    state.readerScrollRatio = ratio;
    const prefs = loadReaderPrefs();
    prefs.books = prefs.books || {};
    prefs.books[state.bookId] = { page: state.readerPageIdx, scrollRatio: ratio };
    prefs.fontSize = state.readerFontSize;
    prefs.fontFamily = state.readerFontFamily;
    prefs.theme = state.readerTheme;
    saveReaderPrefs(prefs);
  }

  // ---------- bookmarks persistence & UI ----------
  function loadBookmarks() {
    try { return JSON.parse(localStorage.getItem(BOOKMARKS_KEY)) || []; }
    catch { return []; }
  }
  function saveBookmarks(list) {
    localStorage.setItem(BOOKMARKS_KEY, JSON.stringify(list));
  }
  function getBookBookmarks(bookId) {
    return loadBookmarks()
      .filter(bm => bm.bookId === bookId)
      .sort((a, b) => a.page - b.page);
  }
  function isPageBookmarked(bookId, pageIdx) {
    return loadBookmarks().some(bm => bm.bookId === bookId && bm.page === pageIdx);
  }
  function getPageSnippet(pageIdx) {
    const paras = (state.readerPages[pageIdx] || []).filter(p => !IMG_TOKEN_RE.test(p));
    const joined = paras.join(' ').replace(/\s+/g, ' ').trim();
    if (!joined) return '[Иллюстрация]';
    if (joined.length <= 120) return joined;
    return joined.slice(0, 117).trimEnd() + '…';
  }

  function toggleCurrentPageBookmark() {
    if (!state.bookId) return;
    const list = loadBookmarks();
    const existingIdx = list.findIndex(bm => bm.bookId === state.bookId && bm.page === state.readerPageIdx);
    if (existingIdx >= 0) {
      list.splice(existingIdx, 1);
      saveBookmarks(list);
      toast(`Закладка на стр. ${state.readerPageIdx + 1} удалена`);
    } else {
      const book = getAllBooks().find(b => b.id === state.bookId);
      list.unshift({
        id: 'bm-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
        bookId: state.bookId,
        bookTitle: book ? book.title : $('readerTitle').textContent,
        page: state.readerPageIdx,
        snippet: getPageSnippet(state.readerPageIdx),
        note: '',
        createdAt: Date.now(),
      });
      saveBookmarks(list);
      toast(`Страница ${state.readerPageIdx + 1} добавлена в закладки`);
    }
    updateReaderBookmarkUI();
    if (!$('readerBookmarksPanel').classList.contains('reader-bookmarks--hidden')) {
      renderReaderBookmarksPanel();
    }
  }

  function updateBookmarkNote(bmId, note) {
    const list = loadBookmarks();
    const item = list.find(bm => bm.id === bmId);
    if (!item) return;
    item.note = note.trim();
    saveBookmarks(list);
    state.editingBookmarkId = null;
    if (state.view === 'reader') renderReaderBookmarksPanel();
    renderLibraryBookmarks();
  }

  function deleteBookmark(bmId) {
    saveBookmarks(loadBookmarks().filter(bm => bm.id !== bmId));
    if (state.editingBookmarkId === bmId) state.editingBookmarkId = null;
    if (state.view === 'reader') {
      updateReaderBookmarkUI();
      renderReaderBookmarksPanel();
    }
    renderBooks();
    toast('Закладка удалена');
  }

  function updateReaderBookmarkUI() {
    const btn = $('btnReaderBookmark');
    if (!btn) return;
    const active = isPageBookmarked(state.bookId, state.readerPageIdx);
    btn.classList.toggle('is-bookmarked', active);
    btn.querySelector('span').textContent = active ? 'В закладках' : 'В закладки';
    $('readerBookmarksCount').textContent = getBookBookmarks(state.bookId).length;
  }

  function buildBookmarkElement(bm, options) {
    const { showBookTitle, currentPage } = options;
    const el = document.createElement('div');
    el.className = 'bookmark-item' + (currentPage === bm.page ? ' is-current-page' : '');
    const isEditing = state.editingBookmarkId === bm.id;

    el.innerHTML = `
      <div style="flex:1;min-width:0;">
        <button type="button" class="bookmark-item__main" data-bm-jump="${bm.id}">
          <div class="bookmark-item__meta">
            <span class="bookmark-item__page">стр. ${bm.page + 1}</span>
            ${showBookTitle ? `<span class="bookmark-item__book">${escapeHtml(bm.bookTitle)}</span>` : ''}
          </div>
          ${bm.snippet ? `<p class="bookmark-item__snippet">${escapeHtml(bm.snippet)}</p>` : ''}
          ${bm.note ? `<p class="bookmark-item__note">✎ ${escapeHtml(bm.note)}</p>` : ''}
        </button>
        ${isEditing ? `
          <form class="bookmark-item__edit" data-bm-form="${bm.id}">
            <input type="text" value="${escapeHtml(bm.note || '')}" placeholder="Заметка к закладке…" maxlength="160">
            <button type="submit" class="ctrl-btn ctrl-btn--primary">Сохранить</button>
            <button type="button" class="ctrl-btn ctrl-btn--ghost" data-bm-cancel="${bm.id}">Отмена</button>
          </form>` : ''}
      </div>
      <div class="bookmark-item__actions">
        <button type="button" class="bookmark-item__btn" data-bm-edit="${bm.id}" title="Добавить или изменить заметку" aria-label="Заметка">✎</button>
        <button type="button" class="bookmark-item__btn bookmark-item__btn--del" data-bm-del="${bm.id}" title="Удалить закладку" aria-label="Удалить закладку">✕</button>
      </div>`;

    if (isEditing) {
      const form = el.querySelector(`[data-bm-form="${bm.id}"]`);
      const input = form.querySelector('input');
      setTimeout(() => input.focus(), 0);
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        updateBookmarkNote(bm.id, input.value);
      });
      form.querySelector(`[data-bm-cancel="${bm.id}"]`).addEventListener('click', () => {
        state.editingBookmarkId = null;
        if (state.view === 'reader') renderReaderBookmarksPanel();
        else renderLibraryBookmarks();
      });
    }
    return el;
  }

  function renderReaderBookmarksPanel() {
    const container = $('readerBookmarksItems');
    if (!container) return;
    container.innerHTML = '';
    const items = getBookBookmarks(state.bookId);
    if (!items.length) {
      container.innerHTML = `<p class="reader-bookmarks__empty">В этой книге пока нет закладок. Нажмите «В закладки» на нужной странице.</p>`;
      return;
    }
    items.forEach(bm => {
      container.appendChild(buildBookmarkElement(bm, { showBookTitle: false, currentPage: state.readerPageIdx }));
    });
  }

  function renderLibraryBookmarks() {
    const section = $('libraryBookmarksSection');
    const listEl = $('libraryBookmarksList');
    if (!section || !listEl) return;

    const validIds = new Set(getAllBooks().map(b => b.id));
    const all = loadBookmarks().filter(bm => validIds.has(bm.bookId));

    if (!all.length) {
      section.classList.add('bookmarks-section--hidden');
      listEl.innerHTML = '';
      return;
    }

    section.classList.remove('bookmarks-section--hidden');
    listEl.innerHTML = '';
    all.forEach(bm => {
      listEl.appendChild(buildBookmarkElement(bm, { showBookTitle: true, currentPage: -1 }));
    });
  }

  // ---------- Book format parsers (TXT, FB2, EPUB, PDF + covers & inline images) ----------
  function setImportStatus(msg) {
    const el = $('bookImportStatus');
    if (!el) return;
    if (!msg) {
      el.classList.add('reader-import-status--hidden');
      el.innerHTML = '';
    } else {
      el.classList.remove('reader-import-status--hidden');
      el.innerHTML = `<span class="dict-spinner"></span> <span>${escapeHtml(msg)}</span>`;
    }
  }

  function stripExt(filename) {
    return filename.replace(/\.(fb2\.zip|fb2|epub|pdf|txt|zip)$/i, '').replace(/[_-]+/g, ' ').trim() || 'Без названия';
  }

  function getMimeFromPath(path, fallback) {
    const lower = (path || '').toLowerCase();
    if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
    if (lower.endsWith('.png')) return 'image/png';
    if (lower.endsWith('.gif')) return 'image/gif';
    if (lower.endsWith('.webp')) return 'image/webp';
    if (lower.endsWith('.svg')) return 'image/svg+xml';
    if (lower.endsWith('.bmp')) return 'image/bmp';
    return fallback || 'image/jpeg';
  }

  function getAttrHref(el) {
    if (!el || !el.attributes) return '';
    for (const attr of el.attributes) {
      if (attr.localName === 'href' || attr.name === 'href' || attr.name.endsWith(':href')) {
        return attr.value;
      }
    }
    return '';
  }

  function decodeXmlBytes(uint8) {
    let head = '';
    const limit = Math.min(uint8.length, 256);
    for (let i = 0; i < limit; i++) head += String.fromCharCode(uint8[i]);
    const match = head.match(/encoding=["']([^"']+)["']/i);
    const enc = match ? match[1].toLowerCase() : 'utf-8';
    try {
      return new TextDecoder(enc).decode(uint8);
    } catch {
      return new TextDecoder('utf-8').decode(uint8);
    }
  }

  function resolveZipPath(baseDir, relPath) {
    const clean = relPath.split('#')[0].split('?')[0].replace(/^\/+/, '');
    const stack = baseDir ? baseDir.split('/').filter(Boolean) : [];
    for (const part of clean.split('/')) {
      if (!part || part === '.') continue;
      if (part === '..') stack.pop();
      else stack.push(part);
    }
    return stack.join('/');
  }

  function findInZip(zip, path) {
    let decoded = path;
    try { decoded = decodeURIComponent(path); } catch { /* ignore */ }
    for (const c of [path, decoded]) {
      const f = zip.file(c);
      if (f) return f;
    }
    const lowerA = path.toLowerCase();
    const lowerB = decoded.toLowerCase();
    const key = Object.keys(zip.files).find(k => {
      const kl = k.toLowerCase();
      return kl === lowerA || kl === lowerB;
    });
    return key ? zip.file(key) : null;
  }

  async function parseFB2(buffer, filename) {
    let bytes = new Uint8Array(buffer);
    if (bytes[0] === 0x50 && bytes[1] === 0x4B) {
      if (!window.JSZip) throw new Error('Библиотека JSZip не загружена');
      const zip = await window.JSZip.loadAsync(buffer);
      const files = Object.keys(zip.files).filter(n => !zip.files[n].dir);
      const fb2Name = files.find(n => /\.fb2$/i.test(n)) || files.find(n => /\.xml$/i.test(n));
      if (!fb2Name) {
        const txtName = files.find(n => /\.txt$/i.test(n));
        if (txtName) {
          const txt = (await zip.file(txtName).async('string')).trim();
          if (!txt) throw new Error('Текстовый файл в архиве пустой');
          return { title: stripExt(txtName), author: 'TXT архив', level: 'TXT', text: txt, images: {}, coverId: '' };
        }
        throw new Error('Внутри архива не найден файл .fb2 или .txt');
      }
      bytes = await zip.file(fb2Name).async('uint8array');
    }

    const xmlText = decodeXmlBytes(bytes);
    const parser = new DOMParser();
    let doc = parser.parseFromString(xmlText, 'application/xml');
    if (doc.querySelector('parsererror')) {
      doc = parser.parseFromString(xmlText, 'text/html');
    }

    const titleEl = doc.querySelector('title-info > book-title') || doc.querySelector('book-title');
    const title = titleEl?.textContent?.trim() || stripExt(filename);

    const authorEl = doc.querySelector('title-info > author') || doc.querySelector('author');
    let author = '';
    if (authorEl) {
      author = ['first-name', 'middle-name', 'last-name']
        .map(tag => authorEl.querySelector(tag)?.textContent?.trim())
        .filter(Boolean)
        .join(' ') || authorEl.querySelector('nickname')?.textContent?.trim() || '';
    }

    const binaries = {};
    doc.querySelectorAll('binary').forEach(bin => {
      const id = bin.getAttribute('id');
      const mime = bin.getAttribute('content-type') || getMimeFromPath(id);
      const b64 = bin.textContent.replace(/\s+/g, '');
      if (id && b64) binaries[id] = { mime, b64 };
    });

    const images = {};
    const usedIds = {};
    let imgCounter = 0;
    function registerFb2Image(imgEl) {
      const href = getAttrHref(imgEl).replace(/^#/, '');
      if (!href || !binaries[href]) return '';
      if (!usedIds[href]) {
        const imgId = 'img_' + (imgCounter++);
        usedIds[href] = imgId;
        images[imgId] = {
          src: `data:${binaries[href].mime};base64,${binaries[href].b64}`,
          alt: imgEl.getAttribute('alt') || imgEl.getAttribute('title') || '',
        };
      }
      return usedIds[href];
    }

    const paragraphs = [];
    let coverId = '';
    const coverImg = doc.querySelector('title-info > coverpage image') || doc.querySelector('coverpage image');
    if (coverImg) {
      coverId = registerFb2Image(coverImg);
      if (coverId) paragraphs.push(`[[IMG:${coverId}]]`);
    }

    const bodies = [...doc.querySelectorAll('body')].filter(b => {
      const name = (b.getAttribute('name') || '').toLowerCase();
      return name !== 'notes' && name !== 'comments';
    });

    bodies.forEach(body => {
      body.querySelectorAll('title, subtitle, p, v, text-author, image').forEach(el => {
        const tag = el.tagName.toLowerCase();
        if (tag === 'image') {
          const id = registerFb2Image(el);
          if (id) paragraphs.push(`[[IMG:${id}]]`);
          return;
        }
        if (tag === 'title' && el.querySelector('p')) return;
        const txt = el.textContent.replace(/\s+/g, ' ').trim();
        if (txt) paragraphs.push(txt);
      });
    });

    const text = paragraphs.join('\n\n');
    if (!text) throw new Error('Не удалось извлечь текст из FB2');
    return { title, author: author || 'FB2 книга', level: 'FB2', text, images, coverId };
  }

  async function parseEPUB(buffer, filename) {
    if (!window.JSZip) throw new Error('Библиотека JSZip не загружена');
    const zip = await window.JSZip.loadAsync(buffer);
    const parser = new DOMParser();

    if (findInZip(zip, 'META-INF/encryption.xml')) {
      throw new Error('EPUB защищён DRM или шифрованием');
    }

    const containerFile = findInZip(zip, 'META-INF/container.xml');
    if (!containerFile) throw new Error('Повреждённый EPUB: отсутствует container.xml');
    const containerXml = await containerFile.async('string');
    const containerDoc = parser.parseFromString(containerXml, 'application/xml');
    const rootfile = containerDoc.getElementsByTagNameNS('*', 'rootfile')[0]
      || containerDoc.querySelector('rootfile');
    const opfPath = rootfile?.getAttribute('full-path');
    if (!opfPath) throw new Error('Не найден файл содержания (.opf)');

    const opfFile = findInZip(zip, opfPath);
    if (!opfFile) throw new Error('Не удалось прочитать .opf файл');
    const opfDoc = parser.parseFromString(await opfFile.async('string'), 'application/xml');
    const opfDir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';

    const getMeta = (localName) => {
      const els = opfDoc.getElementsByTagNameNS('*', localName);
      return els.length ? els[0].textContent.trim() : '';
    };
    const title = getMeta('title') || stripExt(filename);
    const author = getMeta('creator') || 'EPUB книга';

    const manifest = {};
    let coverHref = '';
    const opfItems = [...opfDoc.getElementsByTagNameNS('*', 'item')];
    opfItems.forEach(item => {
      const id = item.getAttribute('id');
      const href = item.getAttribute('href');
      const mediaType = item.getAttribute('media-type') || '';
      const props = item.getAttribute('properties') || '';
      if (id && href) manifest[id] = { href, mediaType };
      if (!coverHref && /\bcover-image\b/i.test(props) && href) coverHref = href;
    });

    if (!coverHref) {
      const coverMeta = [...opfDoc.getElementsByTagNameNS('*', 'meta')]
        .find(m => m.getAttribute('name') === 'cover');
      const coverIdAttr = coverMeta?.getAttribute('content');
      if (coverIdAttr && manifest[coverIdAttr]) coverHref = manifest[coverIdAttr].href;
    }

    if (!coverHref) {
      const coverCandidate = opfItems.find(item => {
        const id = item.getAttribute('id') || '';
        const href = item.getAttribute('href') || '';
        const media = item.getAttribute('media-type') || '';
        return /^image\//i.test(media) && /cover/i.test(id + ' ' + href);
      });
      if (coverCandidate) coverHref = coverCandidate.getAttribute('href') || '';
    }

    const mimeByZipPath = {};
    Object.values(manifest).forEach(m => {
      const p = resolveZipPath(opfDir, m.href);
      if (m.mediaType) mimeByZipPath[p.toLowerCase()] = m.mediaType;
    });

    const images = {};
    const imageIdByPath = {};
    let imgCounter = 0;

    async function extractZipImage(zipPath, alt) {
      const key = zipPath.toLowerCase();
      if (imageIdByPath[key]) {
        const existingId = imageIdByPath[key];
        if (alt && !images[existingId].alt) images[existingId].alt = alt;
        return existingId;
      }
      const imgFile = findInZip(zip, zipPath);
      if (!imgFile) return null;
      const b64 = await imgFile.async('base64');
      if (!b64 || b64.length < 160) return null;
      const mime = getMimeFromPath(zipPath, mimeByZipPath[key]);
      const imgId = 'img_' + (imgCounter++);
      imageIdByPath[key] = imgId;
      images[imgId] = { src: `data:${mime};base64,${b64}`, alt: alt || '' };
      return imgId;
    }

    const spineRefs = [...opfDoc.getElementsByTagNameNS('*', 'itemref')];
    const chapters = spineRefs
      .map(ref => manifest[ref.getAttribute('idref')])
      .filter(item => item && (/html|xml/i.test(item.mediaType) || /\.(x?html?|xml)$/i.test(item.href)));

    const allParagraphs = [];

    let coverId = null;
    if (coverHref) {
      coverId = await extractZipImage(resolveZipPath(opfDir, coverHref), title);
    }

    for (let i = 0; i < chapters.length; i++) {
      setImportStatus(`Читаю EPUB: глава ${i + 1} из ${chapters.length}…`);
      const chapterPath = resolveZipPath(opfDir, chapters[i].href);
      const chapterDir = chapterPath.includes('/') ? chapterPath.slice(0, chapterPath.lastIndexOf('/') + 1) : '';
      const chapterFile = findInZip(zip, chapterPath);
      if (!chapterFile) continue;

      const htmlStr = await chapterFile.async('string');
      let doc = parser.parseFromString(htmlStr, 'application/xhtml+xml');
      if (doc.querySelector('parsererror') || !doc.body) {
        doc = parser.parseFromString(htmlStr, 'text/html');
      }
      const root = doc.body || doc.documentElement;
      if (!root) continue;

      const svgs = [...root.querySelectorAll('svg')];
      for (const svg of svgs) {
        const svgImg = svg.getElementsByTagNameNS('*', 'image')[0] || svg.querySelector('image');
        const href = getAttrHref(svgImg);
        if (href) {
          const imgPath = resolveZipPath(chapterDir, href);
          const id = await extractZipImage(imgPath, '');
          if (id) {
            const p = doc.createElement('p');
            p.textContent = `[[IMG:${id}]]`;
            svg.replaceWith(p);
            continue;
          }
        }
        svg.remove();
      }

      const imgs = [...root.querySelectorAll('img')];
      for (const img of imgs) {
        const src = img.getAttribute('src');
        if (!src || src.startsWith('data:')) continue;
        const imgPath = resolveZipPath(chapterDir, src);
        const figure = img.closest('figure');
        const figCaption = figure?.querySelector('figcaption')?.textContent?.replace(/\s+/g, ' ').trim() || '';
        const alt = figCaption || img.getAttribute('alt')?.trim() || '';
        const id = await extractZipImage(imgPath, alt);
        if (id) {
          const p = doc.createElement('p');
          p.textContent = `[[IMG:${id}]]`;
          if (figure) figure.replaceWith(p);
          else img.replaceWith(p);
        }
      }

      root.querySelectorAll('script, style, nav').forEach(n => n.remove());

      const blockSelector = 'h1, h2, h3, h4, h5, h6, p, li, blockquote';
      const blocks = [...root.querySelectorAll(blockSelector)].filter(
        el => !el.querySelector(blockSelector)
      );

      if (blocks.length) {
        blocks.forEach(el => {
          const txt = el.textContent.replace(/\s+/g, ' ').trim();
          if (txt) allParagraphs.push(txt);
        });
      } else {
        const fallback = root.textContent.replace(/\n{2,}/g, '\n\n').trim();
        if (fallback) allParagraphs.push(fallback);
      }
    }

    if (coverId && !allParagraphs.includes(`[[IMG:${coverId}]]`)) {
      allParagraphs.unshift(`[[IMG:${coverId}]]`);
    } else if (!coverId && allParagraphs.length) {
      const firstImgMatch = allParagraphs[0].match(IMG_TOKEN_RE);
      if (firstImgMatch) coverId = firstImgMatch[1];
    }

    const text = allParagraphs.join('\n\n');
    if (!text) throw new Error('В EPUB не найден читаемый текст');
    return { title, author, level: 'EPUB', text, images, coverId: coverId || '' };
  }

  function extractPdfPageParagraphs(textContent) {
    const items = textContent.items.filter(it => it.str && it.str.length);
    if (!items.length) return [];

    const lines = [];
    let currentLine = null;

    for (const item of items) {
      const y = item.transform ? item.transform[5] : 0;
      const x = item.transform ? item.transform[4] : 0;
      const fontSize = (item.transform
        ? Math.hypot(item.transform[0], item.transform[1])
        : item.height) || item.height || 12;

      if (!currentLine || Math.abs(y - currentLine.y) > fontSize * 0.45) {
        if (currentLine) lines.push(currentLine);
        currentLine = { y, x, endX: x + (item.width || 0), fontSize, text: item.str };
      } else {
        const gap = x - currentLine.endX;
        const needsSpace = gap > fontSize * 0.18
          && !currentLine.text.endsWith(' ')
          && !item.str.startsWith(' ');
        currentLine.text += (needsSpace ? ' ' : '') + item.str;
        currentLine.endX = Math.max(currentLine.endX, x + (item.width || 0));
      }
    }
    if (currentLine) lines.push(currentLine);

    const paras = [];
    let buf = '';
    for (let i = 0; i < lines.length; i++) {
      const lineText = lines[i].text.replace(/\s+/g, ' ').trim();
      if (!lineText) continue;

      if (!buf) {
        buf = lineText;
        continue;
      }

      const prev = lines[i - 1];
      const vGap = Math.abs(prev.y - lines[i].y);
      const isParagraphBreak = vGap > prev.fontSize * 1.65;

      if (isParagraphBreak) {
        paras.push(buf);
        buf = lineText;
      } else if (buf.endsWith('-') && /^[a-z]/.test(lineText)) {
        buf = buf.slice(0, -1) + lineText;
      } else {
        buf += ' ' + lineText;
      }
    }
    if (buf) paras.push(buf);
    return paras;
  }

  function resolvePdfObj(store, name) {
    return new Promise((resolve) => {
      try {
        if (store.has(name)) return resolve(store.get(name));
        let done = false;
        store.get(name, (obj) => {
          if (!done) { done = true; resolve(obj); }
        });
        setTimeout(() => { if (!done) { done = true; resolve(null); } }, 1200);
      } catch {
        resolve(null);
      }
    });
  }

  function pdfImgToDataUrl(imgObj) {
    if (!imgObj || !imgObj.width || !imgObj.height) return null;
    if (imgObj.width < 48 || imgObj.height < 48) return null;

    const maxDim = 1200;
    const scale = Math.min(1, maxDim / Math.max(imgObj.width, imgObj.height));
    const targetW = Math.max(1, Math.round(imgObj.width * scale));
    const targetH = Math.max(1, Math.round(imgObj.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    if (imgObj.bitmap) {
      ctx.drawImage(imgObj.bitmap, 0, 0, targetW, targetH);
      return canvas.toDataURL('image/jpeg', 0.85);
    }

    if (!imgObj.data) return null;
    const w = imgObj.width;
    const h = imgObj.height;
    const src = imgObj.data;
    let rgba;

    if (src.length === w * h * 4) {
      rgba = new Uint8ClampedArray(src);
    } else if (src.length === w * h * 3) {
      rgba = new Uint8ClampedArray(w * h * 4);
      for (let i = 0, j = 0; i < src.length; i += 3, j += 4) {
        rgba[j] = src[i];
        rgba[j + 1] = src[i + 1];
        rgba[j + 2] = src[i + 2];
        rgba[j + 3] = 255;
      }
    } else if (src.length === w * h) {
      rgba = new Uint8ClampedArray(w * h * 4);
      for (let i = 0, j = 0; i < src.length; i++, j += 4) {
        rgba[j] = rgba[j + 1] = rgba[j + 2] = src[i];
        rgba[j + 3] = 255;
      }
    } else {
      return null;
    }

    const tmp = document.createElement('canvas');
    tmp.width = w;
    tmp.height = h;
    const tctx = tmp.getContext('2d');
    tctx.putImageData(new ImageData(rgba, w, h), 0, 0);
    ctx.drawImage(tmp, 0, 0, targetW, targetH);
    return canvas.toDataURL('image/jpeg', 0.85);
  }

  async function extractPdfPageImages(page, images, stateCounter) {
    const tokens = [];
    const OPS = window.pdfjsLib?.OPS;
    if (!OPS) return tokens;

    let ops;
    try { ops = await page.getOperatorList(); }
    catch { return tokens; }

    for (let i = 0; i < ops.fnArray.length; i++) {
      const fn = ops.fnArray[i];
      let imgObj = null;

      if (fn === OPS.paintImageXObject || fn === OPS.paintJpegXObject) {
        const name = ops.argsArray[i]?.[0];
        if (!name) continue;
        const store = String(name).startsWith('g_') ? page.commonObjs : page.objs;
        imgObj = await resolvePdfObj(store, name);
      } else if (fn === OPS.paintInlineImageXObject) {
        imgObj = ops.argsArray[i]?.[0];
      }

      if (!imgObj) continue;
      const dataUrl = pdfImgToDataUrl(imgObj);
      if (!dataUrl) continue;

      const imgId = 'img_' + (stateCounter.count++);
      images[imgId] = { src: dataUrl, alt: '' };
      tokens.push(`[[IMG:${imgId}]]`);
    }
    return tokens;
  }

  async function renderPdfCoverThumbnail(page) {
    try {
      const baseViewport = page.getViewport({ scale: 1 });
      const scale = Math.min(0.85, 360 / (baseViewport.width || 360));
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      const ctx = canvas.getContext('2d');
      if (!ctx) return '';
      await page.render({ canvasContext: ctx, viewport }).promise;
      return canvas.toDataURL('image/jpeg', 0.82);
    } catch {
      return '';
    }
  }

  async function parsePDF(buffer, filename) {
    if (!window.pdfjsLib) {
      throw new Error('Библиотека PDF.js не загружена. Проверьте подключение к интернету.');
    }
    window.pdfjsLib.GlobalWorkerOptions.workerSrc =
      'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js';

    let pdf;
    try {
      pdf = await window.pdfjsLib.getDocument({ data: new Uint8Array(buffer.slice(0)) }).promise;
    } catch {
      pdf = await window.pdfjsLib.getDocument({ data: new Uint8Array(buffer), disableWorker: true }).promise;
    }

    const meta = await pdf.getMetadata().catch(() => null);
    const title = meta?.info?.Title?.trim() || stripExt(filename);
    const author = meta?.info?.Author?.trim() || 'PDF документ';

    const allBlocks = [];
    const images = {};
    const imgCounter = { count: 0 };
    let cover = '';
    let coverId = '';

    for (let p = 1; p <= pdf.numPages; p++) {
      setImportStatus(`Читаю PDF: страница ${p} из ${pdf.numPages}…`);
      const page = await pdf.getPage(p);
      const content = await page.getTextContent();
      const textParas = extractPdfPageParagraphs(content);
      const imgTokens = await extractPdfPageImages(page, images, imgCounter);

      if (p === 1) {
        if (imgTokens.length) {
          const m = imgTokens[0].match(IMG_TOKEN_RE);
          if (m) coverId = m[1];
        } else {
          cover = await renderPdfCoverThumbnail(page);
        }
      }

      allBlocks.push(...textParas, ...imgTokens);
    }

    const text = allBlocks.join('\n\n').trim();
    if (!text) {
      throw new Error('В PDF не найден текст (возможно, это отсканированные изображения).');
    }
    return { title, author, level: 'PDF', text, images, cover, coverId };
  }

  async function parseBookFile(file) {
    const name = file.name || 'book.txt';
    const lower = name.toLowerCase();

    if (lower.endsWith('.epub')) {
      setImportStatus('Открываю EPUB…');
      return parseEPUB(await file.arrayBuffer(), name);
    }
    if (lower.endsWith('.pdf')) {
      setImportStatus('Открываю PDF…');
      return parsePDF(await file.arrayBuffer(), name);
    }
    if (lower.endsWith('.fb2') || lower.endsWith('.fb2.zip') || lower.endsWith('.zip')) {
      setImportStatus('Открываю FB2…');
      return parseFB2(await file.arrayBuffer(), name);
    }
    const text = (await file.text()).trim();
    if (!text) throw new Error('Файл пустой');
    return { title: stripExt(name), author: 'TXT файл', level: 'TXT', text, images: {}, cover: '', coverId: '' };
  }

  function splitIntoSentences(para) {
    const matches = para.match(/[^.!?]+(?:[.!?]+["'”’)\]]*)?(?:\s+|$)/g);
    return matches ? matches.map(s => s.trim()).filter(Boolean) : [para];
  }

  function splitRawParagraphs(text) {
    const normalized = text
      .replace(/\r\n/g, '\n')
      .replace(/\[\[IMG:([^\]]+)\]\]/g, '\n\n[[IMG:$1]]\n\n');

    if (/\n\s*\n/.test(normalized)) {
      return normalized.split(/\n\s*\n+/).map(p => p.trim()).filter(Boolean);
    }
    const singleLines = normalized.split(/\n+/).map(p => p.trim()).filter(Boolean);
    if (singleLines.length <= 1) return singleLines;
    const avgLen = singleLines.reduce((acc, l) => acc + l.length, 0) / singleLines.length;
    return avgLen > 95 ? singleLines : [singleLines.join(' ')];
  }

  function paginateText(text, targetWords) {
    const limit = targetWords || 210;
    const rawParas = splitRawParagraphs(text);
    const chunks = [];
    rawParas.forEach(para => {
      if (IMG_TOKEN_RE.test(para)) {
        chunks.push(para);
        return;
      }
      const words = para.split(/\s+/).length;
      if (words <= limit * 1.45) {
        chunks.push(para);
      } else {
        const sents = splitIntoSentences(para);
        let buf = [], count = 0;
        sents.forEach(s => {
          const w = s.split(/\s+/).length;
          if (count + w > limit && buf.length) {
            chunks.push(buf.join(' '));
            buf = [s];
            count = w;
          } else {
            buf.push(s);
            count += w;
          }
        });
        if (buf.length) chunks.push(buf.join(' '));
      }
    });

    const pages = [];
    let current = [], count = 0;
    chunks.forEach(p => {
      const w = IMG_TOKEN_RE.test(p) ? 45 : p.split(/\s+/).length;
      if (count + w > limit && current.length) {
        pages.push(current);
        current = [p];
        count = w;
      } else {
        current.push(p);
        count += w;
      }
    });
    if (current.length) pages.push(current);
    return pages.length ? pages : [['']];
  }

  function renderBooks() {
    const grid = $('bookGrid');
    if (!grid) return;
    grid.innerHTML = '';
    const prefs = loadReaderPrefs();

    getAllBooks().forEach(book => {
      const pageCount = book.pageCount || paginateText(book.text).length;
      const wordCount = book.wordCount || countBookWords(book.text);
      const pos = getSavedBookPos(prefs, book.id);
      const savedPage = Math.min(pos.page, pageCount - 1);
      const pct = pos.started
        ? Math.round(((savedPage + 1) / pageCount) * 100)
        : 0;
      const pageLabel = pos.started
        ? `стр. ${savedPage + 1} / ${pageCount}`
        : `${pageCount} стр.`;
      const bmCount = getBookBookmarks(book.id).length;
      const coverSrc = getBookCoverSrc(book);

      const tile = document.createElement('div');
      tile.className = 'lesson-tile book-tile';
      tile.setAttribute('role', 'button');
      tile.setAttribute('tabindex', '0');
      tile.innerHTML = `
        <div class="book-tile__body">
          ${coverSrc ? `<img class="book-tile__cover" src="${escapeHtml(coverSrc)}" alt="" loading="lazy">` : ''}
          <div class="book-tile__info">
            <div class="book-tile__top">
              <p class="lesson-tile__num">${escapeHtml(book.level || 'Свой текст')}</p>
              <div class="book-tile__badges">
                ${bmCount ? `<span class="book-tile__bm-badge" title="Закладки">🔖 ${bmCount}</span>` : ''}
                ${book.custom ? `<button type="button" class="book-tile__delete" aria-label="Удалить книгу" title="Удалить">✕</button>` : ''}
              </div>
            </div>
            <h3 class="lesson-tile__title">${escapeHtml(book.title)}</h3>
            <p class="book-tile__desc">${escapeHtml(book.author ? book.author + ' — ' : '')}${escapeHtml(book.description || `${wordCount} слов`)}</p>
          </div>
        </div>
        <div class="lesson-tile__meta">
          <span class="lesson-tile__count">${pageLabel} · ${wordCount} слов</span>
          <div class="lesson-tile__bar"><div class="lesson-tile__bar-fill" style="width:${pct}%"></div></div>
        </div>`;

      const delBtn = tile.querySelector('.book-tile__delete');
      if (delBtn) {
        delBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          deleteCustomBook(book.id);
        });
      }
      tile.addEventListener('click', () => openBook(book.id));
      tile.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openBook(book.id);
        }
      });
      grid.appendChild(tile);
    });

    renderLibraryBookmarks();
  }

  function applyReaderAppearance() {
    const pageEl = $('readerPage');
    if (!pageEl) return;
    pageEl.style.fontSize = state.readerFontSize + 'px';
    pageEl.classList.toggle('reader-page--serif', state.readerFontFamily === 'serif');
    pageEl.classList.toggle('reader-page--sepia', state.readerTheme === 'sepia');
    $('btnReaderFontFamily')?.classList.toggle('is-active', state.readerFontFamily === 'serif');
    $('btnReaderTheme')?.classList.toggle('is-active', state.readerTheme === 'sepia');
  }

  function openBook(bookId, targetPageIdx) {
    const book = getAllBooks().find(b => b.id === bookId);
    if (!book) return;
    const prefs = loadReaderPrefs();
    const pos = getSavedBookPos(prefs, book.id);
    const hasExplicitPage = typeof targetPageIdx === 'number';

    state.bookId = book.id;
    state.bookImages = book.images || {};
    state.bookCoverSrc = getBookCoverSrc(book);
    state.readerPages = paginateText(book.text);
    const startPage = hasExplicitPage ? targetPageIdx : pos.page;
    const restoreScrollRatio = hasExplicitPage ? 0 : pos.scrollRatio;

    state.readerPageIdx = Math.max(0, Math.min(startPage, state.readerPages.length - 1));
    state.readerScrollRatio = restoreScrollRatio;
    state.readerFontSize = prefs.fontSize || 18;
    state.readerFontFamily = prefs.fontFamily || 'serif';
    state.readerTheme = prefs.theme || 'slate';
    state.editingBookmarkId = null;

    $('readerTitle').textContent = book.title;
    $('readerAuthor').textContent = book.author || 'Пользовательский текст';

    const coverBtn = $('btnReaderCover');
    const coverImg = $('readerCoverImg');
    if (state.bookCoverSrc) {
      coverImg.src = state.bookCoverSrc;
      coverImg.alt = book.title;
      coverBtn.classList.remove('reader-cover-thumb--hidden');
    } else {
      coverImg.src = '';
      coverBtn.classList.add('reader-cover-thumb--hidden');
    }

    $('readerBookmarksPanel').classList.add('reader-bookmarks--hidden');
    switchView('reader', { skipScroll: true });
    renderReaderPage(null, { scrollRatio: restoreScrollRatio });

    requestAnimationFrame(() => {
      const pageEl = $('readerPage');
      if (restoreScrollRatio > 0.02 && pageEl) {
        const pageTop = pageEl.getBoundingClientRect().top + window.scrollY;
        const maxOffset = Math.max(0, pageEl.offsetHeight - window.innerHeight * 0.45);
        const targetY = Math.max(0, pageTop - 80 + maxOffset * restoreScrollRatio);
        window.scrollTo({ top: targetY, behavior: 'auto' });
      } else {
        window.scrollTo({ top: 0, behavior: 'auto' });
      }
    });
  }

  function openLightbox(src, caption) {
    $('readerLightboxImg').src = src;
    $('readerLightboxImg').alt = caption || '';
    $('readerLightboxCaption').textContent = caption || '';
    $('readerLightbox').classList.remove('reader-lightbox--hidden');
  }

  function closeLightbox() {
    $('readerLightbox').classList.add('reader-lightbox--hidden');
    $('readerLightboxImg').src = '';
  }

  function renderReaderPage(flipDir, opts) {
    stopReaderSpeech();
    closeReaderLookup();

    const stage = $('readerStage');
    const pageEl = $('readerPage');
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    stage.classList.remove('is-hover-prev', 'is-hover-next');
    stage.querySelectorAll('.reader-page--leaving').forEach(el => el.remove());

    if (flipDir && !reduceMotion && pageEl.innerHTML.trim()) {
      const ghost = pageEl.cloneNode(true);
      ghost.removeAttribute('id');
      ghost.querySelectorAll('[id]').forEach(n => n.removeAttribute('id'));
      ghost.setAttribute('aria-hidden', 'true');
      ghost.classList.remove('is-flip-in-next', 'is-flip-in-prev', 'is-flip-out-next', 'is-flip-out-prev');
      ghost.classList.add('reader-page--leaving', flipDir === 'next' ? 'is-flip-out-next' : 'is-flip-out-prev');
      stage.appendChild(ghost);
      const removeGhost = () => ghost.remove();
      ghost.addEventListener('animationend', removeGhost, { once: true });
      setTimeout(removeGhost, 520);
    }

    const total = state.readerPages.length;
    const idx = state.readerPageIdx;
    const paras = state.readerPages[idx] || [];
    pageEl.innerHTML = '';
    pageEl.style.transform = '';
    applyReaderAppearance();

    let sentCounter = 0;
    paras.forEach(paraText => {
      const imgMatch = paraText.match(IMG_TOKEN_RE);
      if (imgMatch) {
        const imgData = state.bookImages[imgMatch[1]];
        if (imgData && imgData.src) {
          const fig = document.createElement('figure');
          fig.className = 'reader-figure';
          const img = document.createElement('img');
          img.className = 'reader-img';
          img.src = imgData.src;
          img.alt = imgData.alt || 'Иллюстрация';
          img.loading = 'lazy';
          fig.appendChild(img);
          if (imgData.alt) {
            const cap = document.createElement('figcaption');
            cap.className = 'reader-figcaption';
            cap.textContent = imgData.alt;
            fig.appendChild(cap);
          }
          pageEl.appendChild(fig);
        }
        return;
      }

      const p = document.createElement('p');
      p.className = 'reader-para';
      const sentences = splitIntoSentences(paraText);

      sentences.forEach((sent, sIdx) => {
        const sentSpan = document.createElement('span');
        sentSpan.className = 'reader-sentence';
        sentSpan.dataset.sentIdx = sentCounter++;

        const parts = sent.split(/([A-Za-z]+(?:['’\-][A-Za-z]+)*)/g);
        parts.forEach((part, pIdx) => {
          if (!part) return;
          if (pIdx % 2 === 1) {
            const wSpan = document.createElement('span');
            wSpan.className = 'reader-word';
            wSpan.textContent = part;
            wSpan.dataset.word = part.replace(/’/g, "'");
            sentSpan.appendChild(wSpan);
          } else {
            sentSpan.appendChild(document.createTextNode(part));
          }
        });

        p.appendChild(sentSpan);
        if (sIdx < sentences.length - 1) p.appendChild(document.createTextNode(' '));
      });

      pageEl.appendChild(p);
    });

    pageEl.classList.remove('is-flip-in-next', 'is-flip-in-prev');
    if (flipDir && !reduceMotion) {
      void pageEl.offsetWidth;
      pageEl.classList.add(flipDir === 'next' ? 'is-flip-in-next' : 'is-flip-in-prev');
    }

    $('readerPageCount').textContent = `${idx + 1} / ${total}`;
    $('readerNavPage').textContent = `Страница ${idx + 1} из ${total}`;
    $('readerProgressFill').style.width = `${((idx + 1) / total) * 100}%`;
    $('btnReaderPrev').disabled = idx === 0;
    $('btnReaderNext').disabled = idx >= total - 1;

    const edgePrev = $('btnReaderEdgePrev');
    const edgeNext = $('btnReaderEdgeNext');
    if (edgePrev) {
      edgePrev.disabled = idx === 0;
      edgePrev.classList.toggle('is-hidden', idx === 0);
    }
    if (edgeNext) {
      edgeNext.disabled = idx >= total - 1;
      edgeNext.classList.toggle('is-hidden', idx >= total - 1);
    }

    const ratioToSave = opts && typeof opts.scrollRatio === 'number' ? opts.scrollRatio : 0;
    persistCurrentReadingPosition(ratioToSave);

    updateReaderBookmarkUI();
    if (!$('readerBookmarksPanel').classList.contains('reader-bookmarks--hidden')) {
      renderReaderBookmarksPanel();
    }
  }

  function updateReaderSpeakButton(active) {
    const btn = $('btnReaderSpeak');
    if (active) {
      btn.classList.add('is-active');
      btn.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/></svg> Остановить`;
    } else {
      btn.classList.remove('is-active');
      btn.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18"><path d="M8 5v14l11-7z" fill="currentColor"/></svg> Читать вслух`;
    }
  }

  function stopReaderSpeech() {
    state.readerSpeakingRunId++;
    state.readerIsSpeaking = false;
    activeUtterance = null;
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    $('readerWave')?.classList.remove('is-active');
    document.querySelectorAll('.reader-sentence.is-speaking').forEach(el => el.classList.remove('is-speaking'));
    updateReaderSpeakButton(false);
  }

  function startReaderSpeech() {
    if (!('speechSynthesis' in window)) {
      toast('Синтез речи не поддерживается в этом браузере');
      return;
    }
    const sentences = [...document.querySelectorAll('#readerPage .reader-sentence')];
    if (!sentences.length) return;

    stopReaderSpeech();
    const runId = ++state.readerSpeakingRunId;
    state.readerIsSpeaking = true;
    $('readerWave').classList.add('is-active');
    updateReaderSpeakButton(true);

    let i = 0;
    function speakNext() {
      if (runId !== state.readerSpeakingRunId || i >= sentences.length) {
        if (runId === state.readerSpeakingRunId) stopReaderSpeech();
        return;
      }
      sentences.forEach(el => el.classList.remove('is-speaking'));
      const el = sentences[i];
      el.classList.add('is-speaking');
      el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

      const utter = speak(el.textContent, state.readerSpeed, { skipCancel: i > 0 });
      if (!utter) { stopReaderSpeech(); return; }
      utter.onend = () => {
        if (runId !== state.readerSpeakingRunId) return;
        i++;
        speakNext();
      };
      utter.onerror = () => {
        if (runId === state.readerSpeakingRunId) stopReaderSpeech();
      };
      window.speechSynthesis.speak(utter);
    }
    speakNext();
  }

  function closeReaderLookup() {
    state.readerLookupSeq++;
    $('readerLookup').classList.add('reader-lookup--hidden');
    document.querySelectorAll('.reader-word.is-selected').forEach(el => el.classList.remove('is-selected'));
  }

  async function lookupReaderWord(rawWord, wordEl) {
    document.querySelectorAll('.reader-word.is-selected').forEach(el => el.classList.remove('is-selected'));
    if (wordEl) wordEl.classList.add('is-selected');

    const cleaned = rawWord.trim().toLowerCase().replace(/^[^a-z]+|[^a-z]+$/g, '');
    if (!cleaned) return;

    const seq = ++state.readerLookupSeq;
    const panel = $('readerLookup');
    const content = $('readerLookupContent');
    panel.classList.remove('reader-lookup--hidden');
    content.innerHTML = `<p class="dict-loading"><span class="dict-spinner"></span> Ищу «${escapeHtml(cleaned)}»…</p>`;

    const candidates = [cleaned];
    if (cleaned.endsWith("'s")) candidates.push(cleaned.slice(0, -2));

    let entry = null;
    let lookedWord = cleaned;
    try {
      for (const cand of candidates) {
        const res = await fetch(DICT_API + encodeURIComponent(cand));
        if (seq !== state.readerLookupSeq) return;
        if (res.ok) {
          const data = await res.json();
          entry = data[0];
          lookedWord = cand;
          break;
        }
        if (res.status !== 404) {
          content.innerHTML = `<p class="dict-error">Не удалось связаться со словарём. Проверьте подключение к интернету.</p>`;
          return;
        }
      }
    } catch {
      if (seq === state.readerLookupSeq) {
        content.innerHTML = `<p class="dict-error">Не удалось связаться со словарём. Проверьте подключение к интернету.</p>`;
      }
      return;
    }

    if (seq !== state.readerLookupSeq) return;
    if (!entry) {
      content.innerHTML = `<p class="dict-error">Слово «${escapeHtml(cleaned)}» не найдено в словаре (иногда словари принимают только базовую форму слова).</p>`;
      return;
    }

    let related = [];
    try {
      const relRes = await fetch(`${DATAMUSE_API}?ml=${encodeURIComponent(lookedWord)}&max=6`);
      if (relRes.ok) related = (await relRes.json()).map(r => r.word).filter(w => w !== lookedWord);
    } catch { /* ignore */ }

    if (seq !== state.readerLookupSeq) return;

    const phoneticObj = entry.phonetics.find(p => p.audio) || entry.phonetics[0] || {};
    const ipaText = entry.phonetic || phoneticObj.text || '';
    const audioUrl = phoneticObj.audio ? (phoneticObj.audio.startsWith('//') ? 'https:' + phoneticObj.audio : phoneticObj.audio) : '';

    const meaningsHtml = entry.meanings.slice(0, 3).map(m => `
      <div class="dict-meaning">
        <span class="dict-meaning__pos">${escapeHtml(m.partOfSpeech)}</span>
        ${m.definitions.slice(0, 2).map(d => `
          <p class="dict-def">${escapeHtml(d.definition)}</p>
          ${d.example ? `<p class="dict-def__example">"${escapeHtml(d.example)}"</p>` : ''}
        `).join('')}
      </div>`).join('');

    const chipsHtml = related.length
      ? `<div class="dict-related"><p class="dict-related__label">Похожие по смыслу</p>
         <div class="dict-chips">${related.map(w => `<button type="button" class="dict-chip" data-reader-chip="${escapeHtml(w)}">${escapeHtml(w)}</button>`).join('')}</div></div>`
      : '';

    content.innerHTML = `
      <div class="reader-lookup__head">
        <h3 class="dict-entry__word">${escapeHtml(entry.word)}</h3>
        ${ipaText ? `<span class="dict-entry__ipa">[${escapeHtml(ipaText.replace(/\//g, ''))}]</span>` : ''}
        <div class="dict-entry__actions">
          <button type="button" class="play-btn" data-role="reader-play" aria-label="Прослушать" data-audio="${escapeHtml(audioUrl)}" data-word="${escapeHtml(entry.word)}">
            <svg viewBox="0 0 24 24" width="18" height="18"><path d="M8 5v14l11-7z" fill="currentColor"/></svg>
          </button>
          <button type="button" class="ctrl-btn ctrl-btn--ghost" data-role="reader-add-review" data-word="${escapeHtml(entry.word)}" data-ipa="${escapeHtml(ipaText)}">+ В повторение</button>
        </div>
      </div>
      ${meaningsHtml}
      ${chipsHtml}`;
  }

  function keepReaderStageInView() {
    const stage = $('readerStage');
    if (!stage) return;
    const rect = stage.getBoundingClientRect();
    if (rect.top < 74 || rect.top > window.innerHeight * 0.45) {
      const targetTop = Math.max(0, rect.top + window.scrollY - 88);
      window.scrollTo({ top: targetTop, behavior: 'smooth' });
    }
  }

  function goReaderPage(dir) {
    if (dir === 'prev' && state.readerPageIdx > 0) {
      state.readerPageIdx--;
      renderReaderPage('prev', { scrollRatio: 0 });
      keepReaderStageInView();
    } else if (dir === 'next' && state.readerPageIdx < state.readerPages.length - 1) {
      state.readerPageIdx++;
      if (state.readerPageIdx === state.readerPages.length - 1) {
        bumpStreak();
        renderStats();
      }
      renderReaderPage('next', { scrollRatio: 0 });
      keepReaderStageInView();
    }
  }

  // ---------- view switching ----------
  function switchView(name, opts) {
    if (state.view === 'reader' && name !== 'reader') {
      persistCurrentReadingPosition();
      stopReaderSpeech();
      closeLightbox();
    }
    state.view = name;
    viewDash.classList.toggle('view--hidden', name !== 'dashboard');
    viewIntro.classList.toggle('view--hidden', name !== 'intro');
    viewLesson.classList.toggle('view--hidden', name !== 'lesson');
    viewGrammar.classList.toggle('view--hidden', name !== 'grammar');
    viewReview.classList.toggle('view--hidden', name !== 'review');
    viewReader.classList.toggle('view--hidden', name !== 'reader');
    viewComplete.classList.toggle('view--hidden', name !== 'complete');
    if (!opts || !opts.skipScroll) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }

  // ---------- event wiring ----------
  $('btnThemeToggle').addEventListener('click', () => {
    const next = state.appTheme === 'light' ? 'dark' : 'light';
    applyAppTheme(next);
    toast(next === 'light' ? 'Светлая тема' : 'Тёмная тема');
  });

  $('voiceSelect').addEventListener('change', (e) => {
    state.voicePref = e.target.value;
    saveVoicePref(state.voicePref);
    const { voice } = resolveVoice();
    const label = voice ? voice.name.replace(/^Microsoft\s+/i, '').replace(/\s+-\s+English.*$/i, '') : 'стандартный';
    toast(`Голос: ${label}`);
    if (state.view === 'reader' && state.readerIsSpeaking) {
      startReaderSpeech();
    } else {
      const utter = speak('Hello, ready to practice English together.', 1);
      if (utter) {
        utter.onend = utter.onerror = () => {
          if (activeUtterance === utter) activeUtterance = null;
        };
        window.speechSynthesis.speak(utter);
      }
    }
  });

  $('entryPlay').addEventListener('click', () => {
    const entry = ENTRY_OF_DAY[Math.floor(Date.now() / 86400000) % ENTRY_OF_DAY.length];
    playWithWave(entry.text, 0.95, $('entryWave'), $('entryPlay'));
  });

  $('btnListen').addEventListener('click', () => {
    playWithWave(currentPhrase().text, 1, $('phraseWave'), $('btnListen'));
  });
  $('btnSlow').addEventListener('click', () => {
    playWithWave(currentPhrase().text, 0.6, $('phraseWave'), $('btnSlow'));
  });
  $('btnSpeak').addEventListener('click', startRecording);
  $('btnRetry').addEventListener('click', () => {
    $('feedback').classList.remove('is-visible');
  });
  $('btnNext').addEventListener('click', nextPhrase);
  $('btnExit').addEventListener('click', () => { switchView('dashboard'); renderDashboard(); });
  $('btnExitGrammar').addEventListener('click', () => { switchView('dashboard'); renderDashboard(); });
  $('btnGrammarNext').addEventListener('click', nextGrammarExercise);

  $('btnExitIntro').addEventListener('click', () => { switchView('dashboard'); renderDashboard(); });
  $('btnIntroStart').addEventListener('click', () => {
    if (!state.pendingModule) return;
    const { type, index } = state.pendingModule;
    if (type === 'speaking') startLesson(index);
    else startGrammarLesson(index);
  });

  $('btnExitReview').addEventListener('click', () => { switchView('dashboard'); renderDashboard(); switchTab('review'); });
  $('btnStartReview').addEventListener('click', startReviewSession);
  $('btnReviewListen').addEventListener('click', () => {
    playWithWave(currentReviewItem().text, 1, $('reviewWave'), $('btnReviewListen'));
  });
  $('btnReviewReveal').addEventListener('click', revealReview);
  $('btnRateForgot').addEventListener('click', () => handleReviewRating('forgot'));
  $('btnRateGood').addEventListener('click', () => handleReviewRating('good'));
  $('btnRateEasy').addEventListener('click', () => handleReviewRating('easy'));

  // Book library controls
  $('btnUploadBook').addEventListener('click', () => $('bookFileInput').click());
  $('bookFileInput').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    $('btnUploadBook').disabled = true;
    try {
      const parsed = await parseBookFile(file);
      const id = 'custom-' + Date.now();
      await addCustomBook({ id, ...parsed });
      renderBooks();
      openBook(id);
      toast(`Книга «${parsed.title}» добавлена`);
    } catch (err) {
      toast(err.message || 'Не удалось прочитать файл');
    } finally {
      setImportStatus('');
      $('btnUploadBook').disabled = false;
      e.target.value = '';
    }
  });

  $('btnTogglePasteBook').addEventListener('click', () => {
    $('pasteBookPanel').classList.toggle('paste-book-panel--hidden');
  });
  $('btnCancelPasteBook').addEventListener('click', () => {
    $('pasteBookPanel').classList.add('paste-book-panel--hidden');
  });
  $('pasteBookPanel').addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = $('pasteBookTitle').value.trim();
    const author = $('pasteBookAuthor').value.trim();
    const text = $('pasteBookText').value.trim();
    if (!title || !text) { toast('Введите название и текст'); return; }
    const id = 'custom-' + Date.now();
    await addCustomBook({ id, title, author: author || 'Свой текст', level: 'Свой текст', text, images: {}, cover: '', coverId: '' });
    $('pasteBookPanel').reset();
    $('pasteBookPanel').classList.add('paste-book-panel--hidden');
    renderBooks();
    openBook(id);
    toast(`Книга «${title}» сохранена`);
  });

  // Reader controls
  $('btnExitReader').addEventListener('click', () => {
    switchView('dashboard');
    renderBooks();
    switchTab('reading');
  });
  $('btnReaderCover').addEventListener('click', () => {
    if (state.bookCoverSrc) openLightbox(state.bookCoverSrc, $('readerTitle').textContent);
  });
  $('btnReaderPrev').addEventListener('click', () => goReaderPage('prev'));
  $('btnReaderNext').addEventListener('click', () => goReaderPage('next'));
  $('btnReaderEdgePrev').addEventListener('click', () => goReaderPage('prev'));
  $('btnReaderEdgeNext').addEventListener('click', () => goReaderPage('next'));

  // PC cursor edge hover tilt feedback
  $('btnReaderEdgePrev').addEventListener('mouseenter', () => {
    if (state.readerPageIdx > 0) $('readerStage').classList.add('is-hover-prev');
  });
  $('btnReaderEdgePrev').addEventListener('mouseleave', () => {
    $('readerStage').classList.remove('is-hover-prev');
  });
  $('btnReaderEdgeNext').addEventListener('mouseenter', () => {
    if (state.readerPageIdx < state.readerPages.length - 1) $('readerStage').classList.add('is-hover-next');
  });
  $('btnReaderEdgeNext').addEventListener('mouseleave', () => {
    $('readerStage').classList.remove('is-hover-next');
  });

  // PC cursor drag-to-flip on margins/non-word areas + touch swipe
  let dragStart = null;
  $('readerStage').addEventListener('pointerdown', (e) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    if (e.target.closest('.reader-word, .reader-img, .reader-edge, button, a, input, textarea')) return;
    dragStart = { x: e.clientX, y: e.clientY, pointerId: e.pointerId };
  });
  $('readerStage').addEventListener('pointermove', (e) => {
    if (!dragStart || e.pointerId !== dragStart.pointerId) return;
    const dx = e.clientX - dragStart.x;
    const dy = e.clientY - dragStart.y;
    if (Math.abs(dx) > 16 && Math.abs(dx) > Math.abs(dy) * 1.3) {
      const clamped = Math.max(-6, Math.min(6, dx / 22));
      $('readerPage').style.transform = `rotateY(${clamped}deg) translateX(${dx * 0.14}px)`;
    }
  });
  function endStageDrag(e) {
    if (!dragStart || e.pointerId !== dragStart.pointerId) return;
    const dx = e.clientX - dragStart.x;
    const dy = e.clientY - dragStart.y;
    dragStart = null;
    $('readerPage').style.transform = '';
    if (Math.abs(dx) >= 68 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      goReaderPage(dx < 0 ? 'next' : 'prev');
    }
  }
  $('readerStage').addEventListener('pointerup', endStageDrag);
  $('readerStage').addEventListener('pointercancel', () => {
    dragStart = null;
    $('readerPage').style.transform = '';
  });

  // Horizontal mouse-wheel / trackpad swipe to flip pages
  let lastWheelFlip = 0;
  $('readerStage').addEventListener('wheel', (e) => {
    if (Math.abs(e.deltaX) > 38 && Math.abs(e.deltaX) > Math.abs(e.deltaY) * 1.6) {
      e.preventDefault();
      const now = Date.now();
      if (now - lastWheelFlip < 520) return;
      lastWheelFlip = now;
      goReaderPage(e.deltaX > 0 ? 'next' : 'prev');
    }
  }, { passive: false });

  // Persist scroll position continuously while reading
  let scrollSaveTimer = null;
  window.addEventListener('scroll', () => {
    if (state.view !== 'reader') return;
    clearTimeout(scrollSaveTimer);
    scrollSaveTimer = setTimeout(() => persistCurrentReadingPosition(), 180);
  }, { passive: true });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && state.view === 'reader') {
      persistCurrentReadingPosition();
    }
  });
  window.addEventListener('pagehide', () => {
    if (state.view === 'reader') persistCurrentReadingPosition();
  });

  $('btnReaderFontDown').addEventListener('click', () => {
    state.readerFontSize = Math.max(14, state.readerFontSize - 2);
    applyReaderAppearance();
    persistCurrentReadingPosition();
  });
  $('btnReaderFontUp').addEventListener('click', () => {
    state.readerFontSize = Math.min(26, state.readerFontSize + 2);
    applyReaderAppearance();
    persistCurrentReadingPosition();
  });
  $('btnReaderFontFamily').addEventListener('click', () => {
    state.readerFontFamily = state.readerFontFamily === 'serif' ? 'sans' : 'serif';
    applyReaderAppearance();
    persistCurrentReadingPosition();
    toast(state.readerFontFamily === 'serif' ? 'Шрифт: книжный с засечками' : 'Шрифт: без засечек');
  });
  $('btnReaderTheme').addEventListener('click', () => {
    state.readerTheme = state.readerTheme === 'slate' ? 'sepia' : 'slate';
    applyReaderAppearance();
    persistCurrentReadingPosition();
    toast(state.readerTheme === 'sepia' ? 'Тёплый оттенок страницы' : 'Обычный цвет страницы');
  });
  $('btnReaderSpeed').addEventListener('click', () => {
    state.readerSpeed = state.readerSpeed === 1 ? 0.75 : 1;
    const btn = $('btnReaderSpeed');
    btn.textContent = state.readerSpeed === 1 ? '1.0×' : '0.75×';
    btn.classList.toggle('is-active', state.readerSpeed !== 1);
    if (state.readerIsSpeaking) startReaderSpeech();
  });
  $('btnReaderSpeak').addEventListener('click', () => {
    if (state.readerIsSpeaking) stopReaderSpeech();
    else startReaderSpeech();
  });

  // Bookmark controls (reader + library delegation)
  $('btnReaderBookmark').addEventListener('click', toggleCurrentPageBookmark);
  $('btnReaderBookmarksList').addEventListener('click', () => {
    const panel = $('readerBookmarksPanel');
    const willOpen = panel.classList.contains('reader-bookmarks--hidden');
    panel.classList.toggle('reader-bookmarks--hidden', !willOpen);
    if (willOpen) renderReaderBookmarksPanel();
  });
  $('btnCloseBookmarksPanel').addEventListener('click', () => {
    state.editingBookmarkId = null;
    $('readerBookmarksPanel').classList.add('reader-bookmarks--hidden');
  });

  function handleBookmarkContainerClick(e, inReader) {
    const jumpBtn = e.target.closest('[data-bm-jump]');
    const editBtn = e.target.closest('[data-bm-edit]');
    const delBtn = e.target.closest('[data-bm-del]');

    if (jumpBtn) {
      const bm = loadBookmarks().find(item => item.id === jumpBtn.dataset.bmJump);
      if (!bm) return;
      if (inReader) {
        const target = Math.max(0, Math.min(bm.page, state.readerPages.length - 1));
        const dir = target > state.readerPageIdx ? 'next' : (target < state.readerPageIdx ? 'prev' : null);
        state.readerPageIdx = target;
        $('readerBookmarksPanel').classList.add('reader-bookmarks--hidden');
        renderReaderPage(dir, { scrollRatio: 0 });
        keepReaderStageInView();
      } else {
        openBook(bm.bookId, bm.page);
      }
    } else if (editBtn) {
      const id = editBtn.dataset.bmEdit;
      state.editingBookmarkId = state.editingBookmarkId === id ? null : id;
      if (inReader) renderReaderBookmarksPanel();
      else renderLibraryBookmarks();
    } else if (delBtn) {
      deleteBookmark(delBtn.dataset.bmDel);
    }
  }

  $('readerBookmarksItems').addEventListener('click', (e) => handleBookmarkContainerClick(e, true));
  $('libraryBookmarksList').addEventListener('click', (e) => handleBookmarkContainerClick(e, false));

  $('readerPage').addEventListener('click', (e) => {
    const imgEl = e.target.closest('.reader-img');
    if (imgEl) {
      const cap = imgEl.closest('.reader-figure')?.querySelector('.reader-figcaption')?.textContent || '';
      openLightbox(imgEl.src, cap);
      return;
    }
    const wordEl = e.target.closest('.reader-word');
    if (wordEl) lookupReaderWord(wordEl.dataset.word, wordEl);
  });

  $('btnCloseLightbox').addEventListener('click', closeLightbox);
  $('readerLightbox').addEventListener('click', (e) => {
    if (e.target === $('readerLightbox')) closeLightbox();
  });

  // Keyboard shortcuts inside reader
  document.addEventListener('keydown', (e) => {
    if (state.view !== 'reader') return;
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    if (e.key === 'Escape') {
      if (!$('readerLightbox').classList.contains('reader-lightbox--hidden')) {
        closeLightbox();
      } else if (!$('readerLookup').classList.contains('reader-lookup--hidden')) {
        closeReaderLookup();
      } else if (!$('readerBookmarksPanel').classList.contains('reader-bookmarks--hidden')) {
        state.editingBookmarkId = null;
        $('readerBookmarksPanel').classList.add('reader-bookmarks--hidden');
      }
      return;
    }
    if (!$('readerLightbox').classList.contains('reader-lightbox--hidden')) return;
    if (e.key === 'ArrowRight') goReaderPage('next');
    else if (e.key === 'ArrowLeft') goReaderPage('prev');
  });

  $('btnCloseLookup').addEventListener('click', closeReaderLookup);
  $('readerLookupContent').addEventListener('click', (e) => {
    const playBtn = e.target.closest('[data-role="reader-play"]');
    const addBtn = e.target.closest('[data-role="reader-add-review"]');
    const chipBtn = e.target.closest('[data-reader-chip]');
    if (playBtn) {
      playDictAudio(playBtn.dataset.audio, playBtn.dataset.word);
    } else if (addBtn) {
      const word = addBtn.dataset.word;
      const ipa = addBtn.dataset.ipa;
      const firstDef = $('readerLookupContent').querySelector('.dict-def')?.textContent || '';
      addOrUpdateReviewItem(`dict:${word}`, { text: word, ipa: ipa ? `[${ipa.replace(/\//g, '')}]` : '', ru: firstDef }, true);
      bumpStreak();
      renderStats();
      toast(`«${word}» добавлено в колоду повторения`);
    } else if (chipBtn) {
      lookupReaderWord(chipBtn.dataset.readerChip, null);
    }
  });

  $('tabSpeaking').addEventListener('click', () => switchTab('speaking'));
  $('tabGrammar').addEventListener('click', () => switchTab('grammar'));
  $('tabRules').addEventListener('click', () => switchTab('rules'));
  $('tabReview').addEventListener('click', () => switchTab('review'));
  $('tabReading').addEventListener('click', () => switchTab('reading'));
  $('tabDictionary').addEventListener('click', () => switchTab('dictionary'));

  function switchTab(name) {
    const tabs = {
      speaking: $('tabSpeaking'),
      grammar: $('tabGrammar'),
      rules: $('tabRules'),
      review: $('tabReview'),
      reading: $('tabReading'),
      dictionary: $('tabDictionary'),
    };
    const panes = {
      speaking: $('paneSpeaking'),
      grammar: $('paneGrammar'),
      rules: $('paneRules'),
      review: $('paneReview'),
      reading: $('paneReading'),
      dictionary: $('paneDictionary'),
    };
    Object.keys(tabs).forEach(key => {
      tabs[key].classList.toggle('is-active', key === name);
      tabs[key].setAttribute('aria-selected', key === name);
      panes[key].classList.toggle('mode-pane--hidden', key !== name);
    });
    if (name === 'rules') renderRules();
    if (name === 'review') renderReviewDashboard();
    if (name === 'reading') renderBooks();
  }

  // voices sometimes load async
  if ('speechSynthesis' in window) {
    window.speechSynthesis.onvoiceschanged = populateVoiceSelect;
  }

  // ---------- init ----------
  applyAppTheme(state.appTheme);
  populateVoiceSelect();
  renderDashboard();
  renderStats();
  initCustomBooks();
})();