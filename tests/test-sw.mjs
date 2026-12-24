import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import vm from 'node:vm';

const root = new URL('../', import.meta.url);
const handlers = {};
let requested = [];
class Request { constructor(url, options = {}) { this.url = url; this.cache = options.cache; } }
vm.runInNewContext(readFileSync(new URL('sw.js', root), 'utf8'), {
  Request,
  caches: { open: async () => ({ addAll: async list => { requested = [...list]; } }) },
  self: { addEventListener: (type, fn) => { handlers[type] = fn; }, skipWaiting() {} },
});
let installed;
handlers.install({ waitUntil: promise => { installed = promise; } });
await installed;

const urls = requested.map(item => item.url ?? item);
assert(urls.length > 0, 'install caches the app files');
for (const url of urls) assert(existsSync(new URL('.' + url, root)), `${url} exists`);

// A file missing from the list can stop the app opening offline
for (const folder of ['js', 'css']) {
  const files = readdirSync(new URL(folder, root)).filter(name => !name.startsWith('.'));
  assert(files.length > 0, `${folder}/ has files`);
  for (const name of files) assert(urls.includes(`/${folder}/${name}`), `/${folder}/${name} is cached`);
}

// GitHub Pages lets browsers reuse files for 10 minutes, so a release could cache old ones
for (const item of requested) assert.equal(item.cache, 'reload', `${item.url ?? item} bypasses the browser's own cache`);

console.log('All service worker tests passed.');
