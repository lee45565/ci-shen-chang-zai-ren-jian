(() => {
  'use strict';
  const SETTINGS_KEY = 'longday:reader:settings:v1';
  const HISTORY_KEY = 'longday:reader:history:v3';
  const defaults = { theme: 'paper', fontSize: matchMedia('(max-width: 540px)').matches ? 20 : 21, lineHeight: 2, font: 'serif' };
  const read = (key, fallback) => { try { const item = JSON.parse(localStorage.getItem(key)); return item && typeof item === 'object' ? item : fallback; } catch { return fallback; } };
  const write = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; } };
  let prefs = { ...defaults, ...read(SETTINGS_KEY, {}) };
  const themes = ['paper', 'white', 'green', 'night'];
  const clamp = (n, min, max, fallback) => Number.isFinite(Number(n)) ? Math.min(max, Math.max(min, Number(n))) : fallback;
  function applyPrefs() {
    if (!themes.includes(prefs.theme)) prefs.theme = 'paper';
    prefs.fontSize = clamp(prefs.fontSize, 16, 32, defaults.fontSize);
    prefs.lineHeight = clamp(prefs.lineHeight, 1.6, 2.6, 2);
    if (!['serif', 'sans'].includes(prefs.font)) prefs.font = 'serif';
    document.documentElement.dataset.theme = prefs.theme;
    document.documentElement.style.setProperty('--font-size', `${prefs.fontSize}px`);
    document.documentElement.style.setProperty('--line-height', prefs.lineHeight);
    document.querySelectorAll('.chapter-content').forEach(el => { el.dataset.font = prefs.font; });
    document.querySelectorAll('[data-theme-choice]').forEach(el => el.setAttribute('aria-pressed', String(el.dataset.themeChoice === prefs.theme)));
    const size = document.querySelector('#font-size-output'); if (size) size.textContent = `${prefs.fontSize} px`;
    const lines = document.querySelector('#line-height-output'); if (lines) lines.textContent = `${prefs.lineHeight.toFixed(1)} 倍`;
    const font = document.querySelector('#font-family'); if (font) font.value = prefs.font;
    document.querySelectorAll('[data-font-step]').forEach(el => { const delta = Number(el.dataset.fontStep); el.disabled = delta < 0 ? prefs.fontSize <= 16 : prefs.fontSize >= 32; });
    document.querySelectorAll('[data-line-step]').forEach(el => { const delta = Number(el.dataset.lineStep); el.disabled = delta < 0 ? prefs.lineHeight <= 1.6 : prefs.lineHeight >= 2.6; });
  }
  applyPrefs();
  const dialog = document.querySelector('#reader-settings');
  document.querySelectorAll('[data-open-settings]').forEach(el => el.addEventListener('click', () => dialog?.showModal()));
  document.querySelector('[data-close-settings]')?.addEventListener('click', () => dialog.close());
  dialog?.addEventListener('click', event => { if (event.target === dialog) { const rect = dialog.getBoundingClientRect(); if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close(); } });
  function changePrefs(update) { prefs = { ...prefs, ...update }; applyPrefs(); write(SETTINGS_KEY, prefs); requestAnimationFrame(updateProgress); }
  document.querySelectorAll('[data-theme-choice]').forEach(el => el.addEventListener('click', () => changePrefs({ theme: el.dataset.themeChoice })));
  document.querySelectorAll('[data-font-step]').forEach(el => el.addEventListener('click', () => changePrefs({ fontSize: prefs.fontSize + Number(el.dataset.fontStep) })));
  document.querySelectorAll('[data-line-step]').forEach(el => el.addEventListener('click', () => changePrefs({ lineHeight: Number((prefs.lineHeight + Number(el.dataset.lineStep)).toFixed(1)) })));
  document.querySelector('#font-family')?.addEventListener('change', event => changePrefs({ font: event.target.value }));
  document.querySelector('[data-reset-settings]')?.addEventListener('click', () => changePrefs(defaults));
  document.querySelectorAll('[data-toggle-night]').forEach(el => el.addEventListener('click', () => changePrefs({ theme: prefs.theme === 'night' ? 'paper' : 'night' })));
  document.querySelector('[data-scroll-top]')?.addEventListener('click', () => window.scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' }));

  const chapter = document.querySelector('#chapter-content');
  const chapterId = document.body.dataset.chapterId;
  const history = read(HISTORY_KEY, {});
  const editionTarget = window.LONGDAY_EDITION_MAP?.[history.lastChapter];
  if (editionTarget) { history.lastChapter = editionTarget.id; history.revisionAnchor = editionTarget.anchor; history.revisionNotice = true; write(HISTORY_KEY, history); }
  const indexPrefix = document.body.dataset.page === 'chapter' ? '../' : '';
  const safeId = id => typeof id === 'string' && /^(?:r3-)?v\d{2,}-c\d{3,}$/.test(id);
  function chapterHref(id) { return `${indexPrefix}chapters/${id}.html`; }
  const resume = document.querySelector('#resume-reading');
  if (resume && safeId(history.lastChapter)) {
    const known = document.querySelector(`[data-chapter-link="${history.lastChapter}"]`);
    if (known) {
      resume.href = chapterHref(history.lastChapter) + (history.revisionAnchor ? `#${history.revisionAnchor}` : '');
      const lastTitle = known.querySelector('.chapter-title')?.textContent || '上次的位置';
      resume.textContent = '继续阅读'; resume.title = `继续阅读：${lastTitle}`; resume.hidden = false;
      known.classList.add('is-current');
      const hint = document.querySelector('#resume-hint'); if (hint) { hint.textContent = (history.revisionNotice ? '章节已重排，旧进度对应到 ' : '上次读到 ') + lastTitle; hint.hidden = false; }
    }
  }
  const search = document.querySelector('#chapter-search');
  search?.addEventListener('input', () => {
    const query = search.value.toLowerCase().replace(/\s+/g, '');
    let visible = 0;
    document.querySelectorAll('[data-chapter-item]').forEach(el => { const match = el.dataset.search.toLowerCase().replace(/\s+/g, '').includes(query); el.hidden = !match; if (match) visible++; });
    document.querySelectorAll('.volume-section').forEach(section => { section.hidden = !section.querySelector('[data-chapter-item]:not([hidden])'); });
    const empty = document.querySelector('#empty-search'); if (empty) empty.hidden = visible > 0;
  });
  if (!chapter || !chapterId) return;
  let initialized = false;
  let queued = false;
  let saveTimer = null;
  let noticeTimer = null;
  let restoreGeneration = 0;
  let userInterrupted = false;
  const oldPosition = history.positions && typeof history.positions === 'object' ? history.positions[chapterId] : null;
  const paragraphs = [...chapter.querySelectorAll('p')];
  const notice = document.querySelector('#resume-notice');
  const noticeText = document.querySelector('#resume-message');
  const restart = document.querySelector('[data-read-from-start]');
  try { window.history.scrollRestoration = 'manual'; } catch { /* 不支持时仍按段落恢复。 */ }
  function showNotice(message, canRestart = false) {
    if (!notice) return;
    noticeText.textContent = message;
    restart.hidden = !canRestart;
    notice.hidden = false;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => { notice.hidden = true; }, 7000);
  }
  document.querySelector('[data-dismiss-resume]')?.addEventListener('click', () => { notice.hidden = true; });
  restart?.addEventListener('click', () => { restoreGeneration++; initialized = true; window.scrollTo({ top: 0, behavior: 'instant' }); notice.hidden = true; savePosition(); updateProgress(); });
  function progress() {
    const start = chapter.getBoundingClientRect().top + window.scrollY;
    const end = start + chapter.offsetHeight - window.innerHeight * .6;
    return Math.max(0, Math.min(1, (window.scrollY - start + window.innerHeight * .15) / Math.max(1, end - start)));
  }
  function savePosition() {
    if (!initialized) return;
    const current = read(HISTORY_KEY, {});
    const positions = current.positions && typeof current.positions === 'object' ? current.positions : {};
    const line = window.innerHeight * .22;
    let paragraph = paragraphs.findIndex(p => p.getBoundingClientRect().bottom > line);
    if (paragraph < 0) paragraph = Math.max(0, paragraphs.length - 1);
    const rect = paragraphs[paragraph]?.getBoundingClientRect();
    const offset = rect ? clamp((line - rect.top) / Math.max(1, rect.height), 0, 1, 0) : 0;
    positions[chapterId] = { paragraph, offset, progress: progress(), scrollY: window.scrollY, beforeContent: chapter.getBoundingClientRect().top > line, at: Date.now() };
    const recent = Object.entries(positions).filter(([key]) => safeId(key)).sort((a, b) => (Number(b[1]?.at) || 0) - (Number(a[1]?.at) || 0)).slice(0, 1000);
    if (!write(HISTORY_KEY, { lastChapter: chapterId, positions: Object.fromEntries(recent) })) showNotice('当前浏览器未允许保存记录，阅读位置暂时无法保留。');
  }
  function updateProgress() {
    if (!chapter) return;
    const amount = progress();
    const fill = document.querySelector('#reading-progress-fill'); if (fill) fill.style.width = `${amount * 100}%`;
    const percent = document.querySelector('#reading-percent'); if (percent) percent.textContent = `${Math.round(amount * 100)}%`;
  }
  function restorePosition(position) {
    // 包括章首附近和返回导航；兼容旧段落记录，并按新字号重算段内位置。
    if (position && !location.hash && !userInterrupted && paragraphs.length) {
      const idx = Math.floor(clamp(position.paragraph, 0, paragraphs.length - 1, 0));
      const atBeginning = position.beforeContent === true || (position.beforeContent == null && idx === 0 && !Number(position.progress));
      if (atBeginning) window.scrollTo(0, clamp(position.scrollY, 0, Number.MAX_SAFE_INTEGER, 0));
      else {
        const rect = paragraphs[idx].getBoundingClientRect();
        const target = rect.top + window.scrollY + clamp(position.offset, 0, 1, 0) * rect.height - window.innerHeight * .22;
        window.scrollTo(0, Math.max(0, target));
        showNotice('已回到这章上次阅读的位置', true);
      }
    }
    initialized = true; updateProgress(); savePosition();
  }
  function scheduleRestore(position) {
    initialized = false; userInterrupted = false;
    const token = ++restoreGeneration;
    Promise.resolve(document.fonts?.ready).catch(() => {}).then(() => requestAnimationFrame(() => requestAnimationFrame(() => { if (token === restoreGeneration) restorePosition(position); })));
  }
  scheduleRestore(oldPosition);
  for (const name of ['pointerdown', 'touchstart', 'wheel']) window.addEventListener(name, () => { if (!initialized) userInterrupted = true; }, { passive: true });
  window.addEventListener('pageshow', event => { if (event.persisted) { const latest = read(HISTORY_KEY, {}); scheduleRestore(latest.positions?.[chapterId]); } });
  window.addEventListener('scroll', () => {
    if (queued) return;
    queued = true; requestAnimationFrame(() => { updateProgress(); queued = false; });
    clearTimeout(saveTimer); saveTimer = setTimeout(savePosition, 250);
  }, { passive: true });
  window.addEventListener('resize', updateProgress);
  window.addEventListener('pagehide', savePosition);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') savePosition(); });
  document.addEventListener('keydown', event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || document.querySelector('dialog[open]') || /INPUT|TEXTAREA|SELECT/.test(event.target.tagName) || event.target.isContentEditable) return;
    const selector = event.key === 'ArrowLeft' ? '[data-prev-chapter]' : event.key === 'ArrowRight' ? '[data-next-chapter]' : null;
    if (selector) { const link = document.querySelector(selector); if (link) { event.preventDefault(); savePosition(); location.assign(link.href); } }
  });
})();
