import { cacheClear } from '../lib/cache.js';
import { listModels, translate } from '../lib/engines.js';
import { LANGUAGES, languageName } from '../lib/languages.js';
import { isConfigured, loadChoices, loadSettings, normalizeBaseUrl, originPattern } from '../lib/settings.js';

const PRESETS = [
  { name: 'OpenAI', url: 'https://api.openai.com/v1', keys: 'https://platform.openai.com/api-keys' },
  { name: 'DeepSeek', url: 'https://api.deepseek.com', keys: 'https://platform.deepseek.com/api_keys' },
  { name: 'Qwen (Alibaba Cloud)', url: 'https://dashscope.aliyuncs.com/compatible-mode/v1', keys: 'https://bailian.console.aliyun.com/' },
  { name: 'OpenRouter', url: 'https://openrouter.ai/api/v1', keys: 'https://openrouter.ai/keys' },
];
const KEY_PAGES = {
  claude: 'https://platform.claude.com/settings/keys',
  deepl: 'https://www.deepl.com/your-account/keys',
};
const CLAUDE_MODELS = ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5'];

const t = (key, ...args) => chrome.i18n.getMessage(key, args) || key;
const $ = (id) => document.getElementById(id);
const form = $('form');

document.documentElement.lang = chrome.i18n.getUILanguage();
document.title = t('optTitle');
for (const node of document.querySelectorAll('[data-i18n]')) node.textContent = t(node.dataset.i18n);
for (const node of document.querySelectorAll('[data-i18n-label]')) node.setAttribute('aria-label', t(node.dataset.i18nLabel));

const settings = await loadSettings();
let keyHost = settings.openai.baseUrl; // the service the typed key belongs to

$('preset').append(...PRESETS.map((p) => new Option(p.name, p.url)), new Option(t('optCustom'), ''));
$('consent').checked = settings.consent;
form.elements.provider.value = settings.provider;
show();

function setStatus(node, text = '', kind = '') {
  node.textContent = text;
  node.className = `status ${kind}`;
}

function setModels(ids) {
  $('models').replaceChildren(...ids.map((id) => new Option(id, id)));
}

function showPreset() {
  const url = normalizeBaseUrl($('baseUrl').value);
  const preset = PRESETS.find((p) => p.url === url);
  $('preset').value = preset?.url ?? '';
  const link = settings.provider === 'openai' ? preset?.keys : KEY_PAGES[settings.provider];
  $('keyLink').hidden = !link;
  if (link) $('keyLink').href = link;
}

function show() {
  const { provider } = settings;
  for (const node of document.querySelectorAll('[data-for]')) node.hidden = !node.dataset.for.split(' ').includes(provider);
  $('key').value = settings[provider].key;
  $('model').value = settings[provider].model ?? '';
  $('baseUrl').value = settings.openai.baseUrl;
  setModels(provider === 'claude' ? CLAUDE_MODELS : []);
  setStatus($('modelStatus'));
  showPreset();
}

// Copies the form into `settings`. Returns false if the address is unusable.
function read() {
  const { provider } = settings;
  settings[provider].key = $('key').value.trim();
  if (provider !== 'deepl') settings[provider].model = $('model').value.trim();
  if (provider === 'openai') {
    const url = normalizeBaseUrl($('baseUrl').value);
    if (!url) return false;
    settings.openai.baseUrl = url;
  }
  settings.consent = $('consent').checked;
  return true;
}

function baseUrlChanged() {
  const url = normalizeBaseUrl($('baseUrl').value);
  // Never send one provider's key to another provider.
  if (url && new URL(url).origin !== new URL(keyHost).origin) {
    $('key').value = '';
    $('model').value = '';
    setModels([]);
    keyHost = url;
  }
  showPreset();
}

for (const radio of form.elements.provider) {
  radio.addEventListener('change', () => {
    read();
    settings.provider = radio.value;
    setStatus($('status'));
    show();
  });
}
$('preset').addEventListener('change', () => {
  $('baseUrl').value = $('preset').value;
  if ($('preset').value) baseUrlChanged();
  else $('baseUrl').focus();
});
$('baseUrl').addEventListener('change', baseUrlChanged);

const describe = (e) => {
  const text = chrome.i18n.getMessage(`err_${e.code}`) || t('err_unknown');
  const detail = e.code ? e.detail : e.message;
  return detail ? `${text} (${detail})` : text;
};

// Chrome only shows its permission question directly after a click, so this
// must be the first thing a click handler waits for.
const askAccess = () => chrome.permissions.request({ origins: [originPattern(settings)] });

