(() => {
  'use strict';

  const dom = globalThis.WhatsAppDom;
  const t = (key, ...args) => chrome.i18n.getMessage(key, args) || key;
  const names = new Intl.DisplayNames([chrome.i18n.getUILanguage()], { type: 'language' });

  const MAX_PARALLEL = 3;
  const CONTEXT_MESSAGES = 5;
  // Errors about one message. Any other error would hit every message, so it
  // pauses automatic translation instead of failing again and again.
  const MESSAGE_ERRORS = new Set(['refused', 'empty', 'too_long']);

  let state = null;
  let chat = '';
  let bar = null;
  let barSignature = '';
  let notice = null; // { text, label?, original?, copy?, error?, settings?, resume? }
  let draft = null; // { original, translated } while the box holds our translation
  let translatingDraft = false;
  let autoPaused = false;

  // ------------------------------------------------------------- background

  async function send(message) {
    try {
      const reply = await chrome.runtime.sendMessage(message);
      return reply ?? { ok: false, code: 'unknown' };
    } catch {
      // The extension was updated or reloaded; this copy of the script is dead.
      return { ok: false, code: 'reload' };
    }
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
      notice = { text: errorText(reply), error: true };
      state = null;
    } else {
      const before = state;
      state = reply.value;
      if (before && (before.engine !== state.engine || before.myLang !== state.myLang)) entries.clear();
      resumeAuto();
    }
    sync();
  }

  // --------------------------------------------------------------- language

  const base = (code) => {
    const lang = code.toLowerCase().split('-')[0];
    return { iw: 'he', no: 'nb', fil: 'tl' }[lang] ?? lang;
  };

  async function detect(text) {
    const { isReliable, languages } = await chrome.i18n.detectLanguage(text);
    if (isReliable && languages[0]) return base(languages[0].language);
    // The detector gives up on short texts; for these the script is enough.
    if (/[\u3040-\u30ff]/.test(text)) return 'ja';
    if (/[\uac00-\ud7af]/.test(text)) return 'ko';
    if (/\p{Script=Han}/u.test(text) && !/\p{Script=Latin}{3}/u.test(text)) return 'zh';
    return null;
  }

  const hasWords = (text) => /\p{L}/u.test(text.replace(/https?:\/\/\S+/g, ''));

  async function guessChatLanguage() {
    const received = dom.messages().filter((el) => dom.isIncoming(el)).slice(-10);
    const found = await detect(received.map(dom.messageText).join('\n'));
    if (!found || found === base(state.myLang)) return null;
    return state.languages.find((code) => base(code) === found) ?? null;
  }

  // --------------------------------------------------------------- messages

  // Kept apart from the page because WhatsApp removes and rebuilds messages
  // while scrolling. status: checking | skip | idle | loading | done | error
  const entries = new Map();
  const entryOf = new WeakMap();
  const onScreen = new Set();
  const queue = [];
  let active = 0;

  const incomingEnabled = () => Boolean(state?.ready && (state.chat.group || !dom.isGroup()));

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
    button.append(icon(name), text);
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
      else if (entry?.status === 'idle' && entry.incoming && !queue.includes(entry)) queue.push(entry);
    }
    while (active < MAX_PARALLEL && queue.length) {
      const entry = queue.pop(); // newest message first
      if (entry.status !== 'idle' || !onScreen.has(entry.node)) continue;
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

  function decorate(message, enabled) {
    let node = message.querySelector(':scope > .lb-msg');
    const incoming = dom.isIncoming(message);
    // Your own messages get a button as well, but are never sent automatically.
    const text = enabled && incoming !== null ? dom.messageText(message) : '';
    if (!text || !hasWords(text)) {
      node?.remove();
      return;
    }

    const id = `${dom.messageId(message)}\n${text}`; // editing a message makes a new entry
    let entry = entries.get(id);
    if (!entry) {
      entry = { text, incoming, status: 'checking', node: null };
      entries.set(id, entry);
      const created = entry;
      detect(text).catch(() => null).then((lang) => {
        setStatus(created, lang && lang === base(state?.myLang ?? '') ? 'skip' : 'idle');
        translateVisible();
      });
    }
    if (node && entryOf.get(node) === entry) return;
    if (!node) {
      node = el('div', 'lb-msg');
      message.append(node);
      watcher.observe(node);
    }
    entryOf.set(node, entry);
    entry.node = node;
    render(entry);
  }

  // -------------------------------------------------------------- your draft

  function say(next) {
    notice = next;
    renderBar();
  }

  async function translateDraft() {
    if (translatingDraft || !state) return;
    if (!state.ready) return void send({ type: 'openOptions' });
    const box = dom.editor();
    const original = box ? dom.readDraft(box) : '';
    if (!original) return say({ text: t('draftEmpty') });
    if (draft && original === draft.translated) return; // already translated

    const inChat = chat;
    translatingDraft = true;
    say(null);
    try {
      let lang = state.chat.lang;
      if (!lang) {
        lang = await guessChatLanguage();
        if (inChat !== chat) return;
        if (!lang) return say({ text: t('chooseLanguage'), error: true });
        state.chat = { ...state.chat, lang };
        send({ type: 'setChat', chat: inChat, patch: { lang } });
        renderBar();
      }
      const reply = await send({ type: 'translate', text: original, targetLang: lang, context: contextFor(null) });
      if (inChat !== chat) return;
      if (!reply.ok) return say({ text: errorText(reply), error: true, settings: needsSettings(reply.code) });
      // Never overwrite something typed, or sent, while we were waiting.
      const current = dom.editor();
      if (!current || dom.readDraft(current) !== original) return say({ text: t('draftChanged') });
      if (!(await dom.replaceDraft(current, reply.value))) {
        return say({ text: t('insertFailed', reply.value), copy: reply.value, error: true });
      }
      const translated = dom.readDraft(current);
      if (!translated) return; // already sent
      draft = { original, translated };
      say({ label: t('original'), text: original, original });
    } finally {
      translatingDraft = false;
      renderBar();
    }
  }

  async function restoreDraft(original) {
    const box = dom.editor();
    draft = null;
    say(null);
    if (box) await dom.replaceDraft(box, original);
  }

  // --------------------------------------------------------------------- bar

  function toggle(label, checked, onChange) {
    const wrap = el('label', 'lb-toggle');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.setAttribute('role', 'switch');
    input.checked = checked;
    input.addEventListener('change', () => onChange(input.checked));
    wrap.append(input, el('span', 'lb-track'), el('span', 'lb-label', label));
    return wrap;
  }

  function languagePicker() {
    const wrap = el('label', 'lb-picker');
    const select = document.createElement('select');
    select.className = 'lb-select';
    const placeholder = new Option(t('autoDetect'), '');
    select.append(placeholder, ...state.languages.map((code) => new Option(names.of(code), code)));
    select.value = state.chat.lang ?? '';
    select.addEventListener('change', () => {
      state.chat = { ...state.chat, lang: select.value };
      send({ type: 'setChat', chat, patch: { lang: select.value } });
      if (notice?.error) say(null);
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
    if (!bar) return;
    const openOptions = () => send({ type: 'openOptions' });
    // Skip rebuilding when nothing changed, so an open language list stays open.
    const group = Boolean(state?.ready) && dom.isGroup();
    const signature = JSON.stringify([state, notice, translatingDraft, group, chat]);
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
        row.append(toggle(t('autoTranslate'), state.auto, (value) => send({ type: 'setAuto', value })));
      }
      const label = t(translatingDraft ? 'translating' : 'translateDraft');
      const button = iconButton('lb-button', 'translate', label, translateDraft);
      button.classList.toggle('lb-busy', translatingDraft);
      button.disabled = translatingDraft;
      button.title = t('shortcut');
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

  function sync() {
    const footer = dom.footer();
    const title = footer ? dom.chatTitle() : '';
    if (title !== chat) {
      chat = title;
      state = null;
      notice = null;
      draft = null;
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
    if (draft) {
      // Sent or cleared: the original is no longer useful.
      const box = dom.editor();
      if (box && !dom.readDraft(box)) {
        draft = null;
        if (notice?.original) notice = null;
      }
    }
    renderBar();
    dom.placeBar(bar);

    const enabled = incomingEnabled();
    dom.keepAtEnd(() => {
      for (const message of dom.messages()) decorate(message, enabled);
    });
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

  document.addEventListener('keydown', (e) => {
    if (e.code !== 'KeyT' || !e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || !chat) return;
    e.preventDefault();
    e.stopPropagation();
    translateDraft();
  }, true);

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === 'stateChanged' && chat) loadState();
  });

  sync();
})();
