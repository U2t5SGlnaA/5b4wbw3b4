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

const EMOJI = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><text y="13" font-size="13">😀</text></svg>').toString('base64');
const MARIA = [
  { id: '3A01', sender: 'Maria', text: 'Hola, ¿cuándo llega mi pedido?' },
  { id: '3A02', out: true, sender: 'Me', text: 'Déjame revisar' },
  { id: '3A03', sender: 'Maria', quote: 'Déjame revisar', html: `¿Me puedes mandar una foto del producto? <img alt="😀" src="data:image/svg+xml;base64,${EMOJI}">` },
  { id: '3A04', sender: 'Maria', text: '好的，谢谢你' },
  { id: '3A05', sender: 'Maria', text: '👍 https://example.com/abc' },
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
    await bar.locator('.lb-button').waitFor();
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
    await options.waitForTimeout(100);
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

    // ----- languages offered in chats
    const listed = () => bar.locator('.lb-select option').evaluateAll((all) => all.map((o) => o.value));
    await page.bringToFront();
    await eventually(async () => assert.deepEqual(await listed(), ['', 'en', 'add']), 'default languages');
    await options.bringToFront();
    await options.selectOption('#addLang', 'ar');
    await options.selectOption('#addLang', 'fr');
    await options.locator('#sendLangs li').first().locator('button').click();
    await options.reload();
    assert.equal(await options.locator('#sendLangs li').count(), 2);
    await options.locator('#languages').scrollIntoViewIfNeeded();
    await options.setViewportSize({ width: 900, height: 900 });
    await shot(options, 'options-languages');
    await options.selectOption('#defaultLang', 'fr');
    await page.bringToFront();
    await eventually(async () => assert.match(await bar.locator('.lb-select option').first().textContent(), /法语.*默认/), 'default language');
    await options.selectOption('#defaultLang', '');
    await eventually(async () => assert.deepEqual(await listed(), ['', 'ar', 'fr', 'add']), 'chosen languages');
    step('a chat lists only the languages added in the settings, without a refresh');
    const opening = context.waitForEvent('page');
    await bar.locator('.lb-select').selectOption('add');
    const languages = await opening;
    await languages.waitForFunction(() => document.activeElement?.id === 'addLang');
    await languages.close();
    assert.equal(await bar.locator('.lb-select').inputValue(), '');
    step('“add a language” opens that part of the settings');

    // ----- received messages
    await page.bringToFront();
    const msg = (n) => page.locator(`[data-id="3A0${n}"] .lb-msg`);
    await eventually(async () => {
      assert.equal(await msg(1).getAttribute('data-status'), 'idle');
      assert.equal(await msg(3).getAttribute('data-status'), 'idle');
      assert.equal(await msg(4).getAttribute('data-status'), 'skip');
    }, 'translate buttons');
    assert.equal(await msg(5).count(), 0);
    step('buttons on foreign messages only (not Chinese or link-only ones)');

    const place = () => page.evaluate(() => {
      const rect = (s) => document.querySelector(s).getBoundingClientRect().toJSON();
      const all = document.querySelectorAll('.bubble');
      return { bar: rect('.lb-bar'), box: rect(document.querySelector('.stacked') ? 'footer' : '.composer'), down: rect('#down'), last: all[all.length - 1].getBoundingClientRect().toJSON() };
    });
    const checkPlace = async (what) => {
      await page.evaluate(() => { document.querySelector('#scroll').scrollTop = 1e6; });
      await eventually(async () => {
        const { bar: b, box: c, down, last } = await place();
        const gap = c.top - b.bottom;
        assert.ok(gap >= 7 && gap <= 9, `${what}: gap ${gap}`);
        assert.ok(b.height >= 30 && b.left >= c.left && b.right <= c.right, `${what}: size`);
        assert.ok(last.bottom <= b.top, `${what}: last message covered`);
        assert.ok(!down.width || down.bottom <= b.top, `${what}: scroll button covered`);
      }, 'bar position');
    };
    await checkPlace('floating');
    step('the bar sits right above the message box and covers nothing');

    api.requests.length = 0;
    await msg(1).locator('button').click();
    await eventually(async () => assert.equal(await msg(1).textContent(), '你好，我的订单什么时候到？'), 'click to translate');
    step('click translates one message');

    await bar.locator('.lb-toggle').first().click();
    await eventually(async () => assert.equal(await msg(3).textContent(), '可以发一张产品照片给我吗？😀'), 'auto translate');
    await eventually(async () => assert.equal(await msg(2).getAttribute('data-status'), 'done'), 'own message');
    assert.deepEqual(api.requests.map((r) => r.text), ['Hola, ¿cuándo llega mi pedido?', '¿Me puedes mandar una foto del producto? 😀', 'Déjame revisar']);
    step('auto-translate handles both sides, leaves out the quoted reply, keeps emoji');

    await page.evaluate(() => {
      const el = document.querySelector('#scroll');
      const spacer = document.createElement('div');
      spacer.style.height = '1500px';
      el.append(spacer);
      window.addMessage({ id: '3A06', sender: 'Maria', text: 'Mañana hablamos del precio con mi jefe' });
    });
    await msg(6).waitFor({ state: 'attached' });
    await page.waitForTimeout(600);
    assert.equal(api.requests.length, 3);
    await page.evaluate(() => { document.querySelector('#scroll').scrollTop = 1e6; });
    await eventually(async () => assert.equal(await msg(6).textContent(), '明天我和老板谈价格'), 'after scrolling');
    step('messages off screen wait until they are scrolled into view');
    await page.evaluate(() => {
      document.querySelector('#scroll > div:not([role])').remove();
      document.querySelector('[data-id="3A01"] .copyable-text .selectable-text > span').textContent = 'Mucho más barato en otra tienda';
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
    assert.deepEqual(await listed(), ['', 'ar', 'fr', 'es', 'add']); // detected, so listed in this chat
    await bar.locator('.lb-notice').waitFor();
    await checkPlace('with a two-line draft');
    await page.waitForTimeout(300);
    await shot(page, 'chat-light');
    await page.evaluate(() => document.body.classList.add('dark'));
    await shot(page, 'chat-dark');
    await page.evaluate(() => document.body.classList.remove('dark'));
    step('draft translated into the contact’s language inside the real editor, not sent');

    await bar.locator('.lb-link').click();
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
    await eventually(async () => assert.equal(await bar.locator('.lb-error ~ .lb-link').count(), 1), 'copy offered');
    assert.match(await bar.locator('.lb-notice').textContent(), /Llega en unos tres días/);
    assert.equal(await page.evaluate(() => window.draftText()), '你好，今天已经发货了\n大概三天到 😀');
    await page.evaluate(() => window.removeEventListener('paste', window.blockPaste, true));
    step('if that is not possible either, the draft stays and the translation can be copied');

    // ----- automatic translation of what is sent
    const draftIs = (text, what) => eventually(async () => assert.equal(await page.evaluate(() => window.draftText()), text), what);
    const sentNow = () => page.evaluate(() => window.sent.splice(0));
    await box.press('ControlOrMeta+a');
    await page.keyboard.press('Backspace');
    await sentNow();
    await bar.locator('.lb-toggle').nth(1).click();
    await eventually(async () => assert.equal(await bar.locator('.lb-toggle input').nth(1).isChecked(), true), 'auto send on');
    await page.keyboard.insertText('谢谢');
    await box.press('Enter');
    await draftIs('¡Gracias!', 'Enter translates');
    assert.deepEqual(await sentNow(), []);
    await bar.locator('.lb-notice').waitFor();
    await shot(page, 'chat-autosend');
    await box.press('Enter');
    assert.deepEqual(await sentNow(), ['¡Gracias!']);
    step('first Enter translates, second Enter sends');

    api.requests.length = 0;
    await page.evaluate(() => {
      window.addMessage({ id: '3A07', out: true, sender: 'Me', text: '¡Gracias!' });
      document.querySelector('#scroll').scrollTop = 1e6;
    });
    await eventually(async () => assert.equal(await msg(7).textContent(), '谢谢'), 'original under the sent message');
    assert.equal(api.requests.length, 0);
    step('the sent message shows the original, without another request');

    await page.keyboard.insertText('谢谢');
    await page.locator('.composer > button').click();
    await draftIs('¡Gracias!', 'send button');
    await box.press('End');
    await page.keyboard.insertText(' Hasta mañana, amigo mío');
    await box.press('Enter');
    assert.deepEqual(await sentNow(), ['¡Gracias! Hasta mañana, amigo mío']);
    step('the send button works the same; a corrected translation is not translated again');

    await page.keyboard.insertText('Muchas gracias por todo, hablamos mañana');
    await box.press('Enter');
    assert.deepEqual(await sentNow(), ['Muchas gracias por todo, hablamos mañana']);
    step("text already in the contact's language is sent straight away");

    api.status = 401;
    await page.keyboard.insertText('没有翻译');
    await box.press('Enter');
    await bar.locator('.lb-error').waitFor();
    assert.deepEqual(await sentNow(), []);
    await box.press('Enter');
    assert.deepEqual(await sentNow(), ['没有翻译']);
    api.status = 200;
    step('if translating fails, nothing is sent until Enter is pressed again');

    await box.evaluate((node) => node.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })));
    assert.equal(await box.evaluate((node) => {
      let held = false;
      const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, isComposing: true });
      node.addEventListener('keydown', (e) => { held = !e.defaultPrevented; e.stopImmediatePropagation(); }, { once: true, capture: true });
      node.dispatchEvent(event);
      return held;
    }), true);
    step('Enter inside an input method is left alone');

    await page.evaluate(() => window.openChat('Li', [{ id: '3AC1', sender: 'Li', text: '你好，请问什么时候发货？' }]));
    await eventually(async () => assert.equal(await bar.locator('.lb-toggle input').count(), 2), 'Li');
    await page.waitForTimeout(300);
    await box.click();
    await page.keyboard.insertText('明天');
    await box.press('Enter');
    assert.deepEqual(await sentNow(), ['明天']);
    step('a contact who writes in your own language gets your text as it is');
    await bar.locator('.lb-toggle').nth(1).click();
    await eventually(async () => assert.equal(await bar.locator('.lb-toggle input').nth(1).isChecked(), false), 'auto send off');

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
    assert.deepEqual(await listed(), ['', 'ar', 'fr', 'add']);
    await bar.locator('select').selectOption('ar');
    step('groups are off by default even with auto-translate on');
    await bar.locator('.lb-toggle').first().click();
    await eventually(async () => assert.equal(await page.locator('.lb-msg[data-status=done]').count(), 2), 'group on');
    step('a group can be switched on');

    api.requests.length = 0;
    await page.evaluate((list) => window.openChat('Maria', list), MARIA);
    await eventually(async () => assert.equal(await page.locator('.lb-msg[data-status=done]').count(), 3), 'back to Maria');
    assert.equal(await bar.locator('select').inputValue(), 'es');
    assert.equal(api.requests.length, 0);
    step('contact language is remembered; repeated messages come from the cache');
    await page.evaluate(() => window.openChat('Proveedores', [{ id: '3EB01', sender: 'Luis', text: 'Hola' }]));
    await eventually(async () => assert.equal(await bar.locator('select').inputValue(), 'ar'), 'language per chat');
    step('each chat keeps its own language');

    await page.evaluate((list) => window.openChat('Maria', list, 'stacked'), MARIA);
    await page.waitForTimeout(300);
    await checkPlace('stacked');
    step('the older page layout works too');
    await page.setViewportSize({ width: 460, height: 640 });
    await checkPlace('narrow');
    await shot(page, 'chat-narrow');
    await page.setViewportSize({ width: 900, height: 640 });
    await page.evaluate((list) => window.openChat('+34 600 000 000', list.map((m) => ({ ...m, sender: m.out ? 'Me' : '~Maria' }))), MARIA);
    await eventually(async () => assert.equal(await page.locator('.lb-msg[data-status=done]').count(), 3), 'unsaved contact');
    step('a contact who is not in the address book is not taken for a group');
    await page.evaluate((list) => window.openChat('Maria', list), MARIA);
    await eventually(async () => assert.equal(await page.locator('.lb-msg[data-status=done]').count(), 3), 'Maria again');

    await page.evaluate((list) => window.openChat('Maria', list, 'floating veiled'), MARIA);
    await page.evaluate(() => document.querySelector('#main').classList.add('veiled'));
    const usable = async () => {
      const toggle = bar.locator('.lb-toggle input').first();
      const was = await toggle.isChecked();
      await bar.locator('.lb-toggle').first().click();
      await eventually(async () => assert.equal(await toggle.isChecked(), !was), 'switch');
      await bar.locator('.lb-toggle').first().click();
      await eventually(async () => assert.equal(await toggle.isChecked(), was), 'switch back');
      await bar.locator('.lb-select').click({ trial: true });
      await bar.locator('.lb-button').click({ trial: true });
    };
    await eventually(async () => assert.equal(await page.locator('.lb-msg[data-status=done]').count(), 3), 'veiled');
    await usable();
    await checkPlace('veiled');
    step('invisible layers do not block the controls');
    await page.evaluate(() => {
      const menu = document.createElement('div');
      menu.id = 'menu';
      document.querySelector('#main').append(menu);
      window.addMessage({ id: '3A20', sender: 'Maria', text: '好' });
    });
    await page.waitForTimeout(400);
    assert.equal(await page.evaluate(() => {
      const r = document.querySelector('.lb-toggle').getBoundingClientRect();
      return document.elementFromPoint(r.x + 10, r.y + 5).id;
    }), 'menu');
    step('an open menu still covers the bar');
    await page.evaluate((list) => {
      document.querySelector('#main').remove();
      window.openChat('Maria', list);
    }, MARIA);
    await eventually(async () => assert.equal(await page.locator('.lb-msg[data-status=done]').count(), 3), 'Maria once more');
    await usable();

    // ----- errors
    api.requests.length = 0;
    api.status = 401;
    await page.evaluate(() => {
      for (let i = 10; i < 16; i += 1) window.addMessage({ id: `3A0${i}`, sender: 'Maria', text: `Necesito saber el precio número ${i}` });
      document.querySelector('#scroll').scrollTop = 1e6;
    });
    await bar.locator('.lb-notice.lb-error').waitFor();
    await page.waitForTimeout(500);
    assert.ok(api.requests.length <= 3, `sent ${api.requests.length}`);
    await shot(page, 'chat-error');
    const end = await place();
    assert.ok(end.last.bottom <= end.bar.top, 'the newest message moved below the bar');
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
