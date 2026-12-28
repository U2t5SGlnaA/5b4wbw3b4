// Makes the images for the Chrome Web Store from the running extension:
//   UI_LANG=zh-CN node store/make-images.cjs     screenshots with a Chinese UI
//   UI_LANG=en node store/make-images.cjs        the same in English
//   node store/make-images.cjs tiles             icon and promo tiles
// The chat page is the stand-in from tests/, with invented people and messages.
const fs = require('node:fs');
const path = require('node:path');

const OUT = path.join(__dirname, 'images');
const ICONS = path.join(__dirname, '../extension/icons');
const svg = fs.readFileSync(path.join(ICONS, 'icon.svg'), 'utf8');
const FONT = 'Inter, "Noto Sans SC", "Noto Sans CJK SC", system-ui, sans-serif';
const BAND = 120;

async function tiles() {
  const { chromium } = require('playwright');
  const browser = await chromium.launch();
  const draw = async (file, width, height, html, transparent = false) => {
    const page = await browser.newPage({ viewport: { width, height } });
    await page.setContent(`<style>*{box-sizing:border-box;margin:0}body{width:${width}px;height:${height}px;overflow:hidden;font-family:${FONT}}svg{display:block;width:100%;height:100%}</style>${html}`);
    await page.screenshot({ path: file, omitBackground: transparent });
    await page.close();
  };
  // The store asks for 96 px of artwork inside 128 px.
  await draw(path.join(ICONS, 'icon128.png'), 128, 128, `<div style="padding:12px;height:128px">${svg}</div>`, true);

  const bubble = (text, x, y, size, color, ink, tail) => `<div style="position:absolute;left:${x}%;top:${y}%;padding:.42em .8em .5em;border-radius:.75em;border-bottom-${tail}-radius:.12em;background:${color};color:${ink};font-size:${size}px;font-weight:650;line-height:1.25">${text}</div>`;
  const scene = (k) => `<div style="position:relative;width:100%;height:100%;background:#4f5bd5">
    ${bubble('你好', 9, 13, 40 * k, '#fff', '#2b3392', 'left')}
    ${bubble('Hola', 54, 27, 46 * k, '#ffb347', '#3a2a10', 'right')}
    ${bubble('مرحبا', 14, 55, 44 * k, '#dfe2ff', '#2b3392', 'left')}
    ${bubble('Hello', 60, 66, 32 * k, '#fff', '#2b3392', 'right')}</div>`;
  await draw(path.join(OUT, 'promo-small-440x280.png'), 440, 280, scene(1));
  await draw(path.join(OUT, 'promo-marquee-1400x560.png'), 1400, 560, scene(2.1));
  await browser.close();
}

