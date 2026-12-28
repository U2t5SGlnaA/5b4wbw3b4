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
    id: '[data-id]', // "false_<number>@c.us_<id>", or only an id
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

  // true, false, or null when the page gives no answer.
  function isIncoming(el) {
    if (el.closest(SELECTORS.incoming)) return true;
    if (el.closest(SELECTORS.outgoing)) return false;
    const [flag] = rawId(el).split('_');
    return flag === 'false' ? true : flag === 'true' ? false : null;
  }

  function sender(el) {
    const match = /^\[[^\]]*\]\s*(.*?):\s*$/.exec(clean(el.getAttribute('data-pre-plain-text')));
    return match ? match[1] : '';
  }

  // In a one-to-one chat every received message comes from the person the chat
  // is named after. A wrong "yes" only means translation starts switched off.
  function isGroup() {
    const received = messages().filter((el) => isIncoming(el));
    const ids = received.map(rawId);
    if (ids.some((id) => id.includes('@g.us'))) return true;
    if (ids.some((id) => id.includes('@c.us'))) return false;
    const title = chatTitle();
    return received.map(sender).some((name) => name && name !== title);
  }

  // Not innerText: it reports two line breaks between paragraphs.
  function readDraft(el) {
    const blocks = [...el.children].filter((c) => c.matches('p, div'));
    return clean((blocks.length ? blocks : [el]).map(readNode).join('\n'));
  }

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
      if (!el.isConnected || document.activeElement !== el) return false;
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
    isIncoming, isGroup, readDraft, replaceDraft,
  };
})();
