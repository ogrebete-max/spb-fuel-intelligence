// A tap on a pin of a phone's map screen (28 Dec 2026).
//
// The owner: «по карте тапали, и она как-то скидывается… при тапании она куда-то
// вообще в сторону вытаскивает». A tap opened Leaflet's popup, and Leaflet moved
// the map to fit the popup in: a pin near the edge dragged the whole city 110 px
// aside, and the popup's first line lay under the grades with its «×» under «⌖».
// Now the station goes on a card at the edge of the map and the map stays put.
// Checked here, on an iPhone (WebKit) and an Android (Chromium): for pins at
// the top, the bottom and the middle of the map the centre does not move, the
// card lies wholly between the grades and the bottom bar and not over its pin,
// that pin alone is marked; another pin changes the card, a tap on the map or
// «✕» puts it away, «Открыть и отметить» opens the station, another grade
// rewrites the card, the list puts it away. A map whose background does not
// load says so. On a computer the popup is as it was.
//   node e2e/map-card-ui.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { webkit, chromium, devices } from 'playwright';

const SITE = fileURLToPath(new URL('../site', import.meta.url));
const PORT = 9153;
const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'shots');
fs.mkdirSync(OUT, { recursive: true });
const HERE = { latitude: 59.9386, longitude: 30.3141, accuracy: 10 };

