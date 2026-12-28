import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { afterEach, test } from 'node:test';
import { buildPrompt, listModels, translate } from '../extension/lib/engines.js';
import { deeplCode, fromLocale } from '../extension/lib/languages.js';
import { defaults, deeplHost, isConfigured, normalizeBaseUrl, originPattern } from '../extension/lib/settings.js';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

function mockFetch(...replies) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, headers: init.headers, body: init.body && JSON.parse(init.body) });
    const { status = 200, json, headers } = replies[Math.min(calls.length, replies.length) - 1];
    return new Response(typeof json === 'string' ? json : JSON.stringify(json), { status, headers });
  };
  return calls;
}

const withKey = (provider, extra) => ({ ...defaults(), provider, [provider]: { ...defaults()[provider], ...extra } });
const job = { text: 'Hola', targetLang: 'zh-Hans' };
const chat = (content, finish_reason = 'stop') => ({ json: { choices: [{ message: { content }, finish_reason }] } });
const code = (expected) => (e) => e.code === expected;

test('OpenAI-compatible request and reply', async () => {
  const calls = mockFetch(chat('<think>hmm</think>\n你好\n'));
  const settings = withKey('openai', { baseUrl: 'https://api.deepseek.com', key: 'k', model: 'm' });
  assert.equal(await translate(settings, job), '你好');
  assert.equal(calls[0].url, 'https://api.deepseek.com/chat/completions');
  assert.equal(calls[0].headers.Authorization, 'Bearer k');
  assert.match(calls[0].body.messages[0].content, /Simplified Chinese/);
});

test('Claude request, reply and refusal', async () => {
  const calls = mockFetch({ json: { stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: '你好' }] } });
  assert.equal(await translate(withKey('claude', { key: 'k' }), job), '你好');
  assert.equal(calls[0].url, 'https://api.anthropic.com/v1/messages');
  assert.equal(calls[0].headers['x-api-key'], 'k');
  assert.equal(calls[0].body.fallbacks, 'default');
  assert.deepEqual(calls[0].body.output_config, { effort: 'low' });

  mockFetch({ json: { stop_reason: 'refusal', content: [] } });
  await assert.rejects(translate(withKey('claude', { key: 'k' }), job), code('refused'));
});

test('Claude Haiku gets no unsupported fallback or effort settings', async () => {
  const calls = mockFetch({ json: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'x' }] } });
  await translate(withKey('claude', { key: 'k', model: 'claude-haiku-5-5' }), job);
  assert.equal(calls[0].body.fallbacks, undefined);
  assert.equal(calls[0].headers['anthropic-beta'], undefined);
  await translate(withKey('claude', { key: 'k', model: 'claude-haiku-4-5' }), job);
  assert.equal(calls[1].body.output_config, undefined);
});

test('DeepL picks the host by key and maps language codes', async () => {
  const calls = mockFetch({ json: { translations: [{ detected_source_language: 'ES', text: '你好' }] } });
  assert.equal(await translate(withKey('deepl', { key: 'k:fx' }), { ...job, context: ['a', 'b'] }), '你好');
  assert.equal(calls[0].url, 'https://api-free.deepl.com/v2/translate');
  assert.equal(calls[0].headers.Authorization, 'DeepL-Auth-Key k:fx');
  assert.deepEqual(calls[0].body, { text: ['Hola'], target_lang: 'ZH-HANS', context: 'a\nb' });
  assert.equal(deeplHost('k'), 'https://api.deepl.com');
  assert.equal(deeplCode('en'), 'EN-US');
  assert.equal(deeplCode('pt-BR'), 'PT-BR');
});

test('errors become codes the user can act on', async () => {
  const openai = withKey('openai', { key: 'k', model: 'm' });
  const cases = [
    [openai, { status: 401, json: { error: { message: 'bad key' } } }, 'auth'],
    [openai, { status: 402, json: {} }, 'quota'],
    [openai, { status: 429, json: { error: { code: 'insufficient_quota' } } }, 'quota'],
    [openai, { status: 404, json: {} }, 'not_found'],
    [openai, { json: '<html>' }, 'server'],
    [openai, chat('', 'content_filter'), 'refused'],
    [openai, chat('half', 'length'), 'too_long'],
    [openai, chat(''), 'empty'],
    [withKey('deepl', { key: 'k' }), { status: 456, json: { message: 'Quota exceeded' } }, 'quota'],
    [withKey('deepl', { key: 'k' }), { status: 400, json: { message: "Value for 'target_lang' not supported." } }, 'unsupported_lang'],
  ];
  for (const [settings, reply, expected] of cases) {
    mockFetch(reply);
    await assert.rejects(translate(settings, job), code(expected), expected);
  }
  globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
  await assert.rejects(translate(openai, job), code('network'));
});

