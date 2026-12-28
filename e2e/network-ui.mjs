// One network or all of them (28 Dec 2026).
//
// The owner: «хочу выбрать Лукойл, так Лукойл, Тебойл, так Тебойл,
// Газпромнефть, так Газпромнефть… именно выбор заправок и смотреть наличие на
// них бензина». Checked on an iPhone (WebKit) and an Android (Chromium), with
// the phone standing at another network's station:
// - spellings of one network are one choice, owners are never merged;
// - the list, its count and its status chips, the map and the navigator all
//   keep to the chosen network, each says which, and each has one touch back to
//   all of them; the choice outlives a reload; «Сбросить все фильтры» drops it;
// - «Вы у АЗС» and «Вы на АЗС» still name the station the phone stands at,
//   whatever its network, and a mark made there reaches the club's server;
// - the navigator never calls «нет» of one network «нет ни на одной заправке».
//   node e2e/network-ui.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { webkit, chromium, devices } from 'playwright';
import worker from '../worker/spbfi-reports.js';

const SITE = fileURLToPath(new URL('../site', import.meta.url));
const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'shots');
fs.mkdirSync(OUT, { recursive: true });

const failures = [];

// ---- the app's own table of spellings
const app = fs.readFileSync(path.join(SITE, 'app.js'), 'utf8');
const { networkKey } = new Function(`${app.slice(app.indexOf('const NETWORK_OTHER'), app.indexOf('function networkName'))}; return { networkKey };`)();
const SPELT = {
  Лукойл: 'lukoil', LUKOIL: 'lukoil', ЛУКОЙЛ: 'lukoil', 'Лукойл, АЗС': 'lukoil', Teboil: 'teboil', Тебойл: 'teboil', Тебоил: 'teboil',
  Газпромнефть: 'gpn', 'Газпром нефть': 'gpn', Роснефть: 'rosneft', rosneft: 'rosneft', Татнефть: 'tatneft', TATNEFT: 'tatneft',
  Киришиавтосервис: 'kirishi', 'ООО Киришиавтосервис': 'kirishi', Сургутнефтегаз: 'surgut', Deko: 'deko', 'Deko, автоматическая АЗС': 'deko',
  // Not the same sign over the road, whoever owns them.
  Газпром: 'other', gazprom: 'other', Neste: 'other', 'Кириши Авто Маркет': 'other', Кириши: 'other', 'Сургут-сервис': 'other', other: 'other', АЗС: 'other', '': 'other',
};
const wrong = Object.entries(SPELT).filter(([name, key]) => networkKey(name) !== key).map(([name, key]) => `${name}: ${networkKey(name)}, not ${key}`);
console.log(`${wrong.length ? 'FAIL' : 'ok  '} ${Object.keys(SPELT).length} spellings go to their networks${wrong.length ? `: ${wrong.join('; ')}` : ''}`);
if (wrong.length) failures.push('spellings');

// ---- a Роснефть to stand at: nothing else within 350 m, Лукойл in reach
const RAD = Math.PI / 180;
const metresBetween = (a, b) => {
  const v = Math.sin(((b.lat - a.lat) * RAD) / 2) ** 2 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(((b.lon - a.lon) * RAD) / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(v), Math.sqrt(1 - v));
};
const bundle = (grade) => JSON.parse(fs.readFileSync(path.join(SITE, 'static-data', `stations-${grade}.json`), 'utf8'));
const STATIONS = bundle('AI95').stations.filter((item) => item.location);
const HERE = STATIONS.find((station) => networkKey(station.network) === 'rosneft' && (station.source_count || 0) > 1
  && !STATIONS.some((item) => item !== station && metresBetween(station.location, item.location) < 350)
  && STATIONS.filter((item) => networkKey(item.network) === 'lukoil' && metresBetween(station.location, item.location) < 5000).length >= 3);