const zh = (process.env.UI_LANG ?? 'zh-CN').startsWith('zh');
const L = zh ? {
  dir: 'zh', myLang: 'zh-Hans', langs: ['es', 'ar', 'en'],
  titles: ['外语消息，直接看懂', '用中文写，发出去是对方的语言', '每个对话记住自己的语言', '用你自己的 AI 或 DeepL key', '收和发，分开设置'],
  subs: ['译文就在原文下面，自动翻译或点一下再翻', '第一次按 Enter 翻译，检查后再按一次发送', '常用语言在设置里添加，聊天里随手切换', '请求直接发给你选的服务，中间没有别的服务器', '翻译成什么语言、要不要自动，都由你决定'],
  draft: '样品今天寄出，单号稍后发你', draftOut: 'Las muestras salen hoy; en breve te paso el número de seguimiento.',
  t: {
    'Hola, ¿recibiste mi pedido de 200 tazas?': '你好，收到我那 200 个杯子的订单了吗？',
    'Sí, ya está confirmado. Entrega en 12 días.': '收到，已经确认了，12 天交货。',
    '¿Puedes mandarme muestras antes del viernes?': '周五之前能寄样品给我吗？',
    'Perfecto, muchas gracias por la ayuda 🙌': '太好了，非常感谢你的帮助 🙌',
    'السلام عليكم، هل الشحنة جاهزة؟': '你好，货准备好了吗？',
    'نعم، ستغادر المستودع غدًا صباحًا.': '好了，明天早上出库。',
    'ممتاز، أرسل لي الفاتورة من فضلك.': '很好，请把发票发给我。',
  },
} : {
  dir: 'en', myLang: 'en', langs: ['es', 'ar', 'fr'],
  titles: ['Read every message in your language', 'Write in yours, send in theirs', 'Each chat keeps its own language', 'Bring your own AI or DeepL key', 'Reading and writing, set separately'],
  subs: ['The translation sits right under the original, automatic or on click', 'Enter translates your text. Check it, then press Enter again to send', 'Add the languages you use, then switch between them in the chat', 'Requests go straight to the service you choose, with no server in between', 'You decide which language to use and what happens automatically'],
  draft: 'The samples ship today, I will send you the tracking number soon', draftOut: 'Las muestras salen hoy; en breve te paso el número de seguimiento.',
  t: {
    'Hola, ¿recibiste mi pedido de 200 tazas?': 'Hi, did you get my order for 200 mugs?',
    'Sí, ya está confirmado. Entrega en 12 días.': 'Yes, it’s confirmed. Delivery in 12 days.',
    '¿Puedes mandarme muestras antes del viernes?': 'Can you send me samples before Friday?',
    'Perfecto, muchas gracias por la ayuda 🙌': 'Perfect, thanks a lot for your help 🙌',
    'السلام عليكم، هل الشحنة جاهزة؟': 'Hello, is the shipment ready?',
    'نعم، ستغادر المستودع غدًا صباحًا.': 'Yes, it leaves the warehouse tomorrow morning.',
    'ممتاز، أرسل لي الفاتورة من فضلك.': 'Great, please send me the invoice.',
  },
};

const line = (name) => (text, i) => ({ id: `5${name}${i}`, out: i === 1, sender: i === 1 ? 'Me' : name, text, time: `10:${24 + i * 3}` });
const [s1, s2, s3, s4, a1, a2, a3] = Object.keys(L.t);
const CARLOS = [s1, s2, s3, s4].map(line('Carlos'));
const OMAR = [a1, a2, a3].map(line('Omar'));

// A side list and a tidier look for the stand-in page.
const DRESS = `
  body { display: grid; grid-template-columns: 300px 1fr; font-size: 15px; }
  #side { background: #fff; border-right: 1px solid #e3e3ea; padding: 14px 10px; }
  .dark #side { background: #161717; border-color: #2c2e2e; }
  #side div { display: flex; align-items: center; gap: 12px; padding: 11px 10px; border-radius: 12px; }
  #side div.on { background: #f1f1f5; } .dark #side div.on { background: #2a2c2c; }
  #side i, header::before { flex: none; width: 40px; height: 40px; border-radius: 50%; background: var(--c); }
  #side b { display: block; font-weight: 600; } #side span { opacity: .6; font-size: 13px; }
  header { display: grid; grid-template-columns: auto 1fr; column-gap: 12px; align-items: center; border-bottom: 1px solid #0001; }
  header::before { content: ""; grid-row: span 2; }
  header br { display: none; } header span:first-of-type { font-weight: 600; } header span:last-of-type { opacity: .6; font-size: 13px; }
  #main { background: #f3f1f6; } .message, .bubble { font-size: 15px; } #scroll { padding: 26px 40px; } .line { margin-bottom: 12px; }
  .out .bubble { background: #dfe9ff; } .dark .out .bubble { background: #27386b; }
  .selectable-text[dir=rtl] { display: block; } .dark .in .bubble { background: #2a2c2c; }
  .floating .composer > button { background: #4f5bd5; color: #fff; } .composer > button::before { content: "➤"; font-size: 17px; } #down { display: none; }`;
const PEOPLE = [['Carlos', '#f0a35e'], ['Omar', '#5aa9a0'], ['Anna', '#c77dbb'], ['Yuki', '#7d8fe0'], ['Pierre', '#d97a7a']];

