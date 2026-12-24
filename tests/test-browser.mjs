// Drives the real app in headless Firefox (set FIREFOX to its path if it lives somewhere unusual).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const FIREFOX = process.env.FIREFOX ?? '/Applications/Firefox.app/Contents/MacOS/firefox';
assert(existsSync(FIREFOX), `NOTHING CHECKED: Firefox not found at ${FIREFOX}`);

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png' };

// Runs inside the browser: each check loads a fresh copy of the app in an iframe.
async function drive() {
  const frame = document.getElementById('app-frame');
  const results = [];
  let loads = 0;
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const stored = () => JSON.parse(localStorage.getItem('meniere_episodes')) ?? [];
  const entry = (i, daysBack, extra) => ({
    id: 'e' + i, schemaVersion: 2, startTime: new Date(Date.now() - daysBack * 864e5).toISOString(), endTime: null,
    severity: 'mild', tinnitus: null, earBlocked: null, headache: null, shoulderAche: null, coldExtremities: null,
    bloodPressure: null, pulse: null, temperature: null, airPressure: null, humidity: null, notes: null, ...extra,
  });
  const at = (day, hour, minute = 0, second = 0) => new Date(2026, 4, day, hour, minute, second).toISOString();

  async function open(entries, { lang = 'en', view = 'home', standalone = '' } = {}) {
    localStorage.clear();
    localStorage.setItem('meniere_lang', lang);
    localStorage.setItem('meniere_episodes', JSON.stringify(entries));
    const loaded = new Promise((resolve, reject) => {
      frame.onload = resolve;
      setTimeout(reject, 5000, 'page did not load');
    });
    // A repeated URL would only be a fragment change, which never fires load
    frame.src = `/?load=${++loads}&standalone=${standalone}#${view}`;
    await loaded;
    const doc = frame.contentDocument;
    for (let i = 0; i < 100 && !doc.querySelector(`#view-${view}`).innerHTML; i++) await wait(20);
    return doc;
  }
  function breakStorage() {
    const proto = frame.contentWindow.Storage.prototype;
    const original = proto.setItem;
    proto.setItem = () => { throw new Error('full'); };
    return () => { proto.setItem = original; };
  }
  // Holds the next weather answer back until the returned function is called
  function delayWeather() {
    let answer;
    frame.contentWindow.fetch = () => new Promise(resolve => { answer = resolve; });
    const weather = { current_condition: [{ pressure: '1010', humidity: '50' }], weather: [] };
    return async () => { answer({ ok: true, json: async () => weather }); await wait(100); };
  }
  const tap = (doc, selector) => doc.querySelector(selector).click();
  const type = (doc, id, value) => { doc.getElementById(id).value = value; };
  const sheetOpen = doc => !doc.getElementById('log-modal').hidden;
  const status = doc => doc.getElementById('status-msg').textContent;
  const escape = doc => doc.dispatchEvent(new frame.contentWindow.KeyboardEvent('keydown', { key: 'Escape' }));
  const tapOutside = doc => tap(doc, '#modal-backdrop');
  const errorVisible = doc => {
    const el = doc.querySelector('.toast');
    return !!el && Number(frame.contentWindow.getComputedStyle(el).opacity) > 0.9 && el.getBoundingClientRect().height > 20;
  };
  async function check(name, fn) {
    try { results.push({ name, failures: (await fn()).filter(([ok]) => !ok).map(([, why]) => why) }); }
    catch (err) { results.push({ name, failures: [String(err)] }); }
  }

  for (const [how, leave] of [['tapping outside', tapOutside], ['Escape', escape]]) {
    await check(`${how} saves the changes`, async () => {
      const doc = await open([entry(0, 1)]);
      tap(doc, '.episode-card');
      tap(doc, '#severity-group .pill--severe');
      type(doc, 'notes', 'typed');
      leave(doc);
      return [
        [stored()[0].notes === 'typed' && stored()[0].severity === 'severe', 'edit was lost'],
        [doc.querySelector('.severity-badge').textContent === 'Severe', 'Home shows the old severity'],
        [!sheetOpen(doc), 'sheet stayed open'],
      ];
    });
  }
  await check('leaving an unchanged sheet writes and announces nothing', async () => {
    const doc = await open([entry(0, 1)]);
    tap(doc, '.episode-card');
    breakStorage(); // any write would now show an error
    tapOutside(doc);
    await wait(300);
    return [[!sheetOpen(doc), 'sheet stayed open'], [!doc.querySelector('.toast'), 'a write was tried'], [status(doc) === '', 'announced: ' + status(doc)]];
  });
  await check('Cancel discards the changes', async () => {
    const doc = await open([entry(0, 1)]);
    tap(doc, '.episode-card');
    type(doc, 'notes', 'typed');
    tap(doc, '#modal-cancel');
    return [[stored()[0].notes === null, 'edit was kept'], [!sheetOpen(doc), 'sheet stayed open'],
      [doc.activeElement.dataset.id === 'e0', 'focus lost']];
  });
  await check('a new episode that cannot be stored shows only the error', async () => {
    const doc = await open([]);
    breakStorage();
    tap(doc, '#log-btn');
    await wait(300);
    return [[errorVisible(doc), 'error is not visible'], [status(doc) === '', 'announced: ' + status(doc)]];
  });
  await check('a failed save keeps the text, and leaving tries again', async () => {
    const doc = await open([entry(0, 1)]);
    tap(doc, '.episode-card');
    type(doc, 'notes', 'precious');
    const repair = breakStorage();
    tap(doc, '#modal-save');
    await wait(300);
    const kept = () => sheetOpen(doc) && doc.getElementById('notes').value === 'precious';
    const checks = [[kept(), 'text was thrown away'], [errorVisible(doc), 'error is not visible'], [status(doc) === '', 'success was announced']];
    tapOutside(doc);
    checks.push([kept(), 'a second failure threw the text away']);
    repair();
    tapOutside(doc);
    return [...checks, [!sheetOpen(doc) && stored()[0].notes === 'precious', 'retry did not save']];
  });
  await check('Cancel gets out after a failed save, and a failed delete is not announced', async () => {
    const doc = await open([entry(0, 1)]);
    tap(doc, '.episode-card');
    frame.contentWindow.confirm = () => true;
    breakStorage();
    tap(doc, '#modal-delete');
    const stayed = sheetOpen(doc);
    tap(doc, '#modal-cancel');
    return [[stayed, 'sheet closed after a failed delete'], [status(doc) === '', 'announced: ' + status(doc)], [!sheetOpen(doc), 'user is trapped']];
  });
  for (const view of ['home', 'history']) {
    await check(`focus returns to a sensible place (${view})`, async () => {
      const doc = await open([entry(0, 1), entry(1, 2)], { view });
      const card = `#view-${view} [data-id="e0"]`;
      tap(doc, card);
      type(doc, 'notes', 'x');
      tap(doc, '#modal-save');
      const afterSave = doc.activeElement.dataset.id;
      frame.contentWindow.confirm = () => true;
      tap(doc, card);
      tap(doc, '#modal-delete');
      return [[afterSave === 'e0', 'not on the card after Save'],
        [doc.activeElement.id === `view-${view}`, 'not on the view after Delete: ' + doc.activeElement.id]];
    });
  }
  await check('redrawing Home keeps focus', async () => {
    const doc = await open([]);
    const sendWeather = delayWeather();
    doc.getElementById('log-btn').focus();
    tap(doc, '#log-btn');
    const afterLog = doc.activeElement.id;
    doc.querySelector('.episode-card').focus();
    await sendWeather();
    return [[afterLog === 'log-btn', 'lost after Log Episode'], [!!doc.activeElement.dataset.id, 'lost when weather arrived']];
  });
  await check('a double tap logs one episode, a later tap another', async () => {
    const doc = await open([]);
    tap(doc, '#log-btn');
    tap(doc, '#log-btn'); // looked up again: saving redraws the button
    const afterDouble = stored().length;
    await wait(1100);
    tap(doc, '#log-btn');
    return [[afterDouble === 1, 'double tap stored ' + afterDouble], [stored().length === 2, 'later tap was ignored']];
  });
  await check('late weather does not show the strip on History', async () => {
    const doc = await open([]);
    const sendWeather = delayWeather();
    tap(doc, '#log-btn');
    frame.contentWindow.location.hash = 'history';
    await wait(100);
    await sendWeather();
    return [[stored()[0].airPressure === 1010, 'weather never arrived'], [doc.getElementById('pressure-strip').hidden, 'strip is showing']];
  });
  await check('weather arriving behind the open sheet survives Save', async () => {
    const doc = await open([]);
    const sendWeather = delayWeather();
    tap(doc, '#log-btn');
    tap(doc, '.episode-card');
    await sendWeather();
    type(doc, 'notes', 'x');
    tap(doc, '#modal-save');
    return [[stored()[0].airPressure === 1010 && stored()[0].humidity === 50, 'weather was blanked'], [stored()[0].notes === 'x', 'note was lost']];
  });
  await check('free text is never treated as HTML', async () => {
    const notes = 'a &lt; </textarea><img src=x onerror="parent.injected = true"> b';
    const bloodPressure = '"><img src=x onerror="parent.injected = true">';
    const doc = await open([entry(0, 1, { notes, bloodPressure })]);
    tap(doc, '.episode-card');
    await wait(200);
    return [[!window.injected, 'code in a field ran'], [doc.getElementById('notes').value === notes, 'note was altered'],
      [doc.getElementById('bp').value === bloodPressure, 'blood pressure was altered']];
  });

  // [what, stored start, stored end, typed start, typed end, expected start, expected end]
  const s = at(20, 10, 0, 45), e = at(20, 11);
  for (const [what, start, end, newStart, newEnd, wantStart, wantEnd] of [
    ['times untouched', s, e, null, null, s, e],
    ['end typed', s, null, null, '12:30', s, at(20, 12, 30)],
    ['end typed, overnight', s, null, null, '01:00', s, at(21, 1)],
    ['end typed, same minute', s, null, null, '10:00', s, s],
    ['end removed', s, e, null, '', s, null],
    ['start moved past the end', s, e, '2026-05-20T12:00', null, at(20, 12), null],
    ['start moved, still before the end', s, e, '2026-05-20T10:30', null, at(20, 10, 30), e],
    ['start moved a day earlier', s, e, '2026-05-19T10:00', null, at(19, 10), at(19, 11)],
    ['overnight start moved', at(20, 23), at(21, 1), '2026-05-20T22:00', null, at(20, 22), at(21, 1)],
    ['both moved', s, e, '2026-05-22T12:00', '13:00', at(22, 12), at(22, 13)],
  ]) {
    await check(`times: ${what}`, async () => {
      const doc = await open([entry(0, 1, { startTime: start, endTime: end })]);
      tap(doc, '.episode-card');
      if (newStart !== null) type(doc, 'start-time', newStart);
      if (newEnd !== null) type(doc, 'end-time', newEnd);
      type(doc, 'notes', 'x');
      tap(doc, '#modal-save');
      const [got] = stored();
      return [[got.notes === 'x', 'nothing was saved'], [got.startTime === wantStart, `start ${got.startTime}, wanted ${wantStart}`],
        [got.endTime === wantEnd, `end ${got.endTime}, wanted ${wantEnd}`]];
    });
  }
  await check('every field is saved', async () => {
    const doc = await open([entry(0, 1)]);
    tap(doc, '.episode-card');
    const pills = { severity: 'severity', tinnitus: 'tinnitus', ear: 'earBlocked', headache: 'headache', shoulder: 'shoulderAche', cold: 'coldExtremities' };
    for (const group of Object.keys(pills)) tap(doc, `#${group}-group .pill--moderate`);
    const typed = { bp: ['bloodPressure', '120/80'], pulse: ['pulse', 72], temp: ['temperature', 36.5], air: ['airPressure', 1001], humidity: ['humidity', 60], notes: ['notes', 'n'] };
    for (const [id, [, value]] of Object.entries(typed)) type(doc, id, String(value));
    tap(doc, '#modal-save-bottom');
    const [got] = stored();
    return [...Object.values(pills).map(field => [got[field] === 'moderate', `${field} is ${got[field]}`]),
      ...Object.values(typed).map(([field, value]) => [got[field] === value, `${field} is ${got[field]}`])];
  });

  for (const lang of ['en', 'ja']) {
    for (const [weeks, period] of [[1, 'all'], [4, '4wk'], [12, '12wk'], [7, 'all'], [13, 'all'], [30, 'all'], [55, 'all'], [110, 'all']]) {
      await check(`chart labels are readable (${lang}, ${period}, ${weeks} weeks)`, async () => {
        const doc = await open(Array.from({ length: weeks }, (_, i) => entry(i, i * 7)), { lang, view: 'history' });
        tap(doc, `[data-period="${period}"]`);
        const svg = doc.querySelector('#chart-svg svg');
        const { width, height } = svg.viewBox.baseVal;
        const shown = svg.getBoundingClientRect();
        // Not getBoundingClientRect: for SVG text it includes padding beyond the letters
        const boxes = [...svg.querySelectorAll('text')].map(el => {
          const centre = Number(el.getAttribute('x')), half = el.getComputedTextLength() / 2;
          return { left: centre - half, right: centre + half };
        });
        return [
          [boxes.length >= Math.min(weeks, 3), 'too few labels: ' + boxes.length],
          [boxes.every((box, i) => i === 0 || box.left > boxes[i - 1].right), 'labels overlap'],
          [boxes.every(box => box.left >= 0 && box.right <= width), 'a label is cut off'],
          [Math.abs(shown.width / width - shown.height / height) < 0.01, 'text is squashed'],
        ];
      });
    }
  }
  await check('install note appears only in an iOS browser tab', async () => {
    const note = async (entries, standalone) =>
      (await open(entries, { standalone })).querySelector('.install-note')?.textContent ?? '';
    const first = await note([], 'false'), later = await note([entry(0, 1)], 'false');
    return [
      [first.includes('Before you start'), 'missing for a new user'],
      [later.includes('To keep a copy'), 'wrong for a user with entries'],
      [await note([], 'true') === '', 'shown in the installed app'],
      [await note([], '') === '', 'shown in other browsers'],
    ];
  });
  await check('Japanese chart dates put the month first', async () => {
    const doc = await open([entry(0, 1)], { lang: 'ja', view: 'history' });
    const labels = [...doc.querySelectorAll('#chart-svg text')].map(el => el.textContent.trim());
    return [[labels.length > 0 && labels.every(label => /^\d+月\d+日$/.test(label)), 'labels: ' + labels]];
  });
  await check('analytics event is sent once, only from an iOS tab with entries', async () => {
    const sent = async (entries, standalone) => {
      const doc = await open(entries, { standalone });
      await wait(100);
      doc.getElementById('lang-toggle').click(); // a redraw must not send it again
      return JSON.stringify(frame.contentWindow.tracked);
    };
    return [
      [await sent([entry(0, 1)], 'false') === '[["Open: iOS tab with entries"]]', 'wrong or missing event'],
      [await sent([], 'false') === '[]', 'sent without entries'],
      [await sent([entry(0, 1)], 'true') === '[]', 'sent from the installed app'],
      [await sent([entry(0, 1)], '') === '[]', 'sent from another browser'],
    ];
  });
  await fetch('/results', { method: 'POST', body: JSON.stringify(results) });
}

