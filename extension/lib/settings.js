import { fromLocale, isKnown } from './languages.js';

export const DEEPL_FREE = 'https://api-free.deepl.com';
export const DEEPL_PRO = 'https://api.deepl.com';
export const CLAUDE_HOST = 'https://api.anthropic.com';

export function defaults(locale = 'en') {
  return {
    consent: false,
    myLang: fromLocale(locale),
    provider: 'openai',
    useContext: false,
    openai: { baseUrl: 'https://api.openai.com/v1', key: '', model: '' },
    claude: { key: '', model: 'claude-opus-5-6' },
    deepl: { key: '' },
  };
}

export async function loadSettings() {
  const base = defaults(chrome.i18n.getUILanguage());
  const { settings = {} } = await chrome.storage.local.get('settings');
  return {
    ...base,
    ...settings,
    openai: { ...base.openai, ...settings.openai },
    claude: { ...base.claude, ...settings.claude },
    deepl: { ...base.deepl, ...settings.deepl },
  };
}

// Choices that take effect as soon as they are made, in the settings or a chat.
export async function loadChoices() {
  const { auto = false, autoSend = false, sendLangs = ['en'], defaultLang = '' } =
    await chrome.storage.local.get(['auto', 'autoSend', 'sendLangs', 'defaultLang']);
  return {
    auto, // translate messages in the chat
    autoSend, // translate what the user writes before it is sent
    sendLangs: sendLangs.filter(isKnown), // offered in a chat, in this order
    defaultLang: isKnown(defaultLang) ? defaultLang : '', // '' follows the contact
  };
}

// Accepts what people paste from provider docs. Returns null if unusable:
// plain http is only allowed for a model running on this computer.
export function normalizeBaseUrl(input) {
  let url;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return null;
  if (url.username || url.password) return null;
  const path = url.pathname.replace(/\/+$/, '').replace(/\/chat\/completions$/, '');
  return url.origin + path;
}

// DeepL marks free-plan keys with a ":fx" suffix; they work on another host.
export const deeplHost = (key) => (key.endsWith(':fx') ? DEEPL_FREE : DEEPL_PRO);

export function endpointOf(settings) {
  if (settings.provider === 'claude') return CLAUDE_HOST;
  if (settings.provider === 'deepl') return deeplHost(settings.deepl.key);
  return settings.openai.baseUrl;
}

export function originPattern(settings) {
  const { protocol, hostname } = new URL(endpointOf(settings));
  return `${protocol}//${hostname}/*`;
}

export function isConfigured(settings) {
  if (settings.provider === 'deepl') return Boolean(settings.deepl.key);
  if (settings.provider === 'claude') return Boolean(settings.claude.key && settings.claude.model);
  // Local servers usually need no key, so only the address and model are required.
  return Boolean(settings.openai.baseUrl && settings.openai.model);
}
