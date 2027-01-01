// Builds the browser app into dist/public:
//   - compiles web/, shared/, engine/src and server/room.ts to plain ES modules
//   - copies index.html, style.css, the manifest and icons next to them, and three.js for the 3D table
//   - writes sw.js (offline support) listing every file
// No bundler: modern browsers load the modules directly.
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

rmSync('dist', { recursive: true, force: true });
mkdirSync('dist/public', { recursive: true });
execSync('npx tsc -p tsconfig.web.json', { stdio: 'inherit' });
cpSync('web/index.html', 'dist/public/index.html');
cpSync('web/style.css', 'dist/public/style.css');
cpSync('web/manifest.webmanifest', 'dist/public/manifest.webmanifest');
cpSync('web/icons', 'dist/public/icons', { recursive: true });
// three.js for the 3D table, loaded through the import map in index.html (still no bundler).
// The page only loads it when someone opens the 3D table (the service worker still keeps a copy for offline use).
mkdirSync('dist/public/vendor/three', { recursive: true });
cpSync('node_modules/three/build/three.module.min.js', 'dist/public/vendor/three/three.module.min.js');
cpSync('node_modules/three/LICENSE', 'dist/public/vendor/three/LICENSE.txt');
// The few three.js add-ons the 3D table uses: loading the people models and copying them per seat.
for (const f of ['loaders/GLTFLoader.js', 'utils/BufferGeometryUtils.js', 'utils/SkeletonUtils.js']) {
  cpSync(`node_modules/three/examples/jsm/${f}`, `dist/public/vendor/three/addons/${f}`);
}
// The people at the 3D table (about 1 MB each; only those at the table are loaded). Not in the offline list below: they load the first time someone
// opens the 3D table, and the service worker keeps them from then on.
cpSync('web/avatars', 'dist/public/avatars', { recursive: true });
// Their small pictures on the start page are kept offline like the rest of the app.
cpSync('web/portraits', 'dist/public/portraits', { recursive: true });

// The service worker caches every file of the app. Its name changes whenever any file changes,
// which is how phones learn that a new version is available.
const walk = (dir) => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? walk(join(dir, f)) : [join(dir, f)]));
const files = walk('dist/public').map((f) => '/' + f.slice('dist/public/'.length)).filter((f) => f !== '/index.html' && !f.startsWith('/avatars/')).sort(); // the page itself is cached as '/' (hosts may redirect /index.html)
const hash = createHash('sha256');
for (const f of files) hash.update(f).update(readFileSync('dist/public' + f));
const sw = readFileSync('web/sw.js', 'utf8')
  .replace('__BUILD__', hash.digest('hex').slice(0, 10))
  .replace('__FILES__', JSON.stringify(['/', ...files], null, 2));
writeFileSync('dist/public/sw.js', sw);
console.log('Built dist/public');
