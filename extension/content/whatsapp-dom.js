// Everything that depends on how WhatsApp Web builds its page lives here.
// WhatsApp has no public API for this, so when an update breaks the extension
// this should be the only file to fix. Generated class names (such as "_ao3e")
// change often and are not used.
globalThis.WhatsAppDom = (() => {
  'use strict';

  const SELECTORS = {
    main: '#main',
    footer: 'footer',
    title: 'header span[dir="auto"]',
    editor: 'footer div[contenteditable="true"]',
    message: '[data-pre-plain-text]', // holds "[10:24, 28/12/2026] Maria: "
    text: 'span.selectable-text',
    textFallback: 'span[dir="ltr"], span[dir="rtl"]',
    incoming: '.message-in',
    outgoing: '.message-out',
    id: '[data-id]', // "false_<number>@c.us_<id>", newer versions only have an id
  };
  const OURS = '.lb-msg, .lb-bar';

  const INVISIBLE = /[\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;
  const clean = (s) => s.replace(INVISIBLE, '').trim();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const main = () => document.querySelector(SELECTORS.main);
  const footer = () => main()?.querySelector(SELECTORS.footer) ?? null;
  const editor = () => main()?.querySelector(SELECTORS.editor) ?? null;
  const chatTitle = () => clean(main()?.querySelector(SELECTORS.title)?.textContent ?? '');
  const messages = () => [...(main()?.querySelectorAll(SELECTORS.message) ?? [])];

  // Buttons inside a message are the quoted reply and "Read more", but
  // @mentions are marked as buttons too and belong to the text.
  const isControl = (el) => el.getAttribute('role') === 'button' && !clean(el.textContent).startsWith('@');

  function readNode(node) {
    if (node.nodeType === Node.TEXT_NODE) return node.data;
    if (node.nodeType !== Node.ELEMENT_NODE) return '';
    if (node.matches(OURS) || isControl(node) || node.getAttribute('aria-hidden') === 'true') return '';
    if (node.tagName === 'BR') return '\n';
    if (node.tagName === 'IMG') return node.alt; // emoji
    return [...node.childNodes].map(readNode).join('');
  }

  function insideControl(el, stop) {
    for (let p = el; p && p !== stop; p = p.parentElement) if (isControl(p)) return true;
    return false;
  }

  function messageText(el) {
    for (const selector of [SELECTORS.text, SELECTORS.textFallback]) {
      const spans = [...el.querySelectorAll(selector)].filter(
        (s) => !s.closest(OURS) && !s.parentElement.closest(selector) && !insideControl(s, el),
      );
      const text = clean(spans.map(readNode).join('\n'));
      if (text) return text;
    }
    return '';
  }

  const rawId = (el) => el.closest(SELECTORS.id)?.getAttribute('data-id') ?? '';
  const messageId = (el) => rawId(el) || el.getAttribute('data-pre-plain-text');

  function scroller() {
    const start = main()?.querySelector(SELECTORS.message);
    for (let p = start?.parentElement; p && p.id !== 'main'; p = p.parentElement) {
      if (/auto|scroll/.test(getComputedStyle(p).overflowY)) return p;
    }
    return null;
  }

  // true, false, or null while the message is not laid out yet.
  function isIncoming(el, list) {
    if (el.closest(SELECTORS.incoming)) return true;
    if (el.closest(SELECTORS.outgoing)) return false;
    const [flag] = rawId(el).split('_');
    if (flag === 'false' || flag === 'true') return flag === 'false';
    // Newer versions mark neither, so go by the side the bubble is on.
    const box = el.getBoundingClientRect();
    if (!list || !box.width) return null;
    const frame = list.getBoundingClientRect();
    const onLeft = box.left - frame.left < frame.right - box.right;
    return getComputedStyle(list).direction === 'rtl' ? !onLeft : onLeft;
  }

  const receivedMessages = () => {
    const list = scroller();
    return messages().filter((el) => isIncoming(el, list));
  };

  function sender(el) {
    const match = /^\[[^\]]*\]\s*(.*?):\s*$/.exec(clean(el.getAttribute('data-pre-plain-text')));
    return match ? match[1] : '';
  }

  // In a one-to-one chat every received message comes from the person the chat
  // is named after. People who are not in the contacts appear as a number or as
  // "~name", which need not match. A wrong "yes" only means translation starts
  // switched off.
  function isGroup(received) {
    const ids = received.map(rawId);
    if (ids.some((id) => id.includes('@g.us'))) return true;
    if (ids.some((id) => id.includes('@c.us'))) return false;
    const senders = new Set(received.map(sender).filter(Boolean));
    const title = chatTitle();
    if (senders.size > 1) return true;
    return senders.size === 1 && !senders.has(title) && !/^(~|\+?[\d\s()-]{7,}$)/.test(title);
  }

  // The visible message box: the outermost element around the editor that has a
  // background. In newer versions it floats above the messages.
  function composer() {
    const end = footer();
    let found = end;
    for (let p = editor(); p && p !== end?.parentElement; p = p.parentElement) {
      if (!/^(transparent|rgba\(.*, 0\))$/.test(getComputedStyle(p).backgroundColor)) found = p;
    }
    return found;
  }

  const isReversed = (list) => getComputedStyle(list).flexDirection === 'column-reverse';
  const toEnd = (list) => (isReversed(list) ? -list.scrollTop : list.scrollHeight - list.clientHeight - list.scrollTop);

  // Runs `change`, which may make messages taller. Someone reading the newest
  // message keeps seeing it.
  function keepAtEnd(change) {
    const list = scroller();
    const atEnd = list && toEnd(list) < 20;
    change();
    if (atEnd) list.scrollTop = isReversed(list) ? 0 : list.scrollHeight;
  }

  const GAP = 8; // around the bar

  // The send button has no stable name in every version; it is the last one.
  function isSendButton(target) {
    const box = composer();
    const button = target.closest?.('button, [role="button"]');
    if (!button || !box?.contains(button)) return false;
    if (button.matches('[data-icon*="send"]') || button.querySelector('[data-icon*="send"]')) return true;
    const rtl = getComputedStyle(box).direction === 'rtl';
    const edge = (el) => (rtl ? -el.getBoundingClientRect().left : el.getBoundingClientRect().right);
    return [...box.querySelectorAll('button, [role="button"]')].every((el) => edge(el) <= edge(button));
  }

  // Keeps `px` free at the end of the message list, so the last message is not
  // covered. A border also works when the list reaches below the message box.
  let reservedIn = null;
  function reserve(px) {
    const list = scroller();
    if (reservedIn && reservedIn !== list) reservedIn.style.borderBottom = '';
    reservedIn = list;
    if (!list) return;
    const before = parseFloat(list.style.borderBottomWidth) || 0;
    if (before === px) return;
    list.style.borderBottom = px ? `${px}px solid transparent` : '';
    if (!isReversed(list)) list.scrollTop += px - before;
  }

  // How much to reserve so that the end of the chat stays above our bar. Works
  // from positions, because how much room the page leaves itself varies.
  function neededSpace(bar) {
    const list = scroller();
    const rows = list?.querySelectorAll(SELECTORS.id);
    if (!rows?.length) return 0;
    const now = parseFloat(list.style.borderBottomWidth) || 0;
    const { top, height } = bar.getBoundingClientRect();
    const rest = toEnd(list);
    // Further up, the last message may not be on the page at all.
    if (rest > 100) return now || height + GAP;
    const missing = rows[rows.length - 1].getBoundingClientRect().bottom - rest + GAP - top;
    return Math.max(0, Math.ceil(now + missing));
  }

  // Moves WhatsApp's own floating buttons ("scroll to bottom") above our bar.
  const lifted = new WeakMap();
  function liftButtons(bar) {
    const list = scroller();
    const area = bar.getBoundingClientRect();
    for (const button of main().querySelectorAll('button, [role="button"]')) {
      if (bar.contains(button) || list?.contains(button) || footer()?.contains(button)) continue;
      if (button.parentElement.closest('button, [role="button"]')) continue;
      const box = button.getBoundingClientRect();
      const shift = button.style.translate ? lifted.get(button) ?? 0 : 0;
      const overlap = box.bottom + shift - (area.top - GAP); // from its own place
      const covered = box.width > 0 && overlap > 0 && box.top + shift < area.bottom + GAP
        && box.right > area.left && box.left < area.right;
      const next = covered ? Math.ceil(overlap) : 0;
      if (next === shift) continue;
      button.style.translate = next ? `0 ${-next}px` : '';
      lifted.set(button, next);
    }
  }

  const isPainted = (el) => {
    if (!el.checkVisibility({ opacityProperty: true })) return false;
    const { backgroundColor, backgroundImage } = getComputedStyle(el);
    return !/^(transparent|rgba\(.*, 0\))$/.test(backgroundColor) || backgroundImage !== 'none'
      || /^(img|svg|canvas|video)$/i.test(el.tagName);
  };

  // WhatsApp lays invisible elements over the area above the message box. They
  // would swallow every click on the bar, so move the bar in front of them.
  // Anything that can be seen there, such as an open menu, stays on top.
  function bringToFront(bar) {
    for (let tries = 0; tries < 4; tries += 1) {
      const { left, top, width, height } = bar.getBoundingClientRect();
      const covers = [];
      for (const part of [0.05, 0.25, 0.5, 0.75, 0.95]) {
        const stack = document.elementsFromPoint(left + width * part, top + height / 2);
        const depth = stack.findIndex((el) => bar.contains(el));
        if (depth > 0) covers.push(...stack.slice(0, depth));
      }
      // The message box's own frame is never a menu, even with a background.
      const box = composer();
      if (!covers.length || covers.some((el) => isPainted(el) && !el.contains(box))) return;

      let home = bar.parentElement;
      while (!home.contains(covers[0])) home = home.parentElement;
      let level = Number(getComputedStyle(bar).zIndex) || 0;
      for (let el = covers[0]; el !== home; el = el.parentElement) {
        level = Math.max(level, Number(getComputedStyle(el).zIndex) || 0);
      }
      if (home !== bar.parentElement) {
        home.append(bar);
        moveTo(bar, box);
      }
      bar.style.zIndex = level + 1;
    }
  }

  function moveTo(bar, box) {
    const target = box.getBoundingClientRect();
    const frame = (bar.offsetParent ?? document.body).getBoundingClientRect();
    const inset = parseFloat(getComputedStyle(box).borderTopLeftRadius) ? 0 : GAP;
    bar.style.left = `${target.left - frame.left + inset}px`;
    bar.style.right = `${frame.right - target.right + inset}px`;
    bar.style.bottom = `${frame.bottom - target.top + GAP}px`;
  }

  // Puts the bar right above the message box, whatever the page's layout is.
  function placeBar(bar) {
    const box = composer();
    if (!box) return;
    if (!bar.isConnected || !bar.parentElement.contains(footer())) {
      bar.style.zIndex = '';
      footer().before(bar);
    }
    moveTo(bar, box);
    const height = Math.ceil(bar.getBoundingClientRect().height);
    reserve(height && neededSpace(bar));
    if (!height) return;
    liftButtons(bar);
    bringToFront(bar);
  }

  // Not innerText: it reports two line breaks between paragraphs.
  function readDraft(el) {
    const blocks = [...el.children].filter((c) => c.matches('p, div'));
    return clean((blocks.length ? blocks : [el]).map(readNode).join('\n'));
  }

  // Whether the text ends in "@name" or ":word" that is still being typed, so
  // that Enter picks from WhatsApp's list. A finished one is followed by a space.
  const isPicking = (el) => /(^|\s)[@:][\p{L}\w]*$/u.test(readNode(el).replace(INVISIBLE, ''));

  function paste(el, text) {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', text);
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  }

  // Backup for when the page ignores the paste. Lexical garbles line breaks
  // inserted this way, so a longer draft is left alone and the user can copy.
  function type(el, text) {
    if (!text.includes('\n')) document.execCommand('insertText', false, text);
  }

  const same = (a, b) => a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();

  // The message box is a Lexical editor that keeps its own copy of the text, so
  // the text has to go in through events it handles. Never sends the message.
  async function replaceDraft(el, text) {
    const before = readDraft(el);
    for (const insert of [paste, type]) {
      el.focus();
      getSelection().selectAllChildren(el);
      await sleep(50); // the editor picks up the new selection asynchronously
      // The user may have switched chats or clicked elsewhere in the meantime.
      if (!el.isConnected || document.activeElement !== el || !readDraft(el).includes(before)) return false;
      insert(el, text);

      let now;
      for (let i = 0; i < 10; i += 1) {
        await sleep(20);
        now = readDraft(el);
        if (same(now, clean(text))) return true;
      }
      if (!now) return true; // already sent
      // Only try the other way if the old draft is still there. Anything else
      // is the user's own typing, and inserting again would repeat the text.
      if (!now.includes(before)) return false;
    }
    return false;
  }

  return {
    main, footer, editor, chatTitle, messages, messageText, messageId,
    receivedMessages, isGroup, readDraft, isPicking, replaceDraft, placeBar, reserve, keepAtEnd,
    isSendButton,
  };
})();
