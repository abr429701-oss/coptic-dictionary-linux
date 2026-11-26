// Post-export step: replace dist/bible (44 MB of JSON) with one brotli pack (~6 MB).
// BIBLE_MODE=download builds the pack to release-assets/ instead of bundling it (app downloads it on first open).
const fs = require('fs'), path = require('path');
const { makePack, PACK_NAME } = require('../electron/biblePack');
const root = path.join(__dirname, '..');
const pack = makePack(path.join(root, 'public', 'bible'));
fs.rmSync(path.join(root, 'dist', 'bible'), { recursive: true, force: true });
if (process.env.BIBLE_MODE === 'download') {
  fs.mkdirSync(path.join(root, 'release-assets'), { recursive: true });
  fs.writeFileSync(path.join(root, 'release-assets', PACK_NAME), pack);
} else fs.writeFileSync(path.join(root, 'dist', PACK_NAME), pack);
console.log('bible pack', (pack.length / 1e6).toFixed(2), 'MB', process.env.BIBLE_MODE || 'bundled');