if (!HERE) {
  console.log('FAIL no Роснефть in site/static-data stands alone with Лукойл around');
  process.exit(1);
}
const LUKOIL_TOTAL = STATIONS.filter((item) => networkKey(item.network) === 'lukoil').length;
console.log(`the phone stands at ${HERE.network}, ${HERE.address}`);

// The build's answers are days old. Fresh ones are served here: no 95 at any
// Лукойл, 95 everywhere else, and they do not run out.
const served = Object.fromEntries(['AI92', 'AI95', 'AI98', 'AI100', 'DT'].map((grade) => {
  const data = bundle(grade);
  data.stations.forEach((station) => {
    const no = networkKey(station.network) === 'lukoil';
    Object.assign(station.grade, { status: no ? 'LIKELY_NOT' : 'CAN_REFUEL', label: no ? 'СКОРЕЕ НЕТ' : 'МОЖНО ЗАПРАВИТЬСЯ', ttl_seconds: null });
    delete station.grade.expires_at;
    delete station.grade.advice;
  });
  return [`/static-data/stations-${grade}.json`, JSON.stringify(data)];
}));

class MemoryKV {
  constructor() { this.values = new Map(); }
  async get(key, options) { const v = this.values.get(key); return v == null ? null : options?.type === 'json' ? JSON.parse(v) : v; }
  async put(key, value) { this.values.set(key, String(value)); }
}
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };

async function serve(sitePort, workerPort) {
  const env = { REPORTS: new MemoryKV(), ORIGIN: `http://localhost:${sitePort}` };
  const site = http.createServer((req, res) => {
    const url = new URL(req.url, `http://localhost:${sitePort}`);
    if (url.pathname === '/config.js') {
      res.writeHead(200, { 'Content-Type': types['.js'] });
      res.end(`window.SPBFI_REPORT_ENDPOINT = 'http://localhost:${workerPort}'; window.SPBFI_ANALYTICS_ENDPOINT = null;`);
      return;
    }
    if (served[url.pathname]) {
      res.writeHead(200, { 'Content-Type': types['.json'] });
      res.end(served[url.pathname]);
      return;
    }
    const file = path.join(SITE, decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
    fs.readFile(file, (error, data) => {
      if (error) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
      // A snapshot of this minute, or the navigator says «Данные устарели».
      if (url.pathname === '/static-data/meta.json') res.end(JSON.stringify({ ...JSON.parse(data.toString('utf8')), snapshot_at: startedAt }));
      else res.end(data);
    });
  });
  const club = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const request = new Request(`http://localhost:${workerPort}${req.url}`, {
      method: req.method, headers: req.headers, body: ['GET', 'HEAD', 'OPTIONS'].includes(req.method) ? undefined : Buffer.concat(chunks),
    });
    const pending = [];
    const response = await worker.fetch(request, env, { waitUntil: (p) => pending.push(p) });
    await Promise.all(pending);
    const headers = Object.fromEntries(response.headers);
    delete headers['content-length'];
    res.writeHead(response.status, headers);
    res.end(Buffer.from(await response.arrayBuffer()));
  });
  await new Promise((resolve) => site.listen(sitePort, resolve));
  await new Promise((resolve) => club.listen(workerPort, resolve));
  const reports = async () => (await (await worker.fetch(new Request(`http://localhost:${workerPort}/reports`), env, { waitUntil() {} })).json()).reports;
  return { reports, close: () => { site.close(); club.close(); } };
}
const startedAt = new Date().toISOString();