$('loadModels').addEventListener('click', async () => {
  const status = $('modelStatus');
  if (!read()) return setStatus(status, t('optBadUrl'), 'bad');
  if (!(await askAccess())) return setStatus(status, t('err_no_permission'), 'bad');
  try {
    const ids = await listModels(settings);
    setModels(ids);
    setStatus(status, t('optModelsLoaded', String(ids.length)), 'good');
  } catch (e) {
    setStatus(status, describe(e), 'bad');
  }
});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const status = $('status');
  if (!read()) return setStatus(status, t('optBadUrl'), 'bad');
  if (!isConfigured(settings)) return setStatus(status, t('optNeedKey'), 'bad');
  if (!(await askAccess())) return setStatus(status, t('optDenied'), 'bad');

  $('save').disabled = true;
  await chrome.storage.local.set({ settings });
  try {
    if (!settings.consent) return setStatus(status, t('optSavedOff'));
    setStatus(status, t('optSaving'));
    const text = settings.myLang === 'en' ? '你好，明天见！' : 'Hi, see you tomorrow!';
    const result = await translate(settings, { text, targetLang: settings.myLang });
    setStatus(status, `${t('optSaved', result)} ${t('optSavedReload')}`, 'good');
  } catch (e) {
    setStatus(status, t('optSavedFailed', describe(e)), 'bad');
  } finally {
    $('save').disabled = false;
  }
});

// ----- both directions; every change is saved at once

const nameOf = (code) => languageName(code, chrome.i18n.getUILanguage());
const optionsFor = (codes) => codes.map((code) => new Option(nameOf(code), code));
const allCodes = LANGUAGES.map((l) => l.code);
const choices = await loadChoices();

function choose(patch) {
  Object.assign(choices, patch);
  return chrome.storage.local.set(patch);
}

// These two belong to the settings above. The rest of the form may hold
// unsaved changes, so only this value is written.
async function chooseSetting(patch) {
  Object.assign(settings, patch);
  const stored = await chrome.storage.local.get('settings');
  await chrome.storage.local.set({ settings: { ...stored.settings, ...patch } });
}

$('myLang').append(...optionsFor(allCodes));
$('myLang').value = settings.myLang;
$('myLang').addEventListener('change', () => chooseSetting({ myLang: $('myLang').value }));
$('useContext').checked = settings.useContext;
$('useContext').addEventListener('change', () => chooseSetting({ useContext: $('useContext').checked }));
for (const id of ['auto', 'autoSend']) {
  $(id).checked = choices[id];
  $(id).addEventListener('change', () => choose({ [id]: $(id).checked }));
}
$('defaultLang').addEventListener('change', () => choose({ defaultLang: $('defaultLang').value }));

function showSendLangs() {
  const { sendLangs } = choices;
  $('sendLangs').replaceChildren(...sendLangs.map((code) => {
    const chip = document.createElement('li');
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '×';
    remove.setAttribute('aria-label', t('optRemoveLang', nameOf(code)));
    remove.addEventListener('click', () => saveSendLangs(sendLangs.filter((c) => c !== code)));
    chip.append(nameOf(code), remove);
    return chip;
  }));
  $('addLang').replaceChildren(new Option(t('addLanguage'), ''), ...optionsFor(allCodes.filter((c) => !sendLangs.includes(c))));
  $('defaultLang').replaceChildren(new Option(t('autoDetect'), ''), ...optionsFor(sendLangs));
  $('defaultLang').value = choices.defaultLang;
}

async function saveSendLangs(sendLangs) {
  const defaultLang = sendLangs.includes(choices.defaultLang) ? choices.defaultLang : '';
  const saved = choose({ sendLangs, defaultLang });
  showSendLangs();
  await saved;
}

$('addLang').addEventListener('change', () => {
  if ($('addLang').value) saveSendLangs([...choices.sendLangs, $('addLang').value]);
});
showSendLangs();
chrome.storage.onChanged.addListener((changes) => {
  for (const id of ['auto', 'autoSend']) {
    if (changes[id]) $(id).checked = choices[id] = Boolean(changes[id].newValue);
  }
});
if (location.hash === '#languages') {
  $('languages').scrollIntoView({ block: 'center' });
  $('addLang').focus({ preventScroll: true });
}

$('clear').addEventListener('click', async () => {
  await cacheClear();
  const stored = Object.keys(await chrome.storage.local.get(null));
  await chrome.storage.local.remove(stored.filter((key) => key.startsWith('chat:')));
  setStatus($('status'), t('optCleared'), 'good');
});
