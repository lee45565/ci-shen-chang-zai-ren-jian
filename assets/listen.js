(() => {
  'use strict';
  const panel = document.querySelector('#listen-dialog');
  const content = document.querySelector('#chapter-content');
  if (!panel || !content) return;
  const status = document.querySelector('#listen-status');
  const toggles = [...document.querySelectorAll('[data-listen-toggle]')];
  const stops = [...document.querySelectorAll('[data-listen-stop]')];
  const bar = document.querySelector('#listen-bar');
  const locationLabel = document.querySelector('#listen-location');
  const rateInput = document.querySelector('#listen-rate');
  const voiceInput = document.querySelector('#listen-voice');
  const followInput = document.querySelector('#listen-follow');
  const paragraphs = [...content.querySelectorAll('p')];
  let recording = null;
  try {
    const data = JSON.parse(document.querySelector('#chapter-audio')?.textContent || 'null');
    if (data?.voice === 'suixing' && data.starts?.length === paragraphs.length && data.starts.every((v, i, a) => Number.isFinite(v) && v >= 0 && (!i || v > a[i - 1])) && Number.isFinite(data.duration) && data.duration > data.starts.at(-1) && (/^\.\.\/assets\/audio\/v\d+-c\d+-[a-f0-9]{12}\.(?:mp3|webm)$/.test(data.src) || /^https:[/][/]raw[.]githubusercontent[.]com[/]lee45565[/]ci-shen-chang-zai-ren-jian[/]audio-v07[/]v(?:0[789]|10)-c[0-9]{3}-[a-f0-9]{12}[.]mp3$/.test(data.src))) recording = data;
  } catch { /* 尚未制作音频的新章仍可选择设备声音。 */ }
  let audio = recording && typeof window.Audio === 'function' ? new window.Audio() : null;
  const formatUnavailable = !!(audio && recording.format === 'webm' && typeof audio.canPlayType === 'function' && !audio.canPlayType(recording.mime || 'audio/webm; codecs=opus'));
  if (formatUnavailable) audio = null;
  if (!audio) recording = null;
  let audioReady = !recording || !['blob', 'cache'].includes(recording.transport);
  let preparing = null;
  const voiceNote = document.querySelector('#listen-voice-note');
  const deviceVoiceNote = formatUnavailable ? '当前浏览器不支持此音频格式，暂用设备声音；更新系统浏览器后可使用随性女声。' : '本章暂无录音，当前使用设备声音';
  if (voiceNote) voiceNote.textContent = recording ? '随性女声 · 本章连续播放' : deviceVoiceNote;
  const chunks = [];
  // 保留所有文字；长段落按短句切分，避免一次提交整章给设备语音引擎。
  paragraphs.forEach((p, paragraph) => {
    const sentences = p.textContent.match(/[^。！？\n]+[。！？\n]*|[。！？\n]+/gu) || [];
    for (const sentence of sentences) {
      const chars = Array.from(sentence);
      for (let offset = 0; offset < chars.length; offset += 60) {
        const text = chars.slice(offset, offset + 60).join('');
        if (text.trim()) chunks.push({ text, paragraph });
      }
    }
  });
  const read = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) || fallback; } catch { return fallback; } };
  const write = (key, data) => { try { localStorage.setItem(key, JSON.stringify(data)); } catch { /* 无存储权限时仍可朗读。 */ } };
  const prefsKey = 'longday:listen:settings:v1';
  const progressKey = 'longday:listen:progress:v1';
  const chapterId = document.body.dataset.chapterId;
  // 控件文字不参与指纹，保留升级前的听书进度，也不把按钮读进正文。
  const chapterText = paragraphs.map(p => p.textContent).join('\n');
  const signature = `${chapterText.length}:${chapterText.slice(0, 32)}:${chapterText.slice(-32)}`;
  const savedPrefs = read(prefsKey, {});
  let selectedVoice = typeof savedPrefs.voice === 'string' ? savedPrefs.voice : '';
  rateInput.value = ['0.75', '1', '1.25', '1.5', '1.75', '2'].includes(String(savedPrefs.rate)) ? String(savedPrefs.rate) : '1';
  followInput.checked = savedPrefs.follow === true;
  const positions = read(progressKey, {});
  const saved = positions?.[chapterId];
  const resumeButton = document.querySelector('[data-listen-resume]');
  let index = saved?.signature === signature && Number.isInteger(saved.index) ? Math.max(0, Math.min(chunks.length - 1, saved.index)) : 0;
  // 重做音频会改变时长：相同版本保留秒级位置，升级时迁移到原段落。
  const sameRecording = recording && (!recording.revision || saved?.audioRevision === recording.revision || (recording.timelineRevision && (saved?.audioRevision === recording.timelineRevision || saved?.timelineRevision === recording.timelineRevision)));
  let audioPosition = recording ? (sameRecording && saved?.signature === signature && Number.isFinite(saved.seconds) ? Math.max(0, Math.min(recording.duration - .1, saved.seconds)) : recording.starts[chunks[index]?.paragraph || 0]) : 0;
  let pendingSeek = null;
  let state = 'idle';
  let generation = 0;
  let utterance = null;
  let queue = [];
  let collapsed = false;
  let choiceOpenedAt = 0;
  let startTimer = null;
  let voices = [];
  let highlighted = null;
  const supported = !!audio || ('speechSynthesis' in window && 'SpeechSynthesisUtterance' in window);
  const synth = window.speechSynthesis || null;
  function save() {
    const data = read(progressKey, {});
    const entries = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
    entries[chapterId] = { index, signature, ...(recording ? { seconds: audioPosition, voice: recording.voice, audioRevision: recording.revision, timelineRevision: recording.timelineRevision } : {}), at: Date.now() };
    write(progressKey, Object.fromEntries(Object.entries(entries).filter(([key]) => /^(?:r3-)?v\d{2,}-c\d{3,}$/.test(key)).sort((a, b) => (Number(b[1]?.at) || 0) - (Number(a[1]?.at) || 0)).slice(0, 80)));
  }
  function savePrefs() { write(prefsKey, { rate: rateInput.value, voice: selectedVoice, follow: followInput.checked }); }
  function currentParagraph() {
    if (!recording) return chunks[index]?.paragraph || 0;
    let low = 0, high = recording.starts.length - 1;
    while (low < high) { const mid = Math.ceil((low + high) / 2); if (recording.starts[mid] <= audioPosition) low = mid; else high = mid - 1; }
    return low;
  }
  function render(message) {
    const active = state === 'playing' || state === 'starting';
    toggles.forEach(button => { button.textContent = active ? '暂停' : state === 'ended' ? '再听一遍' : state === 'idle' && index === 0 ? '朗读本章' : '继续朗读'; button.disabled = !supported || !chunks.length; });
    stops.forEach(button => { button.disabled = !supported || !['playing', 'starting', 'paused', 'error'].includes(state); });
    document.querySelector('[data-listen-prev]').disabled = !supported || currentParagraph() === 0;
    document.querySelector('[data-listen-next]').disabled = !supported || currentParagraph() >= paragraphs.length - 1;
    locationLabel.textContent = `第 ${currentParagraph() + 1} / ${paragraphs.length} 段`;
    bar.hidden = !['playing', 'starting', 'paused', 'error'].includes(state);
    document.body.classList.toggle('has-listen-bar', !bar.hidden);
    bar.classList.toggle('is-collapsed', collapsed);
    bar.classList.toggle('has-error', state === 'error');
    document.body.classList.toggle('listen-collapsed', !bar.hidden && collapsed);
    document.querySelector('[data-listen-collapse]').textContent = collapsed ? '展开' : '收起';
    if (message) status.textContent = message;
  }
  function highlight() {
    highlighted?.classList.remove('is-speaking');
    highlighted = paragraphs[currentParagraph()];
    highlighted?.classList.add('is-speaking');
    if (followInput.checked) highlighted?.scrollIntoView({ block: 'center', behavior: 'instant' });
  }
  function cancel() {
    // 先换代，再取消；某些引擎会同步触发旧语句的 end/error。
    generation++;
    clearTimeout(startTimer);
    synth?.cancel();
    audio?.pause();
    utterance = null;
    queue = [];
  }
  function pause(message = '已暂停，继续时从当前短句开始。') {
    if (recording && message === '已暂停，继续时从当前短句开始。') message = '已暂停，听书位置已保存。';
    if (audio && pendingSeek === null && audio.readyState >= 1) audioPosition = audio.currentTime;
    cancel(); state = 'paused'; save(); render(message);
  }
  function speak() {
    if (!supported || !chunks.length) return;
    if (audio) {
      if (!audioReady) { render('请先打开听书选项，等待本章音频准备完成。'); return; }
      const token = generation;
      state = 'starting';
      render('正在加载随性女声…');
      if (audio.error) audio.load();
      audio.defaultPlaybackRate = Number(rateInput.value);
      audio.playbackRate = Number(rateInput.value);
      pendingSeek = audioPosition;
      if (audio.readyState >= 1) { audio.currentTime = pendingSeek; pendingSeek = null; }
      // play 直接发生在确认/继续的用户手势内，避免等待请求后失去手机播放权限。
      try {
        const result = audio.play();
        result?.catch(() => { if (token !== generation) return; state = 'error'; save(); render('播放未启动，请点继续重试，或使用系统浏览器打开。'); });
      } catch { state = 'error'; render('音频启动失败，请点继续重试。'); }
      return;
    }
    const token = generation;
    const chosen = voices.find(voice => voice.voiceURI === selectedVoice);
    const naturalFemale = voices.find(voice => /^zh/i.test(voice.lang) && /Xiaoxiao|Xiaoyi|Xiaomo|晓晓|晓伊|晓墨/i.test(voice.name) && /Online|Natural|Neural|自然/i.test(voice.name));
    const fallback = naturalFemale || voices.find(voice => /^zh[-_]CN$/i.test(voice.lang) && voice.localService) || voices.find(voice => /^zh[-_]CN$/i.test(voice.lang)) || voices.find(voice => /^zh/i.test(voice.lang));
    state = 'starting'; render('正在启动连续朗读…');
    // 在用户的同一次播放操作中提交后续全部语句，让引擎自己连续排播。
    // 不再等每段 end 事件后临时发起下一次 speak；整个队列保持强引用。
    queue = chunks.slice(index).map((chunk, offset) => {
      const pieceIndex = index + offset;
      const piece = new window.SpeechSynthesisUtterance(chunk.text);
      let started = false;
      piece.lang = 'zh-CN'; piece.rate = Number(rateInput.value);
      if (chosen || fallback) { piece.voice = chosen || fallback; piece.lang = piece.voice.lang; }
      const isCurrent = () => token === generation;
      piece.onstart = () => {
        if (!isCurrent()) return;
        started = true;
        clearTimeout(startTimer); utterance = piece; index = pieceIndex; state = 'playing';
        if (highlighted !== paragraphs[currentParagraph()]) highlight();
        save(); render(`正在朗读第 ${currentParagraph() + 1} 段，后续自动接着读。`);
      };
      piece.onend = () => {
        if (!isCurrent() || !started) return;
        clearTimeout(startTimer);
        if (pieceIndex + 1 < chunks.length) { index = Math.max(index, pieceIndex + 1); save(); }
        else { state = 'ended'; index = 0; queue = []; utterance = null; save(); highlighted?.classList.remove('is-speaking'); render('本章已听完。'); }
      };
      piece.onerror = event => {
        if (!isCurrent()) return;
        cancel(); state = 'error'; save();
        const messages = { 'not-allowed': '浏览器暂未允许继续朗读，请点“继续朗读”或换系统浏览器。', 'voice-unavailable': '所选声音不可用，请换一个声音重试。', 'language-unavailable': '设备缺少中文声音，请添加中文声音后重试。', network: '该声音需要联网，请检查网络或换用设备声音。' };
        render(messages[event.error] || '声音引擎中断，进度已保留。可继续或切换声音重试。');
      };
      return piece;
    });
    startTimer = setTimeout(() => { if (token === generation && state === 'starting') { cancel(); state = 'error'; render('声音没有启动。请检查媒体音量或切换声音后继续。'); } }, 12000);
    try { for (const piece of queue) { if (token !== generation) break; synth.speak(piece); } }
    catch { cancel(); state = 'error'; render('声音启动失败，请切换声音或使用系统浏览器重试。'); }
  }
  function play() { cancel(); speak(); }
  function startParagraph(paragraph) {
    const next = chunks.findIndex(chunk => chunk.paragraph === paragraph);
    if (!supported || next < 0) return;
    cancel(); index = next;
    if (recording) audioPosition = recording.starts[paragraph];
    save(); speak();
  }
  let selectedParagraph = null;
  let press = null;
  let pressTimer = null;
  function clearPress() { clearTimeout(pressTimer); press = null; }
  function clearTarget() { paragraphs.forEach(p => p.classList.remove('listen-target')); selectedParagraph = null; }
  function readyButtons() {
    for (const selector of ['[data-listen-confirm]', '[data-listen-start]', '[data-listen-resume]']) {
      const button = document.querySelector(selector);
      if (button) button.disabled = !audioReady;
    }
  }
  function prepareAudio() {
    if (!audio || audioReady || preparing) return;
    readyButtons();
    if (voiceNote) voiceNote.textContent = `正在准备随性女声，请稍候…首次需加载本章约 ${Math.ceil((recording.bytes || 8 * 1024 * 1024) / 1024 / 1024)} MB 音频。`;
    // 托管服务未提供 Range 响应。先取得完整音频再创建本地媒体地址，
    // 保证手机的段落定位与秒级续听；播放仍由准备完成后的确认手势触发。
    preparing = window.fetch(recording.src).then(response => {
      if (!response.ok) throw new Error('audio');
      return response.blob();
    }).then(async blob => {
      if (recording.bytes && blob.size !== recording.bytes) throw new Error('incomplete audio');
      audio.src = await preparedSource(blob);
      audio.preload = 'metadata'; audio.load();
      audioReady = true; readyButtons();
      if (voiceNote) voiceNote.textContent = '随性女声 · 本章已准备好，选择起点即可连续播放';
    }).catch(() => {
      if (voiceNote) voiceNote.textContent = '音频加载失败，请检查网络，关闭弹窗后重新打开可重试。';
    }).finally(() => { preparing = null; });
  }
  async function preparedSource(blob) {
    if (recording.transport === 'cache' && navigator.serviceWorker && window.caches) {
      try {
        const worker = new window.URL(recording.worker, window.location.href);
        if (worker.origin !== window.location.origin || worker.pathname !== '/audio-sw.js') throw new Error('worker origin');
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('worker readiness')), 12000);
          Promise.resolve(navigator.serviceWorker.register(worker.href, { scope: '/', updateViaCache: 'none' }))
            .then(() => navigator.serviceWorker.ready).then(resolve, reject).finally(() => clearTimeout(timer));
        });
        if (!navigator.serviceWorker.controller) {
          await new Promise((resolve, reject) => {
            const onControl = () => { if (navigator.serviceWorker.controller) { clearTimeout(timer); navigator.serviceWorker.removeEventListener('controllerchange', onControl); resolve(); } };
            const timer = setTimeout(() => { navigator.serviceWorker.removeEventListener('controllerchange', onControl); reject(new Error('worker activation')); }, 6000);
            navigator.serviceWorker.addEventListener('controllerchange', onControl); onControl();
          });
        }
        const url = new window.URL(recording.src, window.location.href); url.search = ''; url.hash = '';
        const cache = await window.caches.open('longday-audio-v1');
        await cache.delete(url.href);
        await cache.put(url.href, new window.Response(blob, { status: 200, headers: { 'Content-Type': 'audio/webm' } }));
        const keys = await cache.keys();
        for (const key of keys.filter(key => key.url !== url.href).slice(0, Math.max(0, keys.length - 3))) await cache.delete(key);
        return url.href;
      } catch { /* 禁用缓存或不支持 worker 时，现代浏览器仍可使用完整 Blob。 */ }
    }
    return window.URL.createObjectURL(recording.format === 'webm' ? blob.slice(0, blob.size, 'audio/webm') : blob);
  }
  function openChoice(paragraph) {
    if (!supported || !paragraphs[paragraph] || panel.open) return;
    clearPress();
    selectedParagraph = paragraph;
    paragraphs[paragraph].classList.add('listen-target');
    document.querySelector('#listen-choice-location').textContent = `第 ${paragraph + 1} 段`;
    choiceOpenedAt = Date.now();
    const text = paragraphs[paragraph].textContent;
    document.querySelector('#listen-preview').textContent = text.length > 100 ? text.slice(0, 100) + '…' : text;
    if (resumeButton) { resumeButton.hidden = index === 0 && (!recording || audioPosition <= recording.starts[0]); resumeButton.textContent = `继续上次听书 · 第 ${currentParagraph() + 1} 段`; }
    panel.showModal();
    prepareAudio();
  }
  function closeChoice() { clearPress(); if (panel.open) panel.close(); clearTarget(); }
  function paragraphFrom(target) { return paragraphs.indexOf(target?.closest?.('#chapter-content p')); }
  if (supported) {
    content.classList.add('long-press-listen');
    content.addEventListener('pointerdown', event => {
      clearPress();
      if (event.isPrimary === false || event.button !== 0 || window.getSelection?.()?.isCollapsed === false) return;
      const paragraph = paragraphFrom(event.target);
      if (paragraph < 0) return;
      press = { paragraph, x: event.clientX, y: event.clientY, id: event.pointerId, ready: false };
      pressTimer = setTimeout(() => {
        if (!press) return;
        press.ready = true;
      }, 600);
    }, { passive: true });
    content.addEventListener('pointermove', event => { if (press && (event.pointerId !== press.id || Math.hypot(event.clientX - press.x, event.clientY - press.y) > 10)) clearPress(); }, { passive: true });
    document.addEventListener('pointerup', () => { const target = press?.ready ? press.paragraph : null; clearPress(); if (target !== null) openChoice(target); });
    document.addEventListener('pointercancel', clearPress);
    window.addEventListener('scroll', clearPress, { passive: true });
    content.addEventListener('contextmenu', event => {
      const paragraph = paragraphFrom(event.target);
      if (paragraph < 0) return;
      event.preventDefault(); if (press) press.ready = true; else openChoice(paragraph);
    });
  }
  document.querySelectorAll('[data-listen-cancel]').forEach(button => button.addEventListener('click', closeChoice));
  panel.addEventListener('click', event => {
    if (event.target !== panel || Date.now() - choiceOpenedAt < 400) return;
    const r = panel.getBoundingClientRect();
    if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) closeChoice();
  });
  panel.addEventListener('cancel', clearTarget);
  document.querySelector('[data-listen-collapse]').addEventListener('click', () => { collapsed = !collapsed; render(); });
  document.querySelector('[data-listen-confirm]').addEventListener('click', () => {
    const paragraph = selectedParagraph;
    closeChoice();
    if (paragraph !== null) startParagraph(paragraph);
  });
  panel.addEventListener('close', clearTarget);
  toggles.forEach(button => button.addEventListener('click', () => { if (state === 'playing' || state === 'starting') pause(); else play(); }));
  stops.forEach(button => button.addEventListener('click', () => { cancel(); state = 'idle'; save(); highlighted?.classList.remove('is-speaking'); render('已结束朗读，听书位置已保存。'); }));
  function seekParagraph(paragraph) {
    const next = chunks.findIndex(chunk => chunk.paragraph === paragraph);
    if (next < 0) return;
    const active = state === 'playing' || state === 'starting';
    cancel(); index = next;
    if (recording) audioPosition = recording.starts[paragraph];
    state = 'paused'; save(); highlight(); render('已定位到这一段，点“继续朗读”开始。');
    if (active) speak();
  }
  document.querySelector('[data-listen-prev]').addEventListener('click', () => seekParagraph(Math.max(0, currentParagraph() - 1)));
  document.querySelector('[data-listen-next]').addEventListener('click', () => seekParagraph(Math.min(paragraphs.length - 1, currentParagraph() + 1)));
  document.querySelectorAll('[data-listen-here]').forEach(button => button.addEventListener('click', () => {
    let visible = paragraphs.findIndex(p => p.getBoundingClientRect().bottom > innerHeight * .2);
    if (visible < 0) visible = paragraphs.length - 1;
    openChoice(visible);
  }));
  document.querySelector('[data-listen-start]').addEventListener('click', () => { closeChoice(); startParagraph(0); });
  resumeButton?.addEventListener('click', () => { closeChoice(); play(); });
  function openPanel() { openChoice(currentParagraph()); }
  document.querySelectorAll('[data-open-listen]').forEach(button => button.addEventListener('click', openPanel));
  rateInput.addEventListener('change', () => { savePrefs(); if (audio) { audio.defaultPlaybackRate = Number(rateInput.value); audio.playbackRate = Number(rateInput.value); } else if (state === 'playing' || state === 'starting') play(); });
  voiceInput.addEventListener('change', () => { selectedVoice = voiceInput.value; savePrefs(); if (state === 'playing' || state === 'starting') play(); });
  followInput.addEventListener('change', savePrefs);
  function allowManualReading() { if (followInput.checked) { followInput.checked = false; savePrefs(); } }
  content.addEventListener('wheel', allowManualReading, { passive: true });
  content.addEventListener('touchmove', allowManualReading, { passive: true });
  function loadVoices() {
    if (audio) {
      voiceInput.replaceChildren(new Option('随性女声 · 当前使用', 'jianying:suixing'));
      voiceInput.value = 'jianying:suixing'; voiceInput.disabled = true;
      return;
    }
    try { voices = synth.getVoices(); } catch { voices = []; }
    const chinese = voices.filter(voice => /^zh|^cmn|^yue/i.test(voice.lang));
    voiceInput.replaceChildren(new Option('自动选择中文声音', ''));
    for (const voice of chinese) voiceInput.add(new Option(`${voice.name} · ${voice.lang}${voice.localService ? '' : ' · 在线'}`, voice.voiceURI));
    voiceInput.value = chinese.some(voice => voice.voiceURI === selectedVoice) ? selectedVoice : '';
    if (chinese.length) selectedVoice = voiceInput.value;
  }
  if (audio) {
    audio.id = 'chapter-recording';
    audio.hidden = true;
    document.body.appendChild?.(audio);
    audio.preload = 'none';
    if (audioReady) audio.src = recording.src;
    audio.preservesPitch = true;
    let lastSaved = 0;
    audio.addEventListener('loadedmetadata', () => {
      audio.playbackRate = Number(rateInput.value);
      if (pendingSeek !== null) { audio.currentTime = Math.min(pendingSeek, audio.duration || recording.duration); pendingSeek = null; }
    });
    audio.addEventListener('playing', () => {
      if (audio.paused || !['starting', 'playing'].includes(state)) return;
      state = 'playing'; highlight(); render('随性女声 · 连续播放至本章结束');
    });
    audio.addEventListener('timeupdate', () => {
      if (pendingSeek !== null || !['playing', 'starting'].includes(state)) return;
      audioPosition = audio.currentTime;
      const paragraph = currentParagraph();
      index = Math.max(0, chunks.findIndex(c => c.paragraph === paragraph));
      if (highlighted !== paragraphs[paragraph]) { highlight(); render(); }
      if (Date.now() - lastSaved > 1000) { save(); lastSaved = Date.now(); }
    });
    audio.addEventListener('pause', () => {
      if (audio.paused && !audio.ended && ['playing', 'starting'].includes(state)) { if (pendingSeek === null) audioPosition = audio.currentTime; state = 'paused'; save(); render('已暂停，听书位置已保存。'); }
    });
    audio.addEventListener('ended', () => {
      if (!audio.ended) return;
      state = 'ended'; audioPosition = recording.starts[0]; index = 0; save();
      highlighted?.classList.remove('is-speaking'); render('本章已听完。');
    });
    audio.addEventListener('error', () => { state = 'error'; save(); render('随性女声音频加载失败，请检查网络后点继续重试。'); });
    audio.addEventListener('waiting', () => { if (['starting', 'playing'].includes(state)) render('音频缓冲中，加载后继续播放…'); });
    if ('mediaSession' in navigator) {
      try {
        if (window.MediaMetadata) navigator.mediaSession.metadata = new window.MediaMetadata({ title: document.querySelector('#chapter-title')?.textContent || '小说听书', artist: '随性女声', album: '此身长在人间' });
        navigator.mediaSession.setActionHandler('play', play);
        navigator.mediaSession.setActionHandler('pause', () => pause());
        navigator.mediaSession.setActionHandler('seekbackward', () => { audioPosition = Math.max(0, audio.currentTime - 15); audio.currentTime = audioPosition; save(); });
        navigator.mediaSession.setActionHandler('seekforward', () => { audioPosition = Math.min(recording.duration - .1, audio.currentTime + 15); audio.currentTime = audioPosition; save(); });
      } catch { /* 部分手机只实现部分媒体按键，不影响页面控制。 */ }
    }
  }
  if (supported) { loadVoices(); if (!audio) synth.addEventListener('voiceschanged', loadVoices); }
  else { document.querySelectorAll('#listen-dialog button, #listen-dialog select, #listen-dialog input, [data-listen-here]').forEach(el => { el.disabled = true; }); }
  render(supported ? ((index > 0 || audioPosition > 0) ? '已保留上次听书位置，点“继续朗读”接着听。' : audio ? '随性女声已就绪，长按正文选择起点。' : deviceVoiceNote) : '当前浏览器不支持网页朗读，请换用系统浏览器；文字仍可正常阅读。');
  window.addEventListener('pagehide', () => { clearPress(); if (panel.open) closeChoice(); if (state === 'playing' || state === 'starting') pause(); else cancel(); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') { clearPress(); save(); } });
})();