async function screenshots() {
  const { eventually, test } = require('../tests/harness.cjs');
  fs.mkdirSync(path.join(OUT, L.dir), { recursive: true });
  await test(async ({ api, base, context, options, page, worker }) => {
    Object.assign(api.dictionary, L.t, { [L.draft]: L.draftOut });
    await worker.evaluate(([baseUrl, myLang, sendLangs]) => chrome.storage.local.set({
      settings: { consent: true, myLang, provider: 'openai', openai: { baseUrl, key: 'k', model: 'm' } }, auto: true, autoSend: true, sendLangs,
    }), [base, L.myLang, L.langs]);

    const maker = await context.newPage();
    await maker.setViewportSize({ width: 1280, height: 800 });
    const size = { width: 1280, height: 800 - BAND };
    const save = async (source, n) => {
      await source.bringToFront(); // animations stand still in a background tab
      await source.waitForTimeout(400);
      const shot = (await source.screenshot({ scale: 'css' })).toString('base64');
      await maker.setContent(`<style>*{box-sizing:border-box;margin:0}body{font-family:${FONT};background:#4f5bd5;color:#fff}
        div{height:${BAND}px;padding:0 48px;display:flex;flex-direction:column;justify-content:center;gap:5px}
        h1{font-size:33px;line-height:1.2;font-weight:700;letter-spacing:-.01em}p{font-size:18px;opacity:.88}img{display:block}</style>
        <div><h1>${L.titles[n - 1]}</h1><p>${L.subs[n - 1]}</p></div><img width="1280" src="data:image/png;base64,${shot}">`);
      await maker.waitForFunction(() => document.images[0].complete);
      await maker.screenshot({ path: path.join(OUT, L.dir, `${n}.png`), scale: 'css' });
    };

    await page.setViewportSize(size);
    await page.addStyleTag({ content: DRESS });
    const open = async (name, list, done) => {
      await page.bringToFront();
      await page.evaluate(([who, all, people]) => {
        document.querySelector('#side')?.remove();
        const side = document.createElement('aside');
        side.id = 'side';
        side.innerHTML = people.map(([n, c]) => `<div class="${n === who ? 'on' : ''}" style="--c:${c}"><i></i><p style="margin:0"><b>${n}</b></p></div>`).join('');
        document.body.prepend(side);
        window.openChat(who, all);
        for (const text of document.querySelectorAll('.selectable-text')) if (/\p{Script=Arabic}/u.test(text.textContent)) Object.assign(text, { dir: 'rtl', lang: 'ar' });
        document.querySelector('header').style.setProperty('--c', people.find(([n]) => n === who)[1]);
      }, [name, list, PEOPLE]);
      await eventually(async () => {
        const count = await page.locator('.lb-msg[data-status=done]').count();
        if (count !== done) throw new Error(`${count} translated`);
      }, name);
      await page.waitForTimeout(400);
    };
    await open('Carlos', CARLOS, 4);
    await save(page, 1);

    await page.locator('#box').click();
    await page.keyboard.insertText(L.draft);
    await page.locator('#box').press('Enter');
    await page.locator('.lb-notice').waitFor();
    await page.waitForTimeout(400);
    await save(page, 2);

    await page.evaluate(() => document.body.classList.add('dark'));
    await open('Omar', OMAR, 3);
    await page.locator('.lb-select').selectOption('ar');
    await page.waitForTimeout(400);
    await save(page, 3);

    await options.setViewportSize(size);
    await options.reload();
    await options.selectOption('#preset', { index: 1 });
    await options.fill('#key', 'xxxxxxxxxxxxxxxxxxxxxxxx');
    await options.fill('#model', 'deepseek-chat');
    await options.evaluate(() => { document.body.style.zoom = 1.08; document.activeElement.blur(); scrollTo(0, 0); });
    await save(options, 4);
    await options.evaluate(() => document.querySelector('h2').scrollIntoView());
    await options.evaluate(() => scrollBy(0, -16));
    await save(options, 5);
  });
}

(process.argv[2] === 'tiles' ? tiles() : screenshots()).catch((e) => { console.error(e); process.exit(1); });
