// The price where one looks for it (28 Dec 2026).
//
// With fuel at every station the price is what one station has over another, and
// it stood in the last grey line of a card. Checked on an iPhone (WebKit) and
// an Android (Chromium): the price is at the top of the card, paler when one
// feed alone gives it; «₽ Дешевле» puts the cheapest first and the stations said
// to be out of the grade last, and a second touch brings the old order back; the
// labels on the map carry the price; the line about the sources is one line and
// its names are in «Подробнее».
//   node e2e/price-ui.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { webkit, chromium, devices } from 'playwright';

const SITE = fileURLToPath(new URL('../site', import.meta.url));
const PORT = 9159;
const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'shots');
fs.mkdirSync(OUT, { recursive: true });

// Prices of this test's own: 60,00 to 79,90 by turns, every seventh station out
// of the grade and the cheapest of all, every ninth unknown and nearly as cheap,
// every eleventh without a price, every fifth price from one feed alone.
const bundle = JSON.parse(fs.readFileSync(path.join(SITE, 'static-data', 'stations-AI95.json'), 'utf8'));
bundle.stations.forEach((station, index) => {
  const out = index % 7 === 0;
  const unknown = !out && index % 9 === 0;
  Object.assign(station.grade, {
    status: out ? 'LIKELY_NOT' : unknown ? 'NO_FRESH_DATA' : 'CAN_REFUEL', label: out ? 'СКОРЕЕ НЕТ' : unknown ? 'НЕТ СВЕЖИХ ДАННЫХ' : 'МОЖНО ЗАПРАВИТЬСЯ', ttl_seconds: null,
    price_rub: out ? 50 : unknown ? 55 : index % 11 === 0 ? null : 60 + ((index * 37) % 200) / 10, price_sources: index % 5 === 0 ? 1 : 3,
  });
  delete station.grade.expires_at;
});
const served = JSON.stringify(bundle);
const failed = ['benzinest-full-aoi', 'gdebenzin24', 'tofuel-full-aoi'].map((name) => ({ name, error: 'timed out' }));

const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const send = (type, body) => { res.writeHead(200, { 'Content-Type': type }); res.end(body); };
  if (url.pathname === '/config.js') return send(types['.js'], 'window.SPBFI_REPORT_ENDPOINT = null; window.SPBFI_ANALYTICS_ENDPOINT = null;');
  if (url.pathname === '/static-data/stations-AI95.json') return send(types['.json'], served);
  const file = path.join(SITE, decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
  return fs.readFile(file, (error, data) => {
    if (error) { res.writeHead(404); res.end(); return; }
    if (url.pathname === '/static-data/meta.json') {
      send(types['.json'], JSON.stringify({ ...JSON.parse(data.toString('utf8')), snapshot_at: new Date().toISOString(), collectors: { total: 30, ok: 27, failed, quiet: [], off: [] } }));
      return;
    }
    send(types[path.extname(file)] || 'application/octet-stream', data);
  });
});
await new Promise((resolve) => server.listen(PORT, resolve));

const failures = [];

