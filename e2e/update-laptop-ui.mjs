// A new build while the app is open, and the app opened again right after it
// (16 Sep 2026: the owner looked at the app on a computer minutes after a new
// build and saw the old one). The site answers as GitHub Pages does, letting a
// browser keep every file ten minutes, and the service worker is on. Coming
// back to the window finds the new build at once, and an app opened again
// starts on the new page without loading the old one first.
// Chromium as a laptop, WebKit as an iPhone.
//   node e2e/update-laptop-ui.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { webkit, chromium, devices } from 'playwright';

const SITE = fileURLToPath(new URL('../site', import.meta.url));
const PORT = 9111;
let build = 'build-a';
let slowPage = 0;
let workerSalt = '';
const pages = { served: 0 };
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const name = url.pathname === '/' ? '/index.html' : url.pathname;
  const headers = { 'Cache-Control': 'max-age=600' };
  if (name === '/config.js') {
    res.writeHead(200, { ...headers, 'Content-Type': types['.js'] });
    res.end('window.SPBFI_REPORT_ENDPOINT = null; window.SPBFI_ANALYTICS_ENDPOINT = null;');
    return;
  }
  const file = path.join(SITE, decodeURIComponent(name));
  fs.readFile(file, (error, data) => {
    if (error) { res.writeHead(404, headers); res.end(); return; }
    res.writeHead(200, { ...headers, 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
    if (name === '/index.html') {
      pages.served += 1;
      const page = data.toString('utf8').replace(/window\.SPBFI_BUILD = "[^"]*"/, `window.SPBFI_BUILD = "${build}"`);
      // A phone on a poor network: the page itself takes seconds to arrive.
      if (slowPage) setTimeout(() => res.end(page), slowPage);
      else res.end(page);
      return;
    }
    if (name === '/static-data/meta.json') {
      res.end(JSON.stringify({ ...JSON.parse(data.toString('utf8')), build }));
      return;
    }
    // The same worker in other bytes: a browser takes it for a new one.
    if (name === '/sw.js' && workerSalt) {
      res.end(`${data.toString('utf8')}\n// ${workerSalt}\n`);
      return;
    }
    res.end(data);
  });
});
await new Promise((resolve) => server.listen(PORT, resolve));

const failures = [];
const check = (label, condition) => { console.log(`${condition ? 'ok  ' : 'FAIL'} ${label}`); if (!condition) failures.push(label); };
const becomes = (page, fn, arg, timeout) => page.waitForFunction(fn, arg, { timeout }).then(() => true, () => false);
// Stands for the minute that has passed since the app last reloaded itself.
const aMinuteLater = (page) => page.evaluate(() => sessionStorage.removeItem('spbfi-auto-reload-at'));

