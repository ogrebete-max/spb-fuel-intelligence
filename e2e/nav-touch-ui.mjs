// A finger on the navigator's map while the car is moving (28 Dec 2026).
//
// The owner, after a day of driving with the app: «по карте тапали, и она
// как-то скидывается и непонятно вообще, куда ехать… при тапании она куда-то
// вообще в сторону вытаскивает». The map lies turned with the road, and at the
// first touch it used to be straightened north up: at a heading of 120° a pin
// 120 px away from the finger ended up 150 px from where it had been, and eight
// seconds later everything swung back. One drive in the work log has thirteen
// such turns in eight minutes.
// Here a car drives at 120°, and:
// - a finger that slips a few pixels has tapped: the map stays with the car;
// - a tap on a pin opens that station and turns nothing;
// - a drag moves the map with the finger, one to one, as it lies turned;
// - eight seconds later the map is back with the car at the same turn;
// - two fingers change the scale about the point between them, the scale is
//   kept when the map goes back to the car, and «⌖» lets it go.
// Chromium (Android) takes a finger through CDP; WebKit (iPhone) takes none
// under Playwright, so there the drag is done with the mouse.
//   node e2e/nav-touch-ui.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { webkit, chromium, devices } from 'playwright';

const SITE = fileURLToPath(new URL('../site', import.meta.url));
const SITE_PORT = 9151;
const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'shots');
fs.mkdirSync(OUT, { recursive: true });
const RAD = Math.PI / 180;
const METRES_PER_DEGREE = 111320;
const HEADING = 120;
const START = { lat: 59.935, lon: 30.25 };
const at = (metres) => ({
  lat: START.lat + (metres * Math.cos(HEADING * RAD)) / METRES_PER_DEGREE,
  lon: START.lon + (metres * Math.sin(HEADING * RAD)) / (METRES_PER_DEGREE * Math.cos(START.lat * RAD)),
});