const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  if (url.pathname === '/config.js') {
    res.writeHead(200, { 'Content-Type': types['.js'] });
    res.end('window.SPBFI_REPORT_ENDPOINT = null; window.SPBFI_ANALYTICS_ENDPOINT = null;');
    return;
  }
  const file = path.join(SITE, decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
  fs.readFile(file, (error, data) => {
    if (error) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
});
await new Promise((resolve) => server.listen(PORT, resolve));

const failures = [];
const check = (label, condition) => { console.log(`${condition ? 'ok  ' : 'FAIL'} ${label}`); if (!condition) failures.push(label); };
const becomes = (page, fn, arg, timeout = 15000) => page.waitForFunction(fn, arg, { timeout }).then(() => true, () => false);

// Where the map is, and what lies over it.
const look = (page) => page.evaluate(() => {
  const centre = state.map.project(state.map.getCenter());
  const box = (selector) => {
    const element = document.querySelector(selector);
    if (!element || element.hidden || getComputedStyle(element).display === 'none') return null;
    const rect = element.getBoundingClientRect();
    return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
  };
  return {
    x: centre.x, y: centre.y, zoom: state.map.getZoom(), card: box('#mapCard'), top: box('#mapTop .map-grades'), bar: box('#modeBar'),
    plus: box('#map .leaflet-control-zoom'),
    id: state.mapCardId, picked: [...document.querySelectorAll('#map .fuel-pin.picked')].length, popup: !!document.querySelector('.leaflet-popup'),
    text: document.querySelector('#mapCard')?.textContent.replace(/\s+/g, ' ').trim() || '', width: innerWidth,
  };
});
// The pins in sight, clear of what lies over the map, with where each one's point is.
const pinsInSight = (page) => page.evaluate(() => {
  const top = document.querySelector('#mapTop .map-grades').getBoundingClientRect().bottom;
  const bar = document.querySelector('#modeBar').getBoundingClientRect().top;
  const card = document.querySelector('#mapCard');
  const over = card && !card.hidden ? card.getBoundingClientRect() : null;
  return [...mapPins.values()].map((pin) => {
    const box = pin.marker.getElement()?.querySelector('.fuel-marker')?.getBoundingClientRect();
    return box ? { id: pin.station.id, network: pin.station.network, x: box.left + box.width / 2, y: box.top + box.height / 2 } : null;
  }).filter((pin) => pin && pin.x > 14 && pin.x < innerWidth - 14 && pin.y > top + 14 && pin.y < bar - 14
    && !(over && pin.y > over.top - 14 && pin.y < over.bottom + 14));
});
// The pin nothing else lies over at its own point, nearest to where it is wanted.
const pickPin = async (page, want) => {
  const pins = await pinsInSight(page);
  pins.sort((a, b) => Math.hypot(a.x - want.x, a.y - want.y) - Math.hypot(b.x - want.x, b.y - want.y));
  for (const pin of pins.slice(0, 40)) {
    const onTop = await page.evaluate(({ x, y, id }) => {
      const hit = document.elementFromPoint(x, y)?.closest('.leaflet-marker-icon');
      return !!hit && mapPins.get(id)?.marker.getElement() === hit;
    }, pin);
    if (onTop) return pin;
  }
  return null;
};

async function phone(label, browserType, device) {
  console.log(`\n=== ${label}`);
  const browser = await browserType.launch();
  const context = await browser.newContext({ ...device, serviceWorkers: 'block', permissions: ['geolocation'], geolocation: HERE });
  await context.addInitScript(() => { try { localStorage.setItem('spbfi-start-v1', 'map'); } catch { /* no storage */ } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'load' });
  check('the map screen comes first, with the city on it', await becomes(page, () => document.body.classList.contains('map-screen')
    && state.mapStationsGrade === state.grade && document.querySelectorAll('#map .fuel-pin').length > 50, null, 40000));
  await page.evaluate(() => state.map.setView([59.94, 30.32], 11, { animate: false }));
  await page.waitForTimeout(1500);
  const size = await page.evaluate(() => ({ width: innerWidth, top: document.querySelector('#mapTop .map-grades').getBoundingClientRect().bottom, bar: document.querySelector('#modeBar').getBoundingClientRect().top }));
  const places = [
    ['near the top', { x: size.width - 40, y: size.top + 30 }],
    ['near the bottom', { x: 50, y: size.bar - 30 }],
    ['in the middle', { x: size.width / 2, y: (size.top + size.bar) / 2 }],
  ];
  let last = null;
  for (const [where, want] of places) {
    const rest = await look(page);
    const pin = await pickPin(page, want);
    check(`a pin ${where} to tap`, !!pin);
    if (!pin) continue;
    await page.touchscreen.tap(pin.x, pin.y);
    check(`${where}: the tap puts that station on the card`, await becomes(page, (id) => state.mapCardId === id && !document.querySelector('#mapCard').hidden, pin.id, 4000));
    await page.waitForTimeout(700);
    const now = await look(page);
    check(`${where}: the map has not moved (${(now.x - rest.x).toFixed(0)}, ${(now.y - rest.y).toFixed(0)} px)`, Math.abs(now.x - rest.x) < 1 && Math.abs(now.y - rest.y) < 1 && now.zoom === rest.zoom);
    check(`${where}: the card lies between the grades and the bottom bar, inside the screen`, !!now.card && now.card.top >= now.top.bottom - 1 && now.card.bottom <= now.bar.top + 1
      && now.card.left >= 0 && now.card.right <= now.width + 1);
    check(`${where}: the card is not over its own pin`, !!now.card && !(pin.y > now.card.top && pin.y < now.card.bottom));
    // «+» and «−» stand in the corner the card lies along.
    check(`${where}: «+» and «−» are clear of the card`, !!now.card && (!now.plus || now.plus.bottom <= now.card.top + 1 || now.plus.top >= now.card.bottom - 1));
    check(`${where}: that pin alone is marked, and no popup opened`, now.picked === 1 && !now.popup);
    check(`${where}: the card names the station and offers to open it («${now.text.slice(0, 60)}…»)`, now.text.includes('Открыть и отметить') && /АИ-95|95/.test(now.text));
    await page.screenshot({ path: path.join(OUT, `map-card-${label}-${where.replace(/\s+/g, '-')}.png`) });
    last = pin;
  }

  // A tap on the map itself puts the card away.
  const free = await page.evaluate(() => {
    const top = document.querySelector('#mapTop .map-grades').getBoundingClientRect().bottom;
    const card = document.querySelector('#mapCard').getBoundingClientRect();
    const bar = document.querySelector('#modeBar').getBoundingClientRect().top;
    for (let y = top + 30; y < bar - 30; y += 12) {
      for (let x = 20; x < innerWidth - 70; x += 12) {
        if (y > card.top - 10 && y < card.bottom + 10) continue;
        const hit = document.elementFromPoint(x, y);
        if (hit && hit.closest('#map') && !hit.closest('.leaflet-marker-icon, .leaflet-control')) return { x, y };
      }
    }
    return null;
  });
  check('a bare place on the map to tap', !!free);
  if (free) {
    await page.touchscreen.tap(free.x, free.y);
    check('a tap on the map puts the card away', await becomes(page, () => !state.mapCardId && document.querySelector('#mapCard').hidden && !document.querySelector('#map .fuel-pin.picked'), null, 4000));
  }

  // «Открыть и отметить» opens that station; another grade rewrites the card.
  if (last) {
    const again = await pickPin(page, { x: size.width / 2, y: (size.top + size.bar) / 2 });
    await page.touchscreen.tap(again.x, again.y);
    await becomes(page, (id) => state.mapCardId === id, again.id, 4000);
    await page.click('#mapTop [data-map-grade="AI92"]');
    check('another grade rewrites the card for that grade', await becomes(page, () => state.grade === 'AI92' && state.mapStationsGrade === 'AI92'
      && document.querySelector('#mapCard .map-card-status')?.textContent.startsWith('АИ-92'), null, 15000));
    check('and the card is still about the same station', (await look(page)).id === again.id);
    await page.click('#mapCard [data-map-card-open]');
    check('«Открыть и отметить» opens the station', await becomes(page, () => document.querySelector('#detailDrawer')?.getAttribute('aria-hidden') === 'false'
      && !document.querySelector('#detailDrawer .loading-state'), null, 15000));
    await page.evaluate(() => closeDrawer());
    await page.click('#modeBar [data-screen="list"]');
    check('the list puts the card away', await becomes(page, () => !state.mapCardId && document.querySelector('#mapCard').hidden, null, 4000));
  }
  check(`no script errors${errors.length ? `: ${errors.join(' | ')}` : ''}`, errors.length === 0);
  await context.close();

  // The map's background does not load: the map says so, and takes it back.
  const dark = await browser.newContext({ ...device, serviceWorkers: 'block', permissions: ['geolocation'], geolocation: HERE });
  await dark.addInitScript(() => { try { localStorage.setItem('spbfi-start-v1', 'map'); } catch { /* no storage */ } });
  let blocked = true;
  await dark.route(/tile\.openstreetmap\.org/, (route) => (blocked ? route.abort() : route.fulfill({ status: 200, contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64') })));
  const page2 = await dark.newPage();
  await page2.goto(`http://localhost:${PORT}/`, { waitUntil: 'load' });
  check('with no background the map says what the matter is', await becomes(page2, () => document.body.classList.contains('map-screen')
    && !document.querySelector('#mapTilesNote').hidden && getComputedStyle(document.querySelector('#mapTilesNote')).display !== 'none', null, 40000));
  check('and the stations are on it all the same', await becomes(page2, () => document.querySelectorAll('#map .fuel-pin').length > 50, null, 30000));
  await page2.screenshot({ path: path.join(OUT, `map-card-${label}-no-background.png`) });
  blocked = false;
  await page2.evaluate(() => state.map.setView([59.99, 30.2], 12, { animate: false }));
  check('once the background loads again the line goes', await becomes(page2, () => document.querySelector('#mapTilesNote').hidden, null, 15000));
  await browser.close();
}

async function computer() {
  console.log('\n=== computer');
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block', permissions: ['geolocation'], geolocation: HERE });
  const page = await context.newPage();
  await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'load' });
  check('the list and the map side by side', await becomes(page, () => document.querySelectorAll('#stationList .station-card').length > 0 && mapPins.size > 0, null, 30000));
  await page.waitForTimeout(800);
  const id = await page.evaluate(() => {
    const pin = [...mapPins.values()].find((item) => state.map.getBounds().pad(-0.2).contains(item.marker.getLatLng())) || [...mapPins.values()][0];
    pin.marker.fire('click', { latlng: pin.marker.getLatLng() });
    return pin.station.id;
  });
  check('a click on a pin opens the popup, as before', await becomes(page, (station) => (document.querySelector('.leaflet-popup .popup-open')?.getAttribute('onclick') || '').includes(station), id, 4000));
  check('and no card', await page.evaluate(() => !state.mapCardId && getComputedStyle(document.querySelector('#mapCard')).display === 'none'));
  await browser.close();
}

await phone('iphone', webkit, devices['iPhone 13']);
await phone('android', chromium, devices['Pixel 7']);
await computer();
server.close();
console.log(failures.length ? `\n${failures.length} FAILED` : '\nAll map card checks passed.');
process.exit(failures.length ? 1 : 0);
