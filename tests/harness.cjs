// Shared by the browser tests. Runs the real extension in Chromium against
// fixture.html, which is served as web.whatsapp.com, and a local stand-in for an
// AI model API. Needs Playwright. Set SHOTS=<dir> to keep screenshots.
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

const api = { requests: [], status: 200, delay: 0, dictionary: DICTIONARY };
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

async function run(suite) {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}/v1`;

  // The permission question cannot be answered by a test, so grant it up front.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skychat-'));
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
    const options = await eventually(() => {
      const found = context.pages().find((p) => p.url().includes('options.html'));
      assert.ok(found);
      return found;
    }, 'settings open after install');
    const page = await context.newPage();
    await page.goto('https://web.whatsapp.com/');
    await page.waitForFunction(() => window.ready);
    await suite({ api, base, context, options, page, problems, shot, step, worker });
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
}

module.exports = {
  MARIA,
  eventually,
  // Exiting also closes a browser left open by a failed set-up.
  test: (suite) => run(suite).then(() => process.exit(0), (e) => {
    console.error(e);
    process.exit(1);
  }),
};
