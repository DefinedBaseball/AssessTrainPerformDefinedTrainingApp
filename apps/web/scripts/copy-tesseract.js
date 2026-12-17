/* Copies the text reader (tesseract.js) the TrackMan video page uses into
   public/tesseract/, so the iPad loads it from this site -- the reader's
   default is a public CDN, which the site's security policy blocks (and we
   don't want the app depending on). Runs before `next dev` / `next build`;
   the copies are not committed (public/tesseract/ is in .gitignore).

     public/tesseract/worker.min.js                       the reader's worker
     public/tesseract/core/tesseract-core-*-lstm.wasm.js  the engine (3 builds: newest iPads/PCs pick the fastest)
     public/tesseract/lang/eng.traineddata.gz             English text model */
const fs = require('fs');
const path = require('path');

const out = path.join(__dirname, '..', 'public', 'tesseract');
const tjs = path.dirname(require.resolve('tesseract.js/package.json'));
const core = path.dirname(require.resolve('tesseract.js-core/package.json', { paths: [tjs] }));
const eng = path.dirname(require.resolve('@tesseract.js-data/eng/package.json'));

const files = [
  [path.join(tjs, 'dist', 'worker.min.js'), 'worker.min.js'],
  ...['relaxedsimd-lstm', 'simd-lstm', 'lstm'].map((v) => [
    path.join(core, `tesseract-core-${v}.wasm.js`), path.join('core', `tesseract-core-${v}.wasm.js`),
  ]),
  [path.join(eng, '4.0.0_best_int', 'eng.traineddata.gz'), path.join('lang', 'eng.traineddata.gz')],
];

for (const [from, to] of files) {
  const dest = path.join(out, to);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const a = fs.statSync(from);
  const b = fs.existsSync(dest) ? fs.statSync(dest) : null;
  if (!b || b.size !== a.size) fs.copyFileSync(from, dest);
}
console.log(`tesseract: ${files.length} files ready in public/tesseract`);
