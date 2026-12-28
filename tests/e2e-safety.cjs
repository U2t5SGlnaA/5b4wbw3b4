// Cases where a mistake would cost the user a message: sending the wrong text,
// or not being able to send at all. See harness.cjs.
const assert = require('node:assert/strict');
const { MARIA, eventually, test } = require('./harness.cjs');

test(async ({ api, base, options, page, problems, step, worker }) => {
  const failures = [];
  // Reports every broken case instead of stopping at the first.
  const check = async (name, run) => {
    try {
      await run();
      step(name);
    } catch (e) {
      failures.push(name);
      console.log(`✗ ${name}: ${e.message.split('\n').slice(0, 6).join(' ')}`);
    }
  };

  await worker.evaluate((baseUrl) => chrome.storage.local.set({
    settings: { consent: true, myLang: 'zh-Hans', provider: 'openai', openai: { baseUrl, key: 'k', model: 'm' } },
    autoSend: true,
  }), base);

  const bar = page.locator('.lb-bar');
  const box = page.locator('#box');
  const draft = () => page.evaluate(() => window.draftText());
  const sent = () => page.evaluate(() => window.sent.splice(0));
  const draftIs = (text) => eventually(async () => assert.equal(await draft(), text), 'draft');
  const open = async (title, list) => {
    await page.evaluate(([name, all]) => window.openChat(name, all), [title, list]);
    await sent();
    await eventually(async () => assert.equal(await bar.locator('.lb-toggle input').count(), 2), 'bar');
  };
  const spanish = (name) => [{ id: `3B${name}`, sender: name, text: 'Hola, buenos días, ¿cómo están ustedes hoy? Quería preguntar por mi pedido de la semana pasada' }];
  const fresh = async () => {
    api.status = 200;
    api.delay = 0;
    api.requests.length = 0;
    await open('Maria', MARIA);
    await box.click();
  };

  await check('Enter straight after opening a chat does not send the original', async () => {
    await page.evaluate((list) => window.openChat('Maria', list), MARIA);
    await box.click();
    await page.keyboard.insertText('谢谢');
    await box.press('Enter');
    assert.deepEqual(await sent(), []);
    await draftIs('¡Gracias!'); // goes on by itself once the chat has loaded
    assert.deepEqual(await sent(), []);
  });

  await check('holding Enter down translates but does not send', async () => {
    await fresh();
    await page.keyboard.insertText('谢谢');
    await page.keyboard.down('Enter');
    await draftIs('¡Gracias!');
    await page.keyboard.down('Enter'); // a repeat, since the key was not released
    await page.keyboard.up('Enter');
    assert.deepEqual(await sent(), []);
    await page.keyboard.press('Enter');
    assert.deepEqual(await sent(), ['¡Gracias!']);
  });

  await check('a text that ends with a finished mention is translated', async () => {
    await fresh();
    await page.keyboard.insertText('你好 @小王 ');
    await box.press('Enter');
    assert.deepEqual(await sent(), []);
    await draftIs('[你好 @小王]');
  });

  await check('Enter still picks a mention from the list', async () => {
    await fresh();
    await page.keyboard.insertText('你好 @小');
    await box.press('Enter');
    assert.equal(api.requests.length, 0);
  });

  await check('after a failure, a changed text is translated, not sent', async () => {
    await fresh();
    api.status = 401;
    await page.keyboard.insertText('你好');
    await box.press('Enter');
    await bar.locator('.lb-error').waitFor();
    api.status = 200;
    await box.press('End');
    await page.keyboard.insertText('吗');
    await eventually(async () => assert.equal(await bar.locator('.lb-notice').count(), 0), 'old notice gone');
    await box.press('Enter');
    await draftIs('[你好吗]');
    assert.deepEqual(await sent(), []);
  });

  await check('a slow translation in one chat does not block or change another', async () => {
    await fresh();
    api.delay = 2500;
    await page.keyboard.insertText('很慢的一句');
    await box.press('Enter');
    await page.waitForTimeout(100);
    api.delay = 0;
    await open('Luis', spanish('Luis'));
    await box.click();
    await page.keyboard.insertText('谢谢');
    const start = Date.now();
    await box.press('Enter');
    await draftIs('¡Gracias!');
    assert.ok(Date.now() - start < 1200, 'the other chat had to wait');
    await page.waitForTimeout(2500);
    assert.equal(await draft(), '¡Gracias!');
    await box.press('Enter');
    assert.deepEqual(await sent(), ['¡Gracias!']);
  });

  await check("the contact's language is recognised from short messages", async () => {
    const chats = { ar: 'هل ردوا على رسالتك؟', ru: 'Привет, как дела?', ko: '안녕하세요', en: 'Hi, can you send me the price list please? https://example.com/x' };
    for (const [lang, text] of Object.entries(chats)) {
      await open(lang, [{ id: `3D${lang}`, sender: lang, text }]);
      await box.click();
      await page.keyboard.insertText('谢谢');
      await box.press('Enter');
      await eventually(async () => assert.equal(await bar.locator('select').inputValue(), lang), lang);
      await draftIs('¡Gracias!');
    }
  });

  await check('with an unknown language nothing is sent until the second Enter', async () => {
    await open('Nuevo', [{ id: '3E1', sender: 'Nuevo', text: 'ok' }]);
    await box.click();
    await page.keyboard.insertText('谢谢');
    await box.press('Enter');
    await bar.locator('.lb-error').waitFor();
    assert.deepEqual(await sent(), []);
    await box.press('Enter');
    assert.deepEqual(await sent(), ['谢谢']);
  });

  await check('old and surplus translations are removed from this device', async () => {
    const left = await options.evaluate(async () => {
      const cache = await import('../lib/cache.js');
      await cache.cacheClear();
      await cache.cachePut('new', 'x');
      const db = await new Promise((r) => { const q = indexedDB.open('translations', 1); q.onsuccess = () => r(q.result); });
      const items = db.transaction('items', 'readwrite').objectStore('items');
      const day = 24 * 60 * 60 * 1000;
      items.put({ id: 'old', text: 'x', at: Date.now() - 31 * day });
      for (let i = 0; i < 5100; i += 1) items.put({ id: `n${i}`, text: 'x', at: Date.now() - day + i });
      await new Promise((r) => { items.transaction.oncomplete = r; });
      await cache.cachePrune();
      const q = db.transaction('items').objectStore('items').count();
      const count = await new Promise((r) => { q.onsuccess = () => r(q.result); });
      return { count, old: await cache.cacheGet('old'), first: await cache.cacheGet('n0'), fresh: await cache.cacheGet('new') };
    });
    assert.deepEqual(left, { count: 5000, old: null, first: null, fresh: 'x' });
  });

  await check('a long chat opens without freezing the page', async () => {
    await page.evaluate(() => {
      window.busy = 0;
      let last = performance.now();
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = () => {
        const now = performance.now();
        if (now - last > 10) window.busy += now - last;
        last = now;
        if (!window.stopBusy) port2.postMessage(0);
      };
      port2.postMessage(0);
    });
    await open('Largo', Array.from({ length: 200 }, (_, i) => ({
      id: `3C${i}`, sender: 'Largo', out: i % 3 === 0, text: `Hola, este es el mensaje número ${i} de una conversación larga`,
    })));
    await page.waitForTimeout(1500);
    const busy = await page.evaluate(() => { window.stopBusy = true; return Math.round(window.busy); });
    console.log(`  busy for ${busy} ms`);
    assert.ok(busy < 700, `busy for ${busy} ms`);
  });

  const before = [...problems];
  await check('after the extension is updated, the open page can still send', async () => {
    await fresh();
    await worker.evaluate(() => chrome.runtime.reload()).catch(() => {});
    await page.waitForTimeout(1500);
    await box.click();
    await page.keyboard.insertText('谢谢');
    await box.press('Enter');
    await page.waitForTimeout(300);
    if (await draft()) await box.press('Enter');
    assert.deepEqual(await sent(), ['谢谢']);
    assert.match(await bar.textContent(), /刷新页面/);
    assert.deepEqual(problems.slice(before.length), []);
  });

  assert.deepEqual(before, []);
  assert.deepEqual(failures, []);
});
