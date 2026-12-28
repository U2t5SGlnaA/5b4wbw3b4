// Runs the real extension in Chromium against tests/fixture.html, which is
// served as web.whatsapp.com, and a local stand-in for an AI model API.
// Needs Playwright. Set SHOTS=<dir> to keep screenshots.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');

const ROOT = path.join(__dirname, '..');
const DICTIONARY = {
  'Hola, ¿cuándo llega mi pedido?': '你好，我的订单什么时候到？',
  '¿Me puedes mandar una foto del producto? 😀': '可以发一张产品照片给我吗？😀',
  'Mucho más barato en otra tienda': '别的店便宜多了',
  'Mañana hablamos del precio con mi jefe': '明天我和老板谈价格',
  '谢谢': '¡Gracias!',
  'Hi, see you tomorrow!': '嗨，明天见！',
  '你好，今天已经发货了\n大概三天到 😀': 'Hola, ya lo enviamos hoy\nLlega en unos tres días 😀',
};

const api = { requests: [], status: 200, delay: 0 };
const server = http.createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  const send = (status, json) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(json));
  };
  if (req.url === '/v1/models') return send(200, { data: [{ id: 'test-model' }] });
  const user = JSON.parse(body).messages[1].content;
  const text = /<message>\n([\s\S]*)\n<\/message>/.exec(user)[1];
  const status = api.status;
  api.requests.push({ text, user, auth: req.headers.authorization });
  await new Promise((r) => setTimeout(r, api.delay));
  if (status !== 200) return send(status, { error: { message: 'nope' } });
  send(200, { choices: [{ finish_reason: 'stop', message: { content: DICTIONARY[text] ?? `[${text}]` } }] });
});

const MARIA = [
  { id: 'false_34600@c.us_1', sender: 'Maria', text: 'Hola, ¿cuándo llega mi pedido?' },
  { id: 'true_34600@c.us_2', out: true, sender: 'Me', text: 'Déjame revisar' },
  { id: 'false_34600@c.us_3', sender: 'Maria', quote: 'Déjame revisar', html: '¿Me puedes mandar una foto del producto? <img alt="😀" src="data:,">' },
  { id: 'false_34600@c.us_4', sender: 'Maria', text: '好的，谢谢你' },
  { id: 'false_34600@c.us_5', sender: 'Maria', text: '👍 https://example.com/abc' },
];