const DRIVER = `<!DOCTYPE html><meta charset="utf-8"><iframe id="app-frame" width="375" height="667"></iframe>
<script>(${drive})();</script>`;
// Keeps weather lookups on this machine and lets a check pose as iOS
const STUB = `<script>
  window.fetch = () => Promise.reject(new Error('offline'));
  window.tracked = [];
  window.fathom = { trackEvent: (...args) => window.tracked.push(args) };
  const mode = new URLSearchParams(location.search).get('standalone');
  if (mode) Object.defineProperty(navigator, 'standalone', { value: mode === 'true' });
</script>`;

let onResults;
const finished = new Promise(resolve => { onResults = resolve; });
const server = createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  const html = body => { res.setHeader('Content-Type', 'text/html'); res.end(body); };
  if (pathname === '/results') {
    let body = '';
    req.on('data', chunk => { body += chunk; }).on('end', () => { res.end(); onResults(JSON.parse(body)); });
  } else if (pathname === '/drive') {
    html(DRIVER);
  } else if (pathname === '/') {
    const page = readFileSync(join(ROOT, 'index.html'), 'utf8');
    assert(page.includes('<head>'), 'the stub has somewhere to go');
    html(page.replace('<head>', () => '<head>' + STUB));
  } else if (pathname === '/sw.js' || !existsSync(join(ROOT, pathname))) {
    res.statusCode = 404; res.end(); // no service worker: its cache would outlive a check
  } else {
    res.setHeader('Content-Type', TYPES[extname(pathname)] ?? 'application/octet-stream');
    res.end(readFileSync(join(ROOT, pathname)));
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

const profile = mkdtempSync(join(ROOT, 'tests/.firefox-'));
const firefox = spawn(FIREFOX, ['--headless', '--no-remote', '--profile', profile,
  `http://127.0.0.1:${server.address().port}/drive`], { stdio: 'ignore' });
const exited = new Promise(resolve => firefox.on('exit', resolve));
const timeout = new Promise(resolve => setTimeout(resolve, 90000, null).unref());
const results = await Promise.race([finished, timeout]);
firefox.kill();
await exited;
server.close();
server.closeAllConnections?.();
rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });

assert(results, 'Firefox reported back within 90 seconds');
assert.equal(results.length, 44, 'every check ran');
const failed = results.filter(({ failures }) => failures.length);
for (const { name, failures } of failed) console.error(`FAIL ${name}: ${failures.join('; ')}`);
assert.equal(failed.length, 0, `${failed.length} browser checks failed`);
console.log('All browser tests passed.');
