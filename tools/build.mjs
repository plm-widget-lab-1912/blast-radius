// Build helpers. The widget runs from src/ without a build; this script makes:
//   dist/blast-radius.min.js / .min.css   one-file bundles (fewer requests)
//   dist/blast-radius-standalone.html     everything inlined: double-click to demo
// Usage: node tools/build.mjs
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { transformSync } from 'esbuild';

const root = new URL('..', import.meta.url).pathname;
const read = f => readFileSync(root + f, 'utf8');
const ORDER = ['br-core', 'br-engine', 'br-demo-data', 'br-adapter-demo', 'br-adapter-3dspace', 'br-platform', 'br-ui', 'br-main'];

// Vue templates are written as html`...` for readability; collapse their whitespace.
const compactTemplates = src => src.replace(/html`([\s\S]*?)`/g, (_, t) => 'html`' + t.replace(/\s+/g, ' ').trim() + '`');

const js = transformSync(ORDER.map(f => compactTemplates(read('src/' + f + '.js'))).join('\n;\n'), { minify: true, target: 'es2018', loader: 'js' }).code.trimEnd();
const css = transformSync(read('src/br-styles.css'), { minify: true, loader: 'css' }).code.trimEnd();
const vue = read('vendor/vue.global.prod.js');
mkdirSync(root + 'dist', { recursive: true });
writeFileSync(root + 'dist/blast-radius.min.js', js);
writeFileSync(root + 'dist/blast-radius.min.css', css);

const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Blast Radius (standalone demo)</title>
<style>html,body{margin:0;height:100%}${css}</style></head>
<body><div id="blast-radius"></div>
<script>${vue.replace(/<\/script/gi, '<\\/script')}</script>
<script>${js.replace(/<\/script/gi, '<\\/script')}</script>
<script>BlastRadius.boot(null);</script>
</body></html>`;
writeFileSync(root + 'dist/blast-radius-standalone.html', html);

const sha = s => createHash('sha256').update(s, 'utf8').digest('hex');
console.log('js ', js.length, sha(js));
console.log('css', css.length, sha(css));
console.log('vue', vue.length, sha(vue));
console.log('standalone', html.length);