async function run(label, browserType, device, sitePort) {
  // The two phones run side by side; each prints its own lines at the end.
  const lines = [`\n=== ${label}`];
  const check = (text, ok) => { lines.push(`${ok ? 'ok  ' : 'FAIL'} ${text}`); if (!ok) failures.push(`${label}: ${text}`); };
  const servers = await serve(sitePort, sitePort + 1);
  const browser = await browserType.launch();
  try {
    const at = { latitude: HERE.location.lat + 25 / 111320, longitude: HERE.location.lon, accuracy: 10 };
    const context = await browser.newContext({ ...device, serviceWorkers: 'block', permissions: ['geolocation'], geolocation: at });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const becomes = (fn, arg, timeout = 12000) => page.waitForFunction(fn, arg, { timeout }).then(() => true, () => false);
    const tap = (selector) => page.click(selector, { timeout: 6000 }).then(() => true, (error) => { lines.push(`     (no tap on ${selector}: ${error.message.split('\n')[0]})`); return false; });
    const shot = (name) => page.screenshot({ path: path.join(OUT, `network-${label}-${name}.png`) });
    const settled = () => becomes(() => state.listLoaded && document.querySelectorAll('#stationList .station-card, #stationList .empty-state').length > 0);
    const list = () => page.evaluate(() => ({
      total: state.total, keys: [...new Set(state.stations.map((item) => networkKey(item.network)))], button: document.querySelector('#networkButton').textContent.trim(),
      reset: !document.querySelector('#networkReset').hidden,
      chips: [...document.querySelectorAll('#statusStrip [data-status]')].reduce((sum, chip) => sum + Number(chip.textContent.split('·').pop().replace(/\D/g, '')), 0),
    }));
    const pick = async (key) => {
      if (!await becomes((wanted) => !!document.querySelector(`#networkList [data-network="${wanted}"]`) && /АЗС/.test(document.querySelector('#networkList')?.textContent || ''), key)) return false;
      return tap(`#networkList [data-network="${key}"]`);
    };
    await page.goto(`http://localhost:${sitePort}/`, { waitUntil: 'load' });

    // 1. The list.
    check('the list is on screen near the phone', await settled() && await becomes(() => state.searchScope === 'device' && state.stations.length > 5));
    const all = await list();
    check(`to begin with, all networks (${all.keys.length}), «${all.button}», nothing to reset`, all.keys.length > 2 && all.button.includes('все сети') && !all.reset);
    await tap('#networkButton');
    check('the button opens the networks with a count for each', await becomes(() => document.querySelectorAll('#networkList .network-option').length >= 6 && /\d+ АЗС/.test(document.querySelector('#networkList [data-network="lukoil"]')?.textContent || '')));
    const offer = await page.evaluate(() => [...document.querySelectorAll('#networkList .network-option')].map((item) => item.textContent.replace(/\s+/g, ' ').trim()));
    check(`it says where the grade is on sale: «${offer[1]}», «${offer.find((text) => text.startsWith('Лукойл'))}»`, offer[0].startsWith('Все сети') && offer.some((text) => text.startsWith('Лукойл') && text.includes('«есть» нет')) && offer.some((text) => text.includes('есть на ')));
    await page.waitForTimeout(400);
    await shot('1-choice');
    check('Лукойл is chosen', await pick('lukoil') && await becomes(() => state.network === 'lukoil' && state.stations.length > 0 && state.stations.every((item) => networkKey(item.network) === 'lukoil')));
    await page.waitForTimeout(600);
    const near = await list();
    check(`the list holds Лукойл alone: ${near.total}, «${near.button}», «✕» beside it`, near.keys.join() === 'lukoil' && near.button.includes('Лукойл') && near.reset);
    check(`the status chips count that network alone (${near.chips} of ${near.total})`, near.chips === near.total);
    check('the choice has closed', await page.evaluate(() => !document.querySelector('#detailDrawer').classList.contains('open')));

    // 2. «Вы у АЗС»: the phone stands at a Роснефть all the same.
    const herePanel = `#herePanel .mark-composer[data-compose-station="${HERE.id}"]`;
    check('«Вы у АЗС» still names the station the phone stands at', await becomes((selector) => !document.querySelector('#herePanel').hidden && !!document.querySelector(selector), herePanel));
    await shot('2-list');
    await tap(`${herePanel} [data-quick-grade="AI95"]`);
    await tap(`${herePanel} .compose-send`);
    let sent = [];
    for (const end = Date.now() + 9000; Date.now() < end && !sent.length;) {
      await page.waitForTimeout(300);
      sent = (await servers.reports()).filter((item) => (item.station || item.station_id || item.stationId) === HERE.id || JSON.stringify(item).includes(HERE.id));
    }
    check(`a mark made there reaches the club (${sent.length})`, sent.length > 0);

    // 3. It outlives a reload, holds for the whole city, and is named among the filters.
    await page.reload({ waitUntil: 'load' });
    check('after a reload it is still Лукойл', await settled() && await becomes(() => state.stations.length > 0 && state.stations.every((item) => networkKey(item.network) === 'lukoil')) && (await list()).button.includes('Лукойл'));
    await becomes(() => state.searchScope === 'device');
    await page.evaluate(() => { clearSearchScope(); });
    check(`the whole city has every Лукойл (${LUKOIL_TOTAL})`, await becomes((total) => state.total === total, LUKOIL_TOTAL));
    await page.fill('#searchInput', 'такого адреса нет');
    check('an empty list names the network among its limits', await becomes(() => /только заправки сети «Лукойл»/.test(document.querySelector('#stationList .empty-state')?.textContent || '')));
    await tap('#resetFilters');
    check('«Сбросить все фильтры» shows all networks again', await becomes(() => state.network === null && state.stations.some((item) => networkKey(item.network) !== 'lukoil')) && !(await list()).reset
      && await page.evaluate(() => localStorage.getItem('spbfi-network-v1') === null));

    // 4. The map.
    await tap('#modeBar [data-screen="map"]');
    await becomes(() => mapScreenOn() && state.mapStationsGrade === state.grade && mapPins.size > 50);
    await page.waitForTimeout(500);
    check('the map says «Все сети»', (await page.textContent('#mapNetwork')).includes('Все сети'));
    await page.evaluate(() => { const pin = [...mapPins.values()].find((item) => networkKey(item.station.network) === 'rosneft'); pin.marker.fire('click'); });
    check('a Роснефть is on the card', await becomes(() => !document.querySelector('#mapCard').hidden));
    await page.waitForTimeout(400);
    const boxes = await page.evaluate(() => ['#mapCard', '#mapNet', '#map .leaflet-control-zoom'].map((selector) => { const box = document.querySelector(selector).getBoundingClientRect(); return { left: box.left, right: box.right, top: box.top, bottom: box.bottom }; }));
    const apart = (a, b) => a.right <= b.left + 1 || b.right <= a.left + 1 || a.bottom <= b.top + 1 || b.bottom <= a.top + 1;
    check(`the network, the card and «+ −» lie clear of one another (${boxes.map((box) => `${Math.round(box.left)}–${Math.round(box.right)} × ${Math.round(box.top)}–${Math.round(box.bottom)}`).join(', ')})`, apart(boxes[0], boxes[1]) && apart(boxes[1], boxes[2]) && apart(boxes[0], boxes[2]));
    await shot('3-map-card');
    const centre = await page.evaluate(() => ({ lat: state.map.getCenter().lat, lon: state.map.getCenter().lng, zoom: state.map.getZoom() }));
    await tap('#mapNetwork');
    check('Teboil is chosen on the map',
      await pick('teboil') && await becomes(() => state.network === 'teboil' && mapPins.size > 0 && [...mapPins.values()].every((pin) => networkKey(pin.station.network) === 'teboil')));
    check('the other network’s card is gone, and the map says «Teboil»', await page.evaluate(() => document.querySelector('#mapCard').hidden && document.querySelector('#mapNetwork').textContent.includes('Teboil')));
    await page.waitForTimeout(900);
    const seen = await page.evaluate(() => {
      const bounds = state.map.getBounds();
      const centre = state.map.getCenter();
      const button = document.querySelector('#mapNetwork');
      return { pins: [...mapPins.values()].filter((pin) => bounds.contains([pin.lat, pin.lon])).length, lat: centre.lat, lon: centre.lng, zoom: state.map.getZoom(), whole: button.scrollWidth <= button.clientWidth + 1 };
    });
    check(`the nearest few are in sight (${seen.pins}), the centre has not moved (zoom ${centre.zoom} → ${seen.zoom})`, seen.pins >= 3 && seen.zoom <= centre.zoom && Math.abs(seen.lat - centre.lat) < 0.0005 && Math.abs(seen.lon - centre.lon) < 0.001);
    check('its name is on the button whole', seen.whole);
    await shot('4-map-teboil');
    await tap('#mapNetworkReset');
    check('«✕» brings every network back to the map', await becomes(() => state.network === null && new Set([...mapPins.values()].map((pin) => networkKey(pin.station.network))).size > 3));

    // 5. The navigator, standing at that Роснефть with Лукойл chosen.
    await page.evaluate(() => { state.marks = {}; chooseNetwork('lukoil'); });
    await tap('#modeBar [data-screen="drive"]');
    check('the navigator is open and names the network', await becomes(() => drive.open && !document.querySelector('#driveNetwork').hidden && document.querySelector('#driveNetwork').textContent.includes('Лукойл')));
    const nudge = async (step) => context.setGeolocation({ ...at, latitude: at.latitude + (step % 2) * 0.00001 });
    const sheet = () => page.evaluate(() => document.querySelector('#driveSheet').textContent.replace(/\s+/g, ' ').trim());
    let step = 0;
    let none = '';
    for (const end = Date.now() + 12000; Date.now() < end && !none.includes('нет ни на одной');) { await nudge(step += 1); await page.waitForTimeout(900); none = await sheet(); }
    check(`«нет» is said of that network alone («${none.slice(0, 110)}…»)`, none.includes('нет ни на одной заправке сети «Лукойл»') && none.includes('Показать все сети'));
    await shot('5-drive-none');
    let at20 = false;
    for (const end = Date.now() + 32000; Date.now() < end && !at20;) { await nudge(step += 1); await page.waitForTimeout(1500); at20 = await page.evaluate(() => document.querySelector('#drive').dataset.kind === 'at'); }
    // The mark of step 2 keeps «Вы на АЗС» away for ten minutes on purpose.
    const why = at20 ? '' : await page.evaluate((id) => (markedRecently(id, 10) ? 'marked' : document.querySelector('#drive').dataset.kind), HERE.id);
    const full = await page.evaluate(() => document.querySelector('#driveFull').textContent.replace(/\s+/g, ' ').trim().slice(0, 60));
    check(`standing there, «Вы на АЗС» names the Роснефть («${full}…»${why ? `, ${why}` : ''})`, at20 && await page.evaluate((id) => stepDrive().focus?.station.id === id, HERE.id));
    await shot('6-drive-at');
    await tap('#driveNetwork');
    check('one touch on it shows all networks', await becomes(() => state.network === null && document.querySelector('#driveNetwork').hidden && state.stations.some((item) => networkKey(item.network) !== 'lukoil')));
    await tap('#drive [data-drive="grades"]');
    // A panel sliding in takes no taps for its first 450 ms, on purpose (onDriveTap).
    await becomes(() => Date.now() - drive.kindAt > 600);
    await tap('#drivePick [data-drive="networks"]');
    check('the grade sheet leads to the networks too, over the navigator', await pick('gpn') && await becomes(() => drive.open && state.network === 'gpn' && document.querySelector('#driveNetwork').textContent.includes('Газпромнефть')));
    await page.waitForTimeout(900);
    await shot('7-drive-gpn');
    check(`no page errors (${errors.length}) ${errors.slice(0, 2).join(' | ')}`, errors.length === 0);
  } finally {
    await browser.close();
    servers.close();
    console.log(lines.join('\n'));
  }
}

await Promise.all([
  run('iphone', webkit, devices['iPhone 13'], 9155),
  run('android', chromium, devices['Pixel 7'], 9157),
]);
console.log(failures.length ? `\n${failures.length} FAILED` : '\nAll network choice checks passed.');
process.exit(failures.length ? 1 : 0);
