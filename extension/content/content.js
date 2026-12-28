(() => {
  'use strict';

  const dom = globalThis.WhatsAppDom;
  const t = (key, ...args) => chrome.i18n.getMessage(key, args) || key;
  const names = new Intl.DisplayNames([chrome.i18n.getUILanguage()], { type: 'language' });

  const MAX_PARALLEL = 3;
  const CONTEXT_MESSAGES = 5;
  const ADD_LANGUAGE = 'add';
  // Errors about one message. Any other error would hit every message, so it
  // pauses automatic translation instead of failing again and again.
  const MESSAGE_ERRORS = new Set(['refused', 'empty', 'too_long']);

  let state = null;
  let chat = '';
  let bar = null;
  let barSignature = '';
  let group = false; // whether the open chat looks like a group
  // `about` says when it goes away: with the 'draft', or when the draft is no
  // longer 'approved'. { text, label?, hint?, about?, original?, copy?, error?, settings?, resume? }
  let notice = null;
  let draft = null; // { original, translated } while the box holds our translation
  let translating = null; // identifies the translation of the draft under way
  let approved = null; // a draft that may be sent as it is
  let typed = { text: '', lang: null }; // the current draft and its language
  let contact = { seen: '', lang: null, ready: null }; // the language the contact writes in
  let autoPaused = false;
  let waiting = ''; // the chat in which Enter was pressed before it had loaded
  let autoSend = true; // the last known choice, for while a chat is loading

  // ------------------------------------------------------------- background

  async function send(message) {
    try {
      const reply = await chrome.runtime.sendMessage(message);
      return reply ?? { ok: false, code: 'unknown' };
    } catch {
      if (!isAlive()) shutDown();
      return { ok: false, code: 'reload' };
    }
  }

  // After an update of the extension, this copy of the script lives on in open
  // tabs but can reach nothing. It must get out of the way, or it would keep
  // holding back messages it can no longer translate.
  const RELOAD = t('err_reload');
  const isAlive = () => Boolean(chrome.runtime?.id);
  let stopped = false;
  function shutDown() {
    if (stopped) return;
    stopped = true;
    observer.disconnect();
    resizes.disconnect();
    watcher.disconnect();
    document.removeEventListener('keydown', onKeyDown, true);
    document.removeEventListener('click', onClick, true);
    for (const node of document.querySelectorAll('.lb-msg:not([data-status="done"])')) node.remove();
    if (!bar?.isConnected) return;
    const row = el('div', 'lb-row');
    row.append(el('span', 'lb-notice', RELOAD));
    bar.replaceChildren(row);
  }

  const errorText = ({ code, detail }) => {
    const text = chrome.i18n.getMessage(`err_${code}`) || t('err_unknown');
    return detail && ['bad_request', 'not_found', 'unknown'].includes(code) ? `${text} (${detail})` : text;
  };

  const needsSettings = (code) =>
    ['no_consent', 'not_configured', 'no_permission', 'auth', 'quota', 'not_found', 'bad_request'].includes(code);

  async function loadState() {
    const asked = chat;
    const reply = await send({ type: 'getState', chat: asked });
    if (asked !== chat) return; // the user has moved to another chat
    if (!reply.ok) {
      if (stopped) return;
      notice = { text: errorText(reply), error: true };
      state = null;
      autoSend = false;
    } else {
      const before = state;
      state = reply.value;
      autoSend = state.ready && state.autoSend;
      if (before && (before.engine !== state.engine || before.myLang !== state.myLang)) entries.clear();
      resumeAuto();
    }
    sync();
    if (waiting && waiting === chat && mustTranslateFirst()) translateDraft(true);
    waiting = '';
  }

  // --------------------------------------------------------------- language

  const base = (code) => {
    const lang = code.toLowerCase().split('-')[0];
    return { iw: 'he', no: 'nb', fil: 'tl' }[lang] ?? lang;
  };

  const withoutLinks = (text) => text.replace(/https?:\/\/\S+/g, ' ');
  const hasWords = (text) => /\p{L}/u.test(withoutLinks(text));

  // Chrome's detector gives up on most short texts. For many languages the
  // script settles it, as long as no letter points to a neighbouring language.
  const BY_SCRIPT = [
    [/[\u3040-\u30ff]/, 'ja'],
    [/\p{Script=Hangul}/u, 'ko'],
    [/\p{Script=Han}/u, 'zh'],
    [/\p{Script=Arabic}/u, 'ar', /[پچژگکیےٹڈڑں]/],
    [/\p{Script=Cyrillic}/u, 'ru', /[іїєґўјљњћђџѓќѕ]/i],
    [/\p{Script=Hebrew}/u, 'he'],
    [/\p{Script=Greek}/u, 'el'],
    [/\p{Script=Thai}/u, 'th'],
    [/\p{Script=Devanagari}/u, 'hi'],
    [/\p{Script=Bengali}/u, 'bn'],
  ];
  const ENOUGH_LETTERS = 30;

  // Returns a base language such as "es", or null if it is not clear.
  async function detect(input) {
    const text = withoutLinks(input);
    const { isReliable, languages } = await chrome.i18n.detectLanguage(text);
    const [first] = languages;
    if (isReliable && first) return base(first.language);
    const letters = text.match(/\p{L}/gu)?.length ?? 0;
    if (/\p{Script=Latin}{3}/u.test(text)) {
      return letters >= ENOUGH_LETTERS && first?.percentage >= 60 ? base(first.language) : null;
    }
    const [, lang = null, unless] = BY_SCRIPT.find(([script]) => script.test(text)) ?? [];
    return unless?.test(text) ? null : lang;
  }

  // Language detection is shaky for short texts, the script is not: without a
  // single Chinese character, for example, a text cannot be Chinese.
  const SCRIPTS = {
    zh: 'Han', ja: 'Han}\\p{Script=Hiragana}\\p{Script=Katakana', ko: 'Hangul', ru: 'Cyrillic', uk: 'Cyrillic',
    ar: 'Arabic', fa: 'Arabic', ur: 'Arabic', he: 'Hebrew', el: 'Greek', hi: 'Devanagari', bn: 'Bengali', th: 'Thai',
  };
  const couldBe = (lang, text) => new RegExp(`[\\p{Script=${SCRIPTS[lang] ?? 'Latin'}}]`, 'u').test(text);

  // Resolves once `contact` is up to date.
  function updateContact(received) {
    const text = received.slice(-10).map(dom.messageText).join('\n');
    const seen = `${chat}\n${text}`;
    if (seen !== contact.seen) {
      const next = { seen, lang: null };
      contact = next;
      next.ready = detect(text).catch(() => null).then((lang) => { next.lang = lang; });
    }
    return contact.ready;
  }

  async function updateTyped(text) {
    if (text === typed.text) return;
    const next = { text, lang: undefined }; // not known yet
    typed = next;
    next.lang = await detect(text).catch(() => null);
  }

  // The language to write to this chat in. null: unknown. NONE: the contact
  // uses the user's own language, so there is nothing to translate.
  const NONE = Symbol('none');
  function sendTarget() {
    const own = base(state.myLang);
    if (state.chat.lang) return base(state.chat.lang) === own ? NONE : state.chat.lang;
    if (contact.lang === own) return NONE;
    if (state.defaultLang) return base(state.defaultLang) === own ? NONE : state.defaultLang;
    return state.languages.find((code) => base(code) === contact.lang) ?? null;
  }

  // --------------------------------------------------------------- messages

  // Kept apart from the page because WhatsApp removes and rebuilds messages
  // while scrolling. status: checking | skip | idle | loading | done | error
  const entries = new Map();
  const entryOf = new WeakMap();
  const onScreen = new Set();
  const queue = [];
  let active = 0;

  const incomingEnabled = () => Boolean(state?.ready && (state.chat.group || !group));

  const watcher = new IntersectionObserver((changes) => {
    for (const { target, isIntersecting } of changes) {
      if (isIntersecting) onScreen.add(target);
      else onScreen.delete(target);
    }
    translateVisible();
  });

  function el(tag, className, text, onClick) {
    const node = document.createElement(tag);
    node.className = className;
    if (text) node.textContent = text;
    if (onClick) {
      node.type = 'button';
      node.addEventListener('click', (e) => {
        e.stopPropagation();
        onClick();
      });
    }
    return node;
  }

  const ICONS = {
    translate: 'M2.5 5h9M7 3v2M9.8 5c-.7 3.2-3 5.8-6.3 7.3M4.6 7.5c1 2 2.8 3.6 5 4.5M10 17.5 13.75 9l3.75 8.5M11.3 14.7h4.9',
    undo: 'M7 4.5 3.5 8 7 11.5M4 8h7.75a4.25 4.25 0 0 1 0 8.5H8',
    chevron: 'm6 8 4 4 4-4',
    close: 'm5.5 5.5 9 9m0-9-9 9',
  };

  function icon(name) {
    const SVG = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(SVG, 'svg');
    const path = document.createElementNS(SVG, 'path');
    svg.setAttribute('viewBox', '0 0 20 20');
    svg.setAttribute('class', 'lb-icon');
    svg.setAttribute('aria-hidden', 'true');
    path.setAttribute('d', ICONS[name]);
    svg.append(path);
    return svg;
  }

  function iconButton(className, name, text, onClick) {
    const button = el('button', className, '', onClick);
    button.append(icon(name));
    if (text) button.append(el('span', 'lb-caption', text));
    return button;
  }

  function render(entry) {
    const { node, status } = entry;
    if (!node || entryOf.get(node) !== entry) return;
    node.dataset.status = status;
    if (status === 'done') {
      const text = el('div', 'lb-text', entry.translation);
      text.dir = 'auto';
      node.replaceChildren(text);
    } else if (status === 'loading') {
      node.replaceChildren(el('span', 'lb-hint', t('translating')));
    } else if (status === 'error') {
      node.replaceChildren(
        el('span', 'lb-error', errorText(entry.error)),
        el('button', 'lb-link', t('retry'), () => translateEntry(entry)),
      );
    } else if (status === 'idle') {
      node.replaceChildren(iconButton('lb-chip', 'translate', t('translate'), () => translateEntry(entry)));
    } else {
      node.replaceChildren();
    }
  }

  function setStatus(entry, status, extra) {
    Object.assign(entry, { status }, extra);
    dom.keepAtEnd(() => render(entry));
  }

  function contextFor(message) {
    if (!state.useContext) return [];
    const all = dom.messages();
    const end = message ? all.indexOf(message) : all.length;
    return all.slice(Math.max(0, end - CONTEXT_MESSAGES), Math.max(0, end)).map(dom.messageText).filter(Boolean);
  }

  async function translateEntry(entry) {
    setStatus(entry, 'loading');
    const reply = await send({
      type: 'translate',
      text: entry.text,
      targetLang: state.myLang,
      context: contextFor(entry.node?.parentElement),
    });
    if (!reply.ok) {
      setStatus(entry, 'error', { error: reply });
      return reply;
    }
    if (reply.value === entry.text) setStatus(entry, 'skip');
    else setStatus(entry, 'done', { translation: reply.value });
    return reply;
  }

  function translateVisible() {
    if (!state?.auto || autoPaused || !incomingEnabled()) return;
    for (const node of onScreen) {
      const entry = entryOf.get(node);
      if (!node.isConnected) onScreen.delete(node);
      else if (entry?.status === 'idle' && !queue.includes(entry)) queue.push(entry);
    }
    while (active < MAX_PARALLEL && queue.length) {
      const entry = queue.pop(); // newest message first
      if (entry.status !== 'idle' || !onScreen.has(entry.node) || entryOf.get(entry.node) !== entry) continue;
      active += 1;
      translateEntry(entry).then((reply) => {
        active -= 1;
        if (!reply.ok && !MESSAGE_ERRORS.has(reply.code) && !autoPaused) {
          autoPaused = true;
          queue.length = 0;
          notice = {
            text: t('autoPaused', errorText(reply)), error: true, resume: true, settings: needsSettings(reply.code),
          };
          renderBar();
        }
        translateVisible();
      });
    }
  }

  function resumeAuto() {
    autoPaused = false;
    if (notice?.resume) notice = null;
    for (const entry of entries.values()) if (entry.status === 'error') setStatus(entry, 'idle');
  }

  // Returns the entry if the message is new and its language is to be checked.
  function decorate(message, enabled) {
    let node = message.querySelector(':scope > .lb-msg');
    const text = enabled ? dom.messageText(message) : '';
    if (!text || !hasWords(text)) {
      if (node) {
        watcher.unobserve(node);
        onScreen.delete(node);
        node.remove();
      }
      return null;
    }

    const id = `${dom.messageId(message)}\n${text}`; // editing a message makes a new entry
    const known = entries.get(id);
    const entry = known ?? { text, status: 'checking', node: null };
    if (!known) entries.set(id, entry);
    if (node && entryOf.get(node) === entry) return null;
    if (!node) {
      node = el('div', 'lb-msg');
      message.append(node);
      watcher.observe(node);
    }
    entryOf.set(node, entry);
    entry.node = node;
    render(entry);
    return known ? null : entry;
  }

  // All at once, so that a long chat is laid out again only once.
  async function checkLanguages(fresh) {
    if (!fresh.length) return;
    const own = base(state.myLang);
    const langs = await Promise.all(fresh.map((entry) => detect(entry.text).catch(() => null)));
    dom.keepAtEnd(() => fresh.forEach((entry, i) => {
      entry.status = langs[i] === own ? 'skip' : 'idle';
      render(entry);
    }));
    translateVisible();
  }

  // -------------------------------------------------------------- your draft

  function say(next) {
    notice = next;
    renderBar();
  }

  // With automatic translation on, sending goes in two steps: the first Enter
  // or click on the send button translates, the second one sends. Returns
  // whether this is the first step.
  function mustTranslateFirst() {
    const box = dom.editor();
    const text = box ? dom.readDraft(box) : '';
    if (!state) return autoSend && hasWords(text); // the chat is still loading
    if (!state.ready || !state.autoSend || (group && !state.chat.group)) return false;
    if (translating) return true;
    if (!hasWords(text) || text === approved || text === draft?.translated || dom.isPicking(box)) return false;
    const target = sendTarget();
    if (target === NONE) return false;
    if (!couldBe(base(state.myLang), text)) return false;
    const lang = typed.text === text ? typed.lang : undefined;
    if (lang && target && lang === base(target)) return false;
    // A translation that was corrected by hand is fine, new text is not. When
    // Enter comes before the language is known, translate to be safe.
    if (draft && lang !== undefined && lang !== base(state.myLang)) return false;
    return true;
  }

  async function translateDraft(sending = false) {
    if (translating) return;
    if (!state) {
      if (sending) waiting = chat;
      return;
    }
    if (!state.ready) return void send({ type: 'openOptions' });
    const box = dom.editor();
    const original = box ? dom.readDraft(box) : '';
    if (!original) return say({ text: t('draftEmpty') });
    if (draft && original === draft.translated) return; // already translated

    const job = { chat };
    // Never leave the user unable to send: after a problem the next Enter works.
    const giveUp = (next) => {
      if (sending) approved = original;
      say({ ...next, about: sending ? 'approved' : 'draft', hint: sending ? t('enterSendsOriginal') : '', error: true });
    };
    translating = job;
    try {
      say(null);
      await updateContact(dom.receivedMessages());
      const isMine = (await detect(original).catch(() => null)) === base(state?.myLang ?? '');
      if (translating !== job || !state) return; // the user has moved to another chat
      const lang = sendTarget();
      if (lang === NONE) return giveUp({ text: t('contactSameLanguage') });
      if (!lang) return giveUp({ text: t('chooseLanguage') });
      if (!state.chat.lang && lang !== state.defaultLang) {
        // Remember what was detected; older messages may not be loaded next time.
        state.chat = { ...state.chat, lang };
        send({ type: 'setChat', chat: job.chat, patch: { lang } });
        renderBar();
      }
      const reply = await send({
        type: 'translate', text: original, targetLang: lang, context: contextFor(null), isMine,
      });
      if (translating !== job) return;
      if (!reply.ok) return giveUp({ text: errorText(reply), settings: needsSettings(reply.code) });
      // Never overwrite something typed, or sent, while we were waiting.
      const current = dom.editor();
      if (!current || dom.readDraft(current) !== original) return say({ text: t('draftChanged') });
      const replaced = await dom.replaceDraft(current, reply.value);
      if (translating !== job) return;
      if (!replaced && dom.readDraft(current) !== original) return say({ text: t('draftChanged') });
      if (!replaced) {
        return giveUp({ text: t('insertFailed', reply.value), copy: reply.value });
      }
      const translated = dom.readDraft(current);
      if (!translated) return; // already sent
      draft = { original, translated };
      if (translated === original) {
        return say(sending ? { text: t('sameLanguage'), about: 'draft', hint: t('enterToSend') } : null);
      }
      say({ label: t('original'), text: original, about: 'draft', original, hint: sending ? t('enterToSend') : '' });
    } finally {
      if (translating === job) translating = null;
      renderBar();
    }
  }

  async function restoreDraft(original) {
    const box = dom.editor();
    draft = null;
    say(null);
    if (!box || !(await dom.replaceDraft(box, original)) || !state?.autoSend) return;
    // Restoring it means wanting to send it like this.
    approved = dom.readDraft(box);
    say({ text: t('enterSendsOriginal'), about: 'approved' });
  }

  // --------------------------------------------------------------------- bar

  function toggle(label, checked, onChange) {
    const wrap = el('label', 'lb-toggle');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.setAttribute('role', 'switch');
    input.checked = checked;
    input.addEventListener('change', () => {
      onChange(input.checked);
      dom.editor()?.focus(); // so the user can go on typing
    });
    wrap.append(input, el('span', 'lb-track'), el('span', 'lb-label', label));
    return wrap;
  }

  function languagePicker() {
    const wrap = el('label', 'lb-picker');
    const select = document.createElement('select');
    select.className = 'lb-select';
    // The languages added in the settings, plus this chat's own if it was
    // detected or has been removed from the settings since.
    const saved = state.chat.lang ?? '';
    const codes = state.sendLangs.filter((code) => code !== state.myLang || code === saved);
    if (saved && !codes.includes(saved)) codes.push(saved);
    select.append(
      new Option(state.defaultLang ? t('defaultLanguage', names.of(state.defaultLang)) : t('autoDetect'), ''),
      ...codes.map((code) => new Option(names.of(code), code)),
      document.createElement('hr'),
      new Option(t('addLanguage'), ADD_LANGUAGE),
    );
    select.value = saved;
    select.addEventListener('change', () => {
      if (select.value === ADD_LANGUAGE) {
        select.value = saved;
        send({ type: 'openLanguages' });
        return;
      }
      state.chat = { ...state.chat, lang: select.value };
      send({ type: 'setChat', chat, patch: { lang: select.value } });
      if (notice?.error) say(null);
      dom.editor()?.focus();
    });
    wrap.append(el('span', 'lb-prefix', t('sendLanguage')), select, icon('chevron'));
    return wrap;
  }

  function createBar() {
    const node = el('div', 'lb-bar');
    // Keep WhatsApp from reacting to these, for example by moving the focus to
    // the message box while the language list is open.
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'keydown', 'keypress', 'keyup']) {
      node.addEventListener(type, (e) => e.stopPropagation());
    }
    return node;
  }

  function renderBar() {
    if (!bar || stopped) return;
    const openOptions = () => send({ type: 'openOptions' });
    // Skip rebuilding when nothing changed, so an open language list stays open.
    const busy = Boolean(translating);
    const signature = JSON.stringify([state, notice, busy, group, chat]);
    if (signature === barSignature) return;
    barSignature = signature;

    const rows = [];
    if (state && !state.ready) {
      const row = el('div', 'lb-row');
      row.append(el('span', 'lb-notice', t('notSetUp')), el('button', 'lb-button', t('setUp'), openOptions));
      rows.push(row);
    } else if (state) {
      const row = el('div', 'lb-row');
      if (group) {
        row.append(toggle(t('translateGroup'), Boolean(state.chat.group), (value) => {
          send({ type: 'setChat', chat, patch: { group: value } });
        }));
      }
      if (!group || state.chat.group) {
        const reading = toggle(t('autoTranslate'), state.auto, (value) => send({ type: 'setAuto', value }));
        const writing = toggle(t('autoSend'), state.autoSend, (value) => send({ type: 'setAutoSend', value }));
        reading.title = t('autoTranslateHint', names.of(state.myLang));
        writing.title = t('autoSendHint');
        row.append(reading, writing);
      }
      const label = t(busy ? 'translating' : 'translateDraft');
      const button = iconButton('lb-button', 'translate', label, () => translateDraft());
      button.classList.toggle('lb-busy', busy);
      button.disabled = busy;
      button.title = `${label} (Alt+T)`;
      row.append(el('span', 'lb-space'), languagePicker(), button);
      rows.push(row);
    }
    if (notice) {
      const row = el('div', 'lb-row lb-message');
      const text = el('span', notice.error ? 'lb-notice lb-error' : 'lb-notice', notice.text);
      text.dir = 'auto';
      text.title = notice.text;
      if (notice.label) row.append(el('span', 'lb-tag', notice.label));
      row.append(text);
      if (notice.hint) row.append(el('span', 'lb-tag', notice.hint));
      const { original, copy } = notice;
      if (original) row.append(iconButton('lb-link', 'undo', t('restore'), () => restoreDraft(original)));
      if (copy) row.append(el('button', 'lb-link', t('copy'), () => navigator.clipboard.writeText(copy)));
      if (notice.settings) row.append(el('button', 'lb-link', t('openSettings'), openOptions));
      if (notice.resume) {
        row.append(el('button', 'lb-link', t('retry'), () => {
          resumeAuto();
          renderBar();
          translateVisible();
        }));
      }
      if (!notice.resume) {
        const close = iconButton('lb-close', 'close', '', () => say(null));
        close.title = t('close');
        close.setAttribute('aria-label', t('close'));
        row.append(close);
      }
      rows.unshift(row);
    }
    bar.replaceChildren(...rows);
    dom.placeBar(bar);
  }

  // -------------------------------------------------------- follow the page

  // The message box grows with the draft, replies and link previews.
  let watchedFooter = null;
  const resizes = new ResizeObserver(() => requestAnimationFrame(() => {
    if (bar?.isConnected && dom.footer()) dom.placeBar(bar);
  }));

  // Drops what no longer applies to the text in the box. Once that is empty,
  // the draft was sent or cleared.
  function checkDraft() {
    const box = dom.editor();
    if (!box || translating) return;
    const text = dom.readDraft(box);
    if (!text) draft = null;
    if (text !== approved) approved = null;
    if ((notice?.about === 'draft' && !text) || (notice?.about === 'approved' && !approved)) say(null);
  }

  function sync() {
    if (!isAlive()) return shutDown();
    const footer = dom.footer();
    const title = footer ? dom.chatTitle() : '';
    if (title !== chat) {
      chat = title;
      state = null;
      notice = null;
      draft = null;
      approved = null;
      translating = null;
      autoPaused = false;
      queue.length = 0;
      entries.clear();
      bar?.remove();
      dom.reserve(0);
      if (chat) loadState();
      return;
    }
    if (!chat) return;

    bar ??= createBar();
    if (footer !== watchedFooter) {
      watchedFooter = footer;
      resizes.disconnect();
      for (const node of [bar, footer, dom.main()]) resizes.observe(node);
    }
    checkDraft();
    const box = dom.editor();
    updateTyped(box ? dom.readDraft(box) : '');
    const received = dom.receivedMessages();
    group = dom.isGroup(received);
    updateContact(received);
    renderBar();
    dom.placeBar(bar);

    const enabled = incomingEnabled();
    let fresh;
    dom.keepAtEnd(() => {
      fresh = dom.messages().map((message) => decorate(message, enabled)).filter(Boolean);
    });
    checkLanguages(fresh);
    translateVisible();
  }

  let timer = 0;
  const observer = new MutationObserver(() => {
    timer ||= setTimeout(() => {
      timer = 0;
      sync();
    }, 150);
  });
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });

  function holdBack(e) {
    if (!isAlive()) return shutDown();
    if (dom.chatTitle() !== chat) sync(); // the chat was opened just now
    if (!chat) return;
    if (!mustTranslateFirst() && !(e.repeat && autoSend)) { // a held key must not send
      // Being sent now. Do not wait for sync: the next draft may follow at once.
      setTimeout(checkDraft, 0);
      return;
    }
    e.preventDefault();
    e.stopImmediatePropagation();
    if (!e.repeat) translateDraft(true);
  }

  function onKeyDown(e) {
    // While an input method is open, Enter confirms the characters.
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
      if (dom.editor()?.contains(e.target)) holdBack(e);
    } else if (e.code === 'KeyT' && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && chat) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) translateDraft();
    }
  }

  function onClick(e) {
    if (dom.isSendButton(e.target)) holdBack(e);
  }

  document.addEventListener('keydown', onKeyDown, true);
  document.addEventListener('click', onClick, true);

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === 'stateChanged' && chat) loadState();
  });

  sync();
})();