test('a rate limit is retried once, but not when the wait is long', async () => {
  const settings = withKey('openai', { key: 'k', model: 'm' });
  const limited = (wait) => ({ status: 429, json: {}, headers: { 'retry-after': wait } });
  let calls = mockFetch(limited('0.01'), chat('你好'));
  assert.equal(await translate(settings, job), '你好');
  assert.equal(calls.length, 2);
  calls = mockFetch(limited('60'));
  await assert.rejects(translate(settings, job), code('rate_limit'));
  assert.equal(calls.length, 1);
});

test('messages over the size limit are not sent', async () => {
  const calls = mockFetch(chat('x'));
  await assert.rejects(translate(withKey('openai', { model: 'm' }), { ...job, text: 'a'.repeat(8001) }), code('too_long'));
  assert.equal(calls.length, 0);
});

test('model list', async () => {
  const calls = mockFetch({ json: { data: [{ id: 'b' }, { id: 'a' }] } });
  assert.deepEqual(await listModels(withKey('openai', { key: 'k' })), ['a', 'b']);
  assert.equal(calls[0].url, 'https://api.openai.com/v1/models');
});

test('context is only described when there is some', () => {
  assert.doesNotMatch(buildPrompt(job).system, /<context>/);
  assert.match(buildPrompt({ ...job, context: ['x'] }).user, /<context>\nx\n<\/context>/);
});

test('API addresses', () => {
  assert.equal(normalizeBaseUrl(' https://a.com/v1/ '), 'https://a.com/v1');
  assert.equal(normalizeBaseUrl('https://a.com/v1/chat/completions'), 'https://a.com/v1');
  assert.equal(normalizeBaseUrl('http://localhost:11434/v1'), 'http://localhost:11434/v1');
  for (const bad of ['http://a.com', 'a.com', '', 'javascript:alert(1)', 'https://u:p@a.com']) assert.equal(normalizeBaseUrl(bad), null);
  assert.equal(originPattern(withKey('openai', { baseUrl: 'http://localhost:11434/v1' })), 'http://localhost/*');
  assert.equal(isConfigured(defaults()), false);
});

test('browser locales map to offered languages', () => {
  const cases = { 'zh-CN': 'zh-Hans', 'zh-TW': 'zh-Hant', 'zh-HK': 'zh-Hant', 'pt-PT': 'pt-PT', pt: 'pt-BR', 'en-GB': 'en', 'es-419': 'es', xx: 'en' };
  for (const [from, to] of Object.entries(cases)) assert.equal(fromLocale(from), to, from);
});

test('every locale has the same messages, and all used keys exist', () => {
  const root = new URL('../extension/', import.meta.url);
  const load = (l) => JSON.parse(readFileSync(new URL(`_locales/${l}/messages.json`, root), 'utf8'));
  const keys = Object.keys(load('en'));
  for (const l of readdirSync(new URL('_locales', root))) assert.deepEqual(Object.keys(load(l)), keys, l);

  const source = ['content/content.js', 'options/options.js', 'options/options.html', 'manifest.json']
    .map((f) => readFileSync(new URL(f, root), 'utf8')).join('\n');
  const used = [...source.matchAll(/\bt\('(\w+)'|data-i18n="(\w+)"|__MSG_(\w+)__/g)].map((m) => m[1] ?? m[2] ?? m[3]);
  assert.ok(used.length > 40);
  for (const key of used) assert.ok(keys.includes(key), key);
  const engines = readFileSync(new URL('lib/engines.js', root), 'utf8') + readFileSync(new URL('background/service-worker.js', root), 'utf8');
  for (const [, c] of engines.matchAll(/TranslateError\('(\w+)'/g)) assert.ok(keys.includes(`err_${c}`), c);
});

test('store texts follow the keyword rules of the Chrome Web Store', () => {
  const root = new URL('..', import.meta.url);
  const listing = readFileSync(new URL('store/LISTING.md', root), 'utf8');
  const descriptions = [...listing.matchAll(/```text\n([\s\S]*?)```/g)].slice(0, 2).map((m) => m[1]);
  const summaries = ['en', 'zh_CN'].map((l) => JSON.parse(readFileSync(new URL(`extension/_locales/${l}/messages.json`, root), 'utf8')).extDescription.message);
  for (const summary of summaries) {
    assert.ok(summary.length <= 132);
    assert.ok(listing.includes(summary), 'the listing shows the same summary');
  }
  for (const text of [...descriptions, ...summaries]) {
    assert.doesNotMatch(text, /DeepL|OpenAI|GPT|DeepSeek|Qwen|通义|OpenRouter|Claude|Gemini/i);
    for (const word of ['WhatsApp', '翻译', '译文', '语言', '消息', '聊天', 'translat', 'language', 'message', 'chat', 'API', 'key']) {
      const count = text.toLowerCase().split(word.toLowerCase()).length - 1;
      assert.ok(count < 5, `"${word}" appears ${count} times`);
    }
  }
});