async function run(label, browserType, device) {
  const lines = [`\n=== ${label}`];
  const check = (text, ok) => { lines.push(`${ok ? 'ok  ' : 'FAIL'} ${text}`); if (!ok) failures.push(`${label}: ${text}`); };
  const browser = await browserType.launch();
  try {
    const context = await browser.newContext({ ...device, serviceWorkers: 'block', permissions: ['geolocation'], geolocation: { latitude: 59.9386, longitude: 30.3141, accuracy: 10 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const becomes = (fn, arg, timeout = 12000) => page.waitForFunction(fn, arg, { timeout }).then(() => true, () => false);
    await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'load' });
    check('the list is on screen near the phone', await becomes(() => state.searchScope === 'device' && state.stations.length > 20 && document.querySelectorAll('#stationList .station-card').length > 10));
    await page.waitForTimeout(700);

    // 1. The line about the sources.
    const banner = await page.evaluate(() => {
      const node = document.querySelector('#collectorBanner');
      return { height: Math.round(node.getBoundingClientRect().height), text: node.innerText.replace(/\s+/g, ' ').trim() };
    });
    check(`the sources take one line (${banner.height} px): «${banner.text}»`, banner.height > 20 && banner.height <= 56 && banner.text.includes('3 из 30') && banner.text.includes('Подробнее') && !banner.text.includes('benzinest'));
    await page.click('#collectorDetails');
    check('their names are in «Подробнее»', await becomes(() => /benzinest-full-aoi/.test(document.querySelector('#drawerContent').textContent)));
    await page.evaluate(() => closeDrawer());

    // 2. The price on a card.
    const cards = await page.evaluate(() => [...document.querySelectorAll('#stationList .station-card')].map((card) => {
      const station = state.stations.find((item) => item.id === card.dataset.nearbyStation);
      const price = card.querySelector('.price');
      const box = price.getBoundingClientRect();
      const whole = card.getBoundingClientRect();
      return { want: station.grade.price_rub, single: station.grade.price_sources < 2, text: price.textContent, unsure: price.classList.contains('unsure'), inside: !price.textContent || (box.right <= whole.right + 1 && box.left >= whole.left), size: parseFloat(getComputedStyle(price).fontSize) };
    }));
    const priced = cards.filter((card) => card.want != null);
    check(`${priced.length} of ${cards.length} cards carry their price in large figures, «${priced[0]?.text}»`, priced.length > 5 && priced.every((card) => card.text === `${card.want.toFixed(2).replace('.', ',')} ₽` && card.inside && card.size >= 16));
    check('a card without a price has none', cards.filter((card) => card.want == null).every((card) => card.text === ''));
    check('one feed’s price is paler', priced.every((card) => card.unsure === card.single));

    // 3. «₽ Дешевле».
    const order = () => page.evaluate(() => ({ sort: state.sort, select: document.querySelector('#sortSelect').value, active: document.querySelector('#statusStrip [data-cheap]').classList.contains('active'),
      rows: state.stations.map((item) => ({ out: item.grade.status === 'LIKELY_NOT', unknown: item.grade.status === 'NO_FRESH_DATA', price: item.grade.price_rub })) }));
    const before = await order();
    await page.click('#statusStrip [data-cheap]');
    check('«₽ Дешевле» sorts by price', await becomes(() => state.sort === 'price' && document.querySelector('#statusStrip [data-cheap]').classList.contains('active')));
    await page.waitForTimeout(500);
    const cheap = await order();
    const firstOut = cheap.rows.findIndex((row) => row.out);
    const firstUnknown = cheap.rows.findIndex((row) => row.unknown);
    const selling = cheap.rows.slice(0, firstUnknown);
    check(`the cheapest come first: ${selling.slice(0, 4).map((row) => row.price).join(', ')}…`, cheap.select === 'price' && selling.length > 5 && selling.every((row, index) => !index || (selling[index - 1].price ?? Infinity) <= (row.price ?? Infinity)));
    check('a lower price where nobody knows comes after them, where there is none — last of all', firstUnknown > 5 && firstOut > firstUnknown
      && selling.every((row) => !row.out) && cheap.rows.slice(firstUnknown, firstOut).every((row) => row.unknown) && cheap.rows.slice(firstOut).every((row) => row.out));
    await page.evaluate(() => document.querySelector('#statusStrip').scrollIntoView({ block: 'start' }));
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(OUT, `price-${label}-list.png`) });
    await page.click('#statusStrip [data-cheap]');
    check(`a second touch brings «${before.select}» back`, await becomes((was) => state.sort === was && document.querySelector('#sortSelect').value === was && !document.querySelector('#statusStrip [data-cheap]').classList.contains('active'), before.sort));

    // 4. The map's labels.
    await page.click('#modeBar [data-screen="map"]');
    await becomes(() => mapScreenOn() && state.mapStationsGrade === state.grade && mapPins.size > 10);
    await page.evaluate(() => state.map.setView([59.9386, 30.3141], 15, { animate: false }));
    check('close in, the labels carry the price', await becomes(() => {
      const pins = [...mapPins.values()].filter((pin) => pin.station.grade.price_rub != null && pin.station.grade.status !== 'LIKELY_NOT' && pin.marker.getElement()?.querySelector('.pin-label b'));
      return pins.length > 0 && pins.every((pin) => pin.marker.getElement().querySelector('.pin-label b').textContent.endsWith(`· ${pin.station.grade.price_rub.toFixed(2).replace('.', ',')} ₽`));
    }));
    check('beside a struck-out grade there is no price', await page.evaluate(() => {
      const pins = [...mapPins.values()].filter((pin) => pin.station.grade.status === 'LIKELY_NOT' && pin.marker.getElement()?.querySelector('.pin-label b'));
      return pins.every((pin) => !pin.marker.getElement().querySelector('.pin-label b').textContent.includes('₽')) && `${pins.length}`;
    }));
    await page.waitForTimeout(700);
    await page.screenshot({ path: path.join(OUT, `price-${label}-map.png`) });
    check(`no page errors (${errors.length}) ${errors.slice(0, 2).join(' | ')}`, errors.length === 0);
  } finally {
    await browser.close();
    console.log(lines.join('\n'));
  }
}

try {
  await Promise.all([run('iphone', webkit, devices['iPhone 13']), run('android', chromium, devices['Pixel 7'])]);
} finally {
  server.close();
}
console.log(failures.length ? `\n${failures.length} FAILED` : '\nAll price checks passed.');
process.exit(failures.length ? 1 : 0);
