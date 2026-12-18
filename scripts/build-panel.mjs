/**
 * Bundle the Custom UI panel (static/panel/src/app.js) with @forge/bridge into
 * static/panel/app.bundle.js. Run from the project root: `npm run build`.
 */
import { build } from 'esbuild';
import { stat } from 'node:fs/promises';
import path from 'node:path';

const outfile = path.resolve('static/panel/app.bundle.js');

await build({
  entryPoints: [path.resolve('static/panel/src/app.js')],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['es2020'],
  outfile,
  minify: false,
  legalComments: 'none',
  logLevel: 'warning'
});

const info = await stat(outfile);
console.log(`Built static/panel/app.bundle.js (${(info.size / 1024).toFixed(1)} KB)`);
