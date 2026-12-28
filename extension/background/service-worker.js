import { cacheGet, cacheId, cachePrune, cachePut } from '../lib/cache.js';
import { TranslateError, translate } from '../lib/engines.js';
import { LANGUAGES, isKnown } from '../lib/languages.js';
import { endpointOf, isConfigured, loadSettings, originPattern } from '../lib/settings.js';

const WHATSAPP = 'https://web.whatsapp.com/*';
const chatId = (chat) => `chat:${chat}`;

// Keep API keys out of reach of content scripts.
chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });

chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === 'install') chrome.runtime.openOptionsPage();
});
chrome.runtime.onStartup.addListener(() => cachePrune().catch(console.warn));
chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());

chrome.storage.onChanged.addListener(async () => {
  for (const tab of await chrome.tabs.query({ url: WHATSAPP })) {
    // Tabs opened before the extension was installed have nobody listening.
    chrome.tabs.sendMessage(tab.id, { type: 'stateChanged' }).catch(() => {});
  }
});

async function getState({ chat }) {
  const settings = await loadSettings();
  const id = chatId(chat);
  const saved = await chrome.storage.local.get(['auto', id]);
  return {
    ready: settings.consent && isConfigured(settings),
    engine: [settings.provider, endpointOf(settings), settings[settings.provider].model ?? ''].join(' '),
    myLang: settings.myLang,
    useContext: settings.useContext,
    auto: saved.auto ?? false,
    chat: saved[id] ?? {},
    languages: LANGUAGES.map((l) => l.code),
  };
}

async function setChat({ chat, patch }) {
  const id = chatId(chat);
  const saved = await chrome.storage.local.get(id);
  await chrome.storage.local.set({ [id]: { ...saved[id], ...patch } });
}

const running = new Map();

async function handleTranslate({ text, targetLang, context = [] }) {
  const settings = await loadSettings();
  if (!settings.consent) throw new TranslateError('no_consent');
  if (!isConfigured(settings)) throw new TranslateError('not_configured');
  if (!isKnown(targetLang)) throw new TranslateError('unsupported_lang');
  if (!(await chrome.permissions.contains({ origins: [originPattern(settings)] }))) {
    throw new TranslateError('no_permission');
  }

  const job = { text, targetLang, context: settings.useContext ? context : [] };
  const id = await cacheId([settings.provider, endpointOf(settings), settings[settings.provider].model, job]);
  const cached = await cacheGet(id).catch(() => null);
  if (cached) return cached;

  if (!running.has(id)) {
    running.set(id, translate(settings, job).finally(() => running.delete(id)));
  }
  const result = await running.get(id);
  await cachePut(id, result).catch(console.warn);
  return result;
}

const HANDLERS = {
  getState,
  setChat,
  setAuto: ({ value }) => chrome.storage.local.set({ auto: value }),
  translate: handleTranslate,
  openOptions: () => chrome.runtime.openOptionsPage(),
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const handler = Object.hasOwn(HANDLERS, message?.type) ? HANDLERS[message.type] : null;
  if (!handler || sender.id !== chrome.runtime.id) return false;
  Promise.resolve(handler(message)).then(
    (value) => sendResponse({ ok: true, value }),
    (e) => sendResponse({ ok: false, code: e.code ?? 'unknown', detail: e.detail ?? e.message }),
  );
  return true; // the reply is asynchronous
});