const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const siteServer = http.createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${SITE_PORT}`);
  if (url.pathname === '/config.js') {
    res.writeHead(200, { 'Content-Type': types['.js'] });
    res.end('window.SPBFI_REPORT_ENDPOINT = null; window.SPBFI_ANALYTICS_ENDPOINT = null;');
    return;
  }
  if (url.pathname === '/static-data/meta.json') {
    const meta = JSON.parse(fs.readFileSync(path.join(SITE, 'static-data', 'meta.json'), 'utf8'));
    meta.snapshot_at = new Date().toISOString();
    res.writeHead(200, { 'Content-Type': types['.json'] });
    res.end(JSON.stringify(meta));
    return;
  }
  const file = path.join(SITE, decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
  fs.readFile(file, (error, data) => {
    if (error) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
});
await new Promise((resolve) => siteServer.listen(SITE_PORT, resolve));

const failures = [];
const check = (label, condition) => { console.log(`${condition ? 'ok  ' : 'FAIL'} ${label}`); if (!condition) failures.push(label); };
const becomes = (page, fn, arg, timeout = 15000) => page.waitForFunction(fn, arg, { timeout }).then(() => true, () => false);
const near = (a, b, slack) => Math.abs(a - b) <= slack;
// The turn in a `rotate(-120deg)`, in degrees.
const degrees = (transform) => Number(/rotate\((-?[\d.]+)deg\)/.exec(transform || '')?.[1] ?? NaN);

// What is on the glass: the turn, the scale, where the car and the pins are.
const look = (page) => page.evaluate(() => {
  const holder = document.querySelector('#driveMap');
  const car = document.querySelector('#driveCar').getBoundingClientRect();
  const pins = [...document.querySelectorAll('#driveMap .dpin')].map((element) => {
    const box = element.getBoundingClientRect();
    return { id: element.dataset.station, x: box.left, y: box.top, big: element.classList.contains('big'), focus: element.classList.contains('focus') };
  });
  const root = document.querySelector('#drive');
  const sheet = document.querySelector('#driveSheet');
  return {
    free: drive.free, turned: drive.turned, transform: holder.style.transform, zoom: drive.map.getZoom(), kind: root.dataset.kind,
    tapped: drive.tapped?.id || null, scaled: root.classList.contains('scaled'), hand: drive.handZoom?.zoom ?? null,
    recenter: getComputedStyle(document.querySelector('#drive [data-drive="recenter"]')).display !== 'none',
    car: { x: car.left + car.width / 2, y: car.top + car.height / 2 }, pins,
    width: innerWidth, height: innerHeight, sheetTop: sheet && !sheet.hidden ? sheet.getBoundingClientRect().top : innerHeight,
  };
});
const pinOf = (seen, id) => seen.pins.find((pin) => pin.id === id);

async function run(label, browserType, device, finger) {
  console.log(`\n=== ${label}`);
  const browser = await browserType.launch();
  const context = await browser.newContext({ ...device, serviceWorkers: 'block', permissions: ['geolocation'], geolocation: { latitude: START.lat, longitude: START.lon, accuracy: 8 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const cdp = finger ? await context.newCDPSession(page) : null;
  const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  // A finger (or, where there is none, the mouse) down at `from`, along `steps`, and up.
  const press = async (from, steps, { hold = null } = {}) => {
    if (finger) {
      await touch('touchStart', [from]);
      for (const step of steps) { await touch('touchMove', [step]); await page.waitForTimeout(25); }
      if (hold) await hold();
      await touch('touchEnd', []);
    } else {
      await page.mouse.move(from[0], from[1]);
      await page.mouse.down();
      for (const step of steps) { await page.mouse.move(step[0], step[1]); await page.waitForTimeout(25); }
      if (hold) await hold();
      await page.mouse.up();
    }
  };
  let metres = 0;
  const go = async (seconds) => {
    for (let i = 0; i < seconds; i += 1) {
      metres += 16;
      const point = at(metres);
      await context.setGeolocation({ latitude: point.lat, longitude: point.lon, accuracy: 8 });
      await page.waitForTimeout(1000);
    }
  };

  await page.goto(`http://localhost:${SITE_PORT}/`, { waitUntil: 'load' });
  check('the list is around the phone', await becomes(page, () => state.stations.length > 0, null, 30000));
  await page.click('#modeBar [data-screen="drive"]');
  check('the navigator opens', await becomes(page, () => drive.open && !document.querySelector('#drive').hidden, null, 8000));
  await go(14);
  check('the map turns with the road', await becomes(page, (heading) => Math.abs(drive.turned - heading) < 3 && !drive.free, HEADING, 8000));
  check('a finger moves this map as it lies turned', await page.evaluate(() => drive.turnsUnderFinger === true));
  await page.waitForTimeout(1200);
  let before = await look(page);
  const turn = before.transform;
  console.log(`     following: ${turn}, zoom ${before.zoom}, ${before.pins.length} pins`);
  await page.screenshot({ path: path.join(OUT, `nav-touch-${label}-1-following.png`) });

  // Where a point of the map is on the glass, worked out the way a finger's place is.
  const mapping = await page.evaluate(() => {
    const pin = document.querySelector('#driveMap .dpin');
    if (!pin) return null;
    const box = pin.getBoundingClientRect();
    const marker = drive.markers.get(pin.dataset.station);
    const real = drive.map.latLngToContainerPoint(marker.getLatLng());
    const found = drive.map.mouseEventToContainerPoint({ clientX: box.left, clientY: box.top });
    return Math.hypot(real.x - found.x, real.y - found.y);
  });
  check(`a place on the glass is the same place on the turned map (${mapping == null ? 'no pin' : `${mapping.toFixed(1)} px off`})`, mapping != null && mapping < 2.5);

  // 1. A finger that slips has tapped.
  const empty = [Math.round(before.width / 2) + 60, 300];
  if (finger) {
    await press(empty, [[empty[0] + 3, empty[1] + 2], [empty[0] + 6, empty[1] + 5]]);
    await page.waitForTimeout(400);
    let after = await look(page);
    check('a finger that slips 6 px and 5 px has not let the map go', !after.free && after.transform === turn);
    await press(empty, [[empty[0] - 4, empty[1] + 3], [empty[0] - 8, empty[1] + 3]]);
    await page.waitForTimeout(400);
    after = await look(page);
    check('nor one that slips 8 px the other way', !after.free && after.transform === turn);

    // 2. A slipping tap on a pin opens that station and turns nothing.
    before = await look(page);
    const target = before.pins.filter((pin) => !pin.focus && pin.x > 30 && pin.x < before.width - 30 && pin.y > 140 && pin.y < before.sheetTop - 30)[0];
    check('there is a pin in sight to tap', !!target);
    if (target) {
      await press([target.x, target.y], [[target.x + 3, target.y + 2], [target.x + 5, target.y + 4]]);
      check('a slipping tap on a pin opens that station', await becomes(page, (id) => drive.tapped?.id === id && document.querySelector('#drive').dataset.kind === 'tapped', target.id, 4000));
      after = await look(page);
      check('and the map is still with the car, turned as it was', !after.free && after.transform === turn);
      await page.screenshot({ path: path.join(OUT, `nav-touch-${label}-2-pin.png`) });
      await page.click('#driveSheet [data-drive="untap"]').catch(() => {});
      await page.waitForTimeout(600);
    }
  }

  // 3. A drag moves the map with the finger, one to one, as it lies.
  before = await look(page);
  const mark = before.pins.filter((pin) => pin.x > 0 && pin.x < before.width && pin.y > 0 && pin.y < before.height)[0] || before.pins[0];
  check('a pin to watch while the map moves', !!mark);
  const from = [120, 330];
  const path120 = Array.from({ length: 12 }, (_, i) => [from[0] + (i + 1) * 10, from[1]]);
  let during = null;
  await press(from, path120, { hold: async () => { await page.waitForTimeout(250); during = await look(page); await page.screenshot({ path: path.join(OUT, `nav-touch-${label}-3-dragging.png`) }); } });
  const moved = mark && pinOf(during, mark.id);
  const step = moved ? { x: moved.x - mark.x, y: moved.y - mark.y } : null;
  check('the drag let the map go', during.free);
  check(`and turned nothing (${during.transform})`, during.transform === turn);
  check(`a pin went with the finger: 120 px right (${step ? `${step.x.toFixed(0)}, ${step.y.toFixed(0)}` : 'lost'})`, !!step && near(step.x, 120, 4) && near(step.y, 0, 4));
  check(`the car too, staying on its place of the map (${(during.car.x - before.car.x).toFixed(0)}, ${(during.car.y - before.car.y).toFixed(0)})`,
    near(during.car.x - before.car.x, 120, 14) && near(during.car.y - before.car.y, 0, 14));
  check('«⌖» is offered', during.recenter);

  // Up and down as well: the other axis of the turn.
  await page.waitForTimeout(400);
  const settled = await look(page);
  const from2 = [200, 300];
  let during2 = null;
  await press(from2, Array.from({ length: 9 }, (_, i) => [from2[0], from2[1] + (i + 1) * 10]), { hold: async () => { await page.waitForTimeout(250); during2 = await look(page); } });
  const moved2 = mark && pinOf(during2, mark.id);
  const start2 = mark && pinOf(settled, mark.id);
  const step2 = moved2 && start2 ? { x: moved2.x - start2.x, y: moved2.y - start2.y } : null;
  check(`90 px down moves the pin 90 px down (${step2 ? `${step2.x.toFixed(0)}, ${step2.y.toFixed(0)}` : 'lost'})`, !!step2 && near(step2.x, 0, 4) && near(step2.y, 90, 4));

  // 4. The car drives on: it moves over the map, the map stays where it was put.
  await page.waitForTimeout(700);
  const parked = await look(page);
  await go(2);
  const later = await look(page);
  const stays = mark && pinOf(parked, mark.id) && pinOf(later, mark.id);
  check('while let go the map stays put as the car drives on', later.free && !!stays
    && near(pinOf(later, mark.id).x, pinOf(parked, mark.id).x, 2) && near(pinOf(later, mark.id).y, pinOf(parked, mark.id).y, 2));
  check('and the car moves over it', Math.hypot(later.car.x - parked.car.x, later.car.y - parked.car.y) > 6);

  // 5. Eight seconds without a touch: back with the car, at the same turn.
  await go(9);
  check('eight seconds later the map is back with the car', await becomes(page, () => !drive.free, null, 6000));
  await page.waitForTimeout(1500);
  const back = await look(page);
  // The heading is worked out from the fixes anew, so to a fraction of a degree.
  check(`turned as before (${back.transform})`, near(degrees(back.transform), degrees(turn), 0.5) && !back.recenter && !back.scaled);
  check('with the car where it stands while following', near(back.car.x, before.car.x, 3) && near(back.car.y, before.car.y, 3));
  await page.screenshot({ path: path.join(OUT, `nav-touch-${label}-4-back.png`) });

  // 6. Two fingers: the scale changes about the point between them and is kept.
  if (finger) {
    const auto = back.zoom;
    const mid = [200, 330];
    const under = (seen) => page.evaluate(([x, y]) => {
      const point = drive.map.containerPointToLatLng(drive.map.mouseEventToContainerPoint({ clientX: x, clientY: y }));
      return { lat: point.lat, lon: point.lng };
    }, seen);
    const placeBefore = await under(mid);
    // Twice as far apart is one whole step of the scale: Leaflet rounds a scale
    // in between about the middle of the map, not about the fingers.
    await touch('touchStart', [[mid[0] - 30, mid[1]], [mid[0] + 30, mid[1]]]);
    for (let i = 1; i <= 10; i += 1) { await touch('touchMove', [[mid[0] - 30 - i * 3, mid[1]], [mid[0] + 30 + i * 3, mid[1]]]); await page.waitForTimeout(30); }
    await touch('touchEnd', []);
    check('two fingers let the map go and change the scale', await becomes(page, (was) => drive.free && drive.map.getZoom() > was && !!drive.handZoom, auto, 5000));
    await page.waitForTimeout(600);
    const pinched = await look(page);
    const placeAfter = await under(mid);
    const drift = Math.hypot((placeAfter.lat - placeBefore.lat) * METRES_PER_DEGREE, (placeAfter.lon - placeBefore.lon) * METRES_PER_DEGREE * Math.cos(START.lat * RAD));
    // A pixel at this scale is about a metre and a half.
    check(`the place between the fingers stayed between them (${drift.toFixed(0)} m off, zoom ${auto} → ${pinched.zoom})`, drift < 8);
    check('and nothing turned', near(degrees(pinched.transform), degrees(turn), 0.5));
    await go(9);
    check('back with the car', await becomes(page, () => !drive.free, null, 6000));
    await page.waitForTimeout(1500);
    const kept = await look(page);
    check(`the scale set by hand is kept (${kept.zoom}, by itself it was ${auto})`, kept.zoom === pinched.zoom && kept.scaled && kept.recenter);
    await go(3);
    check('and still kept three fixes later', (await look(page)).zoom === pinched.zoom);
    await page.click('#drive [data-drive="recenter"]');
    check('«⌖» gives the app\'s own scale back', await becomes(page, (zoom) => !drive.handZoom && drive.map.getZoom() === zoom && !document.querySelector('#drive').classList.contains('scaled'), auto, 6000));
    check('and goes away', !(await look(page)).recenter);
  }
  check(`no script errors${errors.length ? `: ${errors.join(' | ')}` : ''}`, errors.length === 0);
  await browser.close();
}

await run('android', chromium, devices['Pixel 7'], true);
await run('iphone', webkit, devices['iPhone 13'], false);
siteServer.close();
console.log(failures.length ? `\n${failures.length} FAILED` : '\nAll navigator touch checks passed.');
process.exit(failures.length ? 1 : 0);