async function eventually(check, what) {
  let last;
  for (let i = 0; i < 60; i += 1) {
    try { return await check(); } catch (e) { last = e; }
    await new Promise((r) => setTimeout(r, 100));
  }
  last.message = `${what}: ${last.message}`;
  throw last;
}

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}/v1`;

  // The permission question cannot be answered by a test, so grant it up front.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lingobubble-'));
  const ext = path.join(tmp, 'extension');
  fs.cpSync(path.join(ROOT, 'extension'), ext, { recursive: true });
  const manifest = JSON.parse(fs.readFileSync(path.join(ext, 'manifest.json')));
  manifest.host_permissions.push('http://127.0.0.1/*');
  fs.writeFileSync(path.join(ext, 'manifest.json'), JSON.stringify(manifest));

  const context = await chromium.launchPersistentContext(path.join(tmp, 'profile'), {
    channel: 'chromium',
    viewport: { width: 900, height: 640 },
    deviceScaleFactor: 2,
    args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, `--lang=${process.env.UI_LANG ?? 'zh-CN'}`],
    env: { ...process.env, LANGUAGE: process.env.UI_LANG ?? 'zh_CN' },
  });
  context.setDefaultTimeout(6000); // fail fast instead of hanging
  const problems = [];
  const watch = (page) => {
    page.on('pageerror', (e) => problems.push(e.message));
    page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
  };
  context.on('page', watch);
  context.pages().forEach(watch);

  // Lets the fixture import the installed packages without a bundler.
  const imports = {};
  for (const name of ['lexical', '@preact/signals-core', ...fs.readdirSync(path.join(ROOT, 'node_modules/@lexical')).map((n) => `@lexical/${n}`)]) {
    const { exports } = JSON.parse(fs.readFileSync(path.join(ROOT, 'node_modules', name, 'package.json')));
    for (const [entry, target] of Object.entries(exports['.'] || Object.keys(exports)[0].startsWith('./') ? exports : { '.': exports })) {
      const file = target.development ?? target.browser ?? target.default;
      if (file) imports[path.posix.join(name, entry)] = path.posix.join('/npm', name, file);
    }
  }
  const html = fs.readFileSync(path.join(__dirname, 'fixture.html'), 'utf8').replace('IMPORTMAP', JSON.stringify({ imports }));
  await context.route('https://web.whatsapp.com/**', (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname.startsWith('/npm/')) {
      return route.fulfill({ contentType: 'text/javascript', path: path.join(ROOT, 'node_modules', pathname.slice(5)) });
    }
    return pathname === '/' ? route.fulfill({ contentType: 'text/html', body: html }) : route.fulfill({ status: 204 });
  });

  const step = (name) => console.log(`✓ ${name}`);
  const shot = async (page, name, options) => {
    if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `${name}.png`), ...options });
  };

  try {
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    const id = new URL(worker.url()).host;
    const opened = await eventually(() => {
      const found = context.pages().find((p) => p.url().includes('options.html'));
      assert.ok(found);
      return found;
    }, 'settings open after install');
    step('settings page opens after install');

    const page = await context.newPage();
    await page.goto('https://web.whatsapp.com/');
    await page.waitForFunction(() => window.ready);
    await page.evaluate((list) => window.openChat('Maria', list), MARIA);
    const bar = page.locator('.lb-bar');
    await bar.locator('.lb-link').waitFor();
    assert.equal(await page.locator('.lb-msg').count(), 0);
    step('before setup: only a set-up link, nothing translated');

    // ----- settings
    const options = opened;
    await options.bringToFront();
    await options.fill('#baseUrl', base);
    await options.locator('#baseUrl').blur();
    await options.fill('#key', 'secret-key');
    await options.click('#loadModels');
    await options.locator('#modelStatus.good').waitFor();
    await options.fill('#model', 'test-model');
    await options.selectOption('#myLang', 'zh-Hans');
    await options.click('#save');
    await options.locator('#save:enabled').waitFor();
    assert.equal(api.requests.length, 0);
    step('without consent nothing is sent');
    await options.check('#consent');
    await options.click('#save');
    await options.locator('#status.good').waitFor();
    assert.match(await options.textContent('#status'), /明天见/);
    assert.equal(api.requests[0].auth, 'Bearer secret-key');
    await shot(options, 'options', { fullPage: true });
    step('settings saved and tested');

    await options.fill('#baseUrl', 'https://api.deepseek.com');
    await options.locator('#baseUrl').blur();
    assert.equal(await options.inputValue('#key'), '');
    step("a key is cleared when the provider's address changes");

    // ----- received messages
    await page.bringToFront();
    const msg = (n) => page.locator(`[data-id="false_34600@c.us_${n}"] .lb-msg`);
    await eventually(async () => {
      assert.equal(await msg(1).getAttribute('data-status'), 'idle');
      assert.equal(await msg(3).getAttribute('data-status'), 'idle');
      assert.equal(await msg(4).getAttribute('data-status'), 'skip');
    }, 'translate buttons');
    assert.equal(await msg(5).count(), 0);
    assert.equal(await page.locator('.message-out .lb-msg').count(), 0);
    step('buttons on foreign messages only (not own, Chinese, or link-only ones)');

    api.requests.length = 0;
    await msg(1).locator('button').click();
    await eventually(async () => assert.equal(await msg(1).textContent(), '你好，我的订单什么时候到？'), 'click to translate');
    step('click translates one message');

    await bar.locator('input[type=checkbox]').check();
    await eventually(async () => assert.equal(await msg(3).textContent(), '可以发一张产品照片给我吗？😀'), 'auto translate');
    assert.deepEqual(api.requests.map((r) => r.text), ['Hola, ¿cuándo llega mi pedido?', '¿Me puedes mandar una foto del producto? 😀']);
    step('auto-translate handles the rest, leaves out the quoted reply, keeps emoji');

    await page.evaluate(() => {
      const el = document.querySelector('#scroll');
      const spacer = document.createElement('div');
      spacer.style.height = '1500px';
      el.append(spacer);
      window.addMessage({ id: 'false_34600@c.us_6', sender: 'Maria', text: 'Mañana hablamos del precio con mi jefe' });
    });
    await msg(6).waitFor({ state: 'attached' });
    await page.waitForTimeout(600);
    assert.equal(api.requests.length, 2);
    await page.evaluate(() => { document.querySelector('#scroll').scrollTop = 1e6; });
    await eventually(async () => assert.equal(await msg(6).textContent(), '明天我和老板谈价格'), 'after scrolling');
    step('messages off screen wait until they are scrolled into view');
    await page.evaluate(() => {
      document.querySelector('#scroll > div:not([role])').remove();
      document.querySelector('[data-id$="_1"] .copyable-text .selectable-text > span').textContent = 'Mucho más barato en otra tienda';
    });
    await eventually(async () => assert.equal(await msg(1).textContent(), '别的店便宜多了'), 'edited message');
    step('an edited message is translated again');

    // ----- draft
    const box = page.locator('#box');
    await box.click();
    await page.keyboard.insertText('你好，今天已经发货了');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.insertText('大概三天到 😀');
    await page.keyboard.press('Alt+t');
    const spanish = 'Hola, ya lo enviamos hoy\nLlega en unos tres días 😀';
    await eventually(async () => assert.equal(await page.evaluate(() => window.draftText()), spanish), 'draft replaced');
    assert.deepEqual(await page.evaluate(() => window.sent), []);
    assert.equal(await bar.locator('select').inputValue(), 'es');
    await bar.locator('.lb-notice').waitFor();
    await page.waitForTimeout(300);
    await shot(page, 'chat-light');
    await page.evaluate(() => document.body.classList.add('dark'));
    await shot(page, 'chat-dark');
    await page.evaluate(() => document.body.classList.remove('dark'));
    step('draft translated into the contact’s language inside the real editor, not sent');

    await bar.locator('.lb-notice + .lb-link').click();
    await eventually(async () => assert.equal(await page.evaluate(() => window.draftText()), '你好，今天已经发货了\n大概三天到 😀'), 'restored');
    step('original draft can be restored');

    await bar.locator('.lb-button').click();
    await eventually(async () => assert.equal(await page.evaluate(() => window.draftText()), spanish), 'button');
    await box.press('End');
    await page.keyboard.press('Enter');
    assert.deepEqual(await page.evaluate(() => window.sent), [spanish]);
    await eventually(async () => assert.equal(await bar.locator('.lb-notice').count(), 0), 'notice cleared');
    await page.waitForTimeout(500);
    assert.equal(await page.evaluate(() => window.draftText()), '');
    step('pressing Enter at once sends exactly the translation and leaves the box empty');

    api.delay = 800;
    await box.click();
    await page.keyboard.insertText('请稍等');
    await page.keyboard.press('Alt+t');
    await page.waitForTimeout(200);
    await page.keyboard.insertText('一下');
    await eventually(async () => assert.equal(await bar.locator('.lb-notice').count(), 1), 'changed notice');
    assert.equal(await page.evaluate(() => window.draftText()), '请稍等一下');
    api.delay = 0;
    step('typing while translating is never overwritten');

    await page.evaluate(() => {
      window.blockPaste = (e) => { e.preventDefault(); e.stopImmediatePropagation(); };
      window.addEventListener('paste', window.blockPaste, true);
    });
    await box.press('ControlOrMeta+a');
    await page.keyboard.insertText('谢谢');
    await page.keyboard.press('Alt+t');
    await eventually(async () => assert.equal(await page.evaluate(() => window.draftText()), '¡Gracias!'), 'without paste');
    step('falls back to typing when the page refuses the paste');

    await box.press('ControlOrMeta+a');
    await page.keyboard.insertText('你好，今天已经发货了');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.insertText('大概三天到 😀');
    await page.keyboard.press('Alt+t');
    await eventually(async () => assert.equal(await bar.locator('.lb-notice.lb-error + .lb-link').count(), 1), 'copy offered');
    assert.match(await bar.locator('.lb-notice').textContent(), /Llega en unos tres días/);
    assert.equal(await page.evaluate(() => window.draftText()), '你好，今天已经发货了\n大概三天到 😀');
    await page.evaluate(() => window.removeEventListener('paste', window.blockPaste, true));
    step('if that is not possible either, the draft stays and the translation can be copied');

    // ----- chats
    api.requests.length = 0;
    await page.evaluate(() => window.openChat('Proveedores', [
      { id: '3EB01', sender: 'Luis', text: 'Hola a todos, buenos días amigos' },
      { id: '3EB02', sender: 'Ana', text: 'Buenos días, ¿cómo están todos?' },
    ]));
    await eventually(async () => assert.equal(await bar.locator('input[type=checkbox]').count(), 1), 'group bar');
    await page.waitForTimeout(500);
    assert.equal(await page.locator('.lb-msg').count(), 0);
    assert.equal(api.requests.length, 0);
    assert.equal(await bar.locator('select').inputValue(), '');
    step('groups are off by default even with auto-translate on');
    await bar.locator('input[type=checkbox]').check();
    await eventually(async () => assert.equal(await page.locator('.lb-msg[data-status=done]').count(), 2), 'group on');
    step('a group can be switched on');

    api.requests.length = 0;
    await page.evaluate((list) => window.openChat('Maria', list), MARIA);
    await eventually(async () => assert.equal(await page.locator('.lb-msg[data-status=done]').count(), 2), 'back to Maria');
    assert.equal(await bar.locator('select').inputValue(), 'es');
    assert.equal(api.requests.length, 0);
    step('contact language is remembered; repeated messages come from the cache');

    // ----- errors
    api.status = 401;
    await page.evaluate(() => {
      for (let i = 10; i < 16; i += 1) window.addMessage({ id: `false_34600@c.us_${i}`, sender: 'Maria', text: `Necesito saber el precio número ${i}` });
      document.querySelector('#scroll').scrollTop = 1e6;
    });
    await bar.locator('.lb-notice.lb-error').waitFor();
    await page.waitForTimeout(500);
    assert.ok(api.requests.length <= 3, `sent ${api.requests.length}`);
    await shot(page, 'chat-error');
    step('a rejected key pauses auto-translate instead of failing on every message');
    api.status = 200;
    await bar.locator('.lb-notice ~ .lb-link').last().click();
    await eventually(async () => assert.equal(await page.locator('.lb-msg[data-status=error]').count(), 0), 'resume');
    step('it resumes after a retry');

    const leaked = await page.evaluate(() => document.documentElement.outerHTML.includes('secret-key'));
    assert.equal(leaked, false);
    const access = await worker.evaluate(async () => (await chrome.storage.local.get('settings')).settings.openai.key);
    assert.equal(access, 'secret-key');
    assert.ok(id);
    assert.deepEqual(problems, []);
    step('no console errors, key not in the page');
  } catch (e) {
    const pages = context.pages();
    await shot(pages[pages.length - 1], 'failure');
    console.error('requests', api.requests, 'problems', problems);
    throw e;
  } finally {
    await context.close();
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().then(() => process.exit(0), (e) => {
  console.error(e);
  process.exit(1); // also closes a browser left open by a failed set-up
});