async function run(label, browserType, device) {
  console.log(`\n=== ${label}`);
  build = 'build-a';
  const browser = await browserType.launch();
  const context = await browser.newContext({ ...device, serviceWorkers: 'allow' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'load' });
  await page.waitForSelector('.station-card', { timeout: 30000 });
  // The first visit installs the service worker, which takes the page over.
  let firstLoads = 0;
  page.on('load', () => { firstLoads += 1; });
  const controlled = await becomes(page, () => !!navigator.serviceWorker?.controller, null, 15000);
  await page.waitForLoadState('load');
  await page.waitForSelector('.station-card', { timeout: 30000 });
  await page.waitForTimeout(2500);
  console.log(`     (service worker in control: ${controlled})`);
  // The first worker takes over a page that already runs the newest code.
  check(`the first visit is not reloaded by the worker taking over (${firstLoads} more loads)`, firstLoads === 0);
  check('the bar stands on the glass, and nothing clips the page at its root', await page.evaluate(() => {
    const root = getComputedStyle(document.documentElement);
    const body = getComputedStyle(document.body);
    const shell = getComputedStyle(document.querySelector('.app-shell'));
    const glass = document.documentElement.style.getPropertyValue('--glass-bottom').trim();
    const bar = document.querySelector('#modeBar');
    // The bar is a phone's; a laptop has «Список | Карта» instead.
    const onGlass = getComputedStyle(bar).display === 'none' || Math.abs(bar.getBoundingClientRect().bottom - innerHeight) <= 1;
    return root.overflowX === 'visible' && body.overflowX === 'visible' && ['clip', 'hidden'].includes(shell.overflowX) && glass === '0px' && onGlass;
  }));

  // 1. The window stays open; a new build comes out; one comes back to the window.
  build = 'build-b';
  await aMinuteLater(page);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  check('coming back to the window finds the new build within seconds', await becomes(page, () => window.SPBFI_BUILD === 'build-b', null, 10000));
  await page.waitForSelector('.station-card', { timeout: 30000 });
  await page.close();

  // 2. Another build; the app is opened again within the ten minutes of caching.
  build = 'build-c';
  const before = pages.served;
  const again = await context.newPage();
  again.on('pageerror', (error) => errors.push(error.message));
  let loads = 0;
  again.on('load', () => { loads += 1; });
  const openedAt = Date.now();
  await again.goto(`http://localhost:${PORT}/`, { waitUntil: 'commit' });
  const shown = await again.waitForSelector('.station-card', { timeout: 30000 }).then(() => Date.now() - openedAt, () => null);
  // The app is on the glass at once, from the page kept for it, and it walks
  // onto the new build a few seconds later — never a blank screen at launch.
  check(`opened again, the app is on screen in ${shown} ms`, shown != null && shown < 5000);
  check('and it walks onto the new build by itself', await becomes(again, () => window.SPBFI_BUILD === 'build-c', null, 30000));
  check(`the site was asked for the page (${pages.served - before})`, pages.served - before >= 1);
  // 3. A phone on a poor network: the kept page goes on the glass at once, and
  // the app catches up with the new build by itself.
  build = 'build-d';
  slowPage = 6000;
  const slow = await context.newPage();
  slow.on('pageerror', (error) => errors.push(error.message));
  const started = Date.now();
  await slow.goto(`http://localhost:${PORT}/`, { waitUntil: 'commit' });
  const quick = await slow.waitForSelector('.station-card', { timeout: 30000 }).then(() => Date.now() - started, () => null);
  if (controlled) {
    check(`on a slow network the app is on the glass in ${quick} ms, not waiting the page out`, quick != null && quick < 5000);
  } else {
    console.log(`     (no service worker here; the slow page took ${quick} ms)`);
  }
  slowPage = 0;
  check(`and it lands on the new build by itself (${await slow.evaluate(() => window.SPBFI_BUILD)})`, await becomes(slow, () => window.SPBFI_BUILD === 'build-d', null, 30000));

  // 4. The worker is swapped under an open app with the very build it runs: an
  // iPhone does that to a home-screen app left alone for a week or two, and the
  // page used to reload a second after it opened (work log, 14 and 27 Dec 2026).
  if (controlled) {
    // The reload onto build-d is over first: its own «load» may still be on the way.
    await slow.waitForLoadState('load');
    await slow.waitForSelector('.station-card', { timeout: 30000 });
    await aMinuteLater(slow);
    await slow.evaluate(() => {
      window.samePage = true;
      navigator.serviceWorker.addEventListener('controllerchange', () => { sessionStorage.setItem('test-worker-swapped', '1'); });
    });
    workerSalt = `swapped-${Date.now()}`;
    await slow.evaluate(() => navigator.serviceWorker.getRegistration().then((registration) => registration.update()).then(() => true));
    const swapped = await becomes(slow, () => sessionStorage.getItem('test-worker-swapped') === '1', null, 20000);
    await slow.waitForTimeout(3000);
    const after = await slow.evaluate(() => ({ same: window.samePage === true, reloaded: !!sessionStorage.getItem('spbfi-auto-reload-at'), cards: !!document.querySelector('.station-card') }));
    check(`a worker swapped under the open app (${swapped}) leaves the page as it is (${JSON.stringify(after)})`,
      swapped && after.same && !after.reloaded && after.cards);
    workerSalt = '';
  }

  check(`no page errors (${errors.length})`, errors.length === 0);
  if (errors.length) console.log(errors.slice(0, 5).join('\n'));
  await browser.close();
}

try {
  await run('laptop · Chromium', chromium, { viewport: { width: 1440, height: 900 } });
  await run('iPhone · WebKit', webkit, devices['iPhone 13']);
} finally {
  server.close();
}
console.log(failures.length ? `\n${failures.length} FAILED` : '\nALL LAPTOP UPDATE CHECKS PASSED');
process.exit(failures.length ? 1 : 0);
