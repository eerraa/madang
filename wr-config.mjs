// Used by wr.sh: merge wrangler.local.json (untracked, values of one deployment) over wrangler.jsonc and
// write the result to .wrangler.merged.json. Objects are merged key by key; arrays and other values are replaced.
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { plain } from './jsonc.mjs';

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const merge = (base, over) =>
  isObject(base) && isObject(over) ? Object.fromEntries([...new Set([...Object.keys(base), ...Object.keys(over)])].map((k) => [k, k in over ? merge(base[k], over[k]) : base[k]])) : over;

const read = (file) => {
  try {
    return JSON.parse(plain(readFileSync(file, 'utf8')));
  } catch (e) {
    console.error(`wr-config: cannot read ${file}: ${e.message}`);
    process.exit(1);
  }
};

const merged = merge(read('wrangler.jsonc'), read('wrangler.local.json'));
const left = JSON.stringify(merged).match(/<[A-Za-z][A-Za-z0-9 _-]*>/g);
if (left) {
  console.error(`wr-config: wrangler.local.json leaves placeholders unset: ${[...new Set(left)].join(', ')}`);
  process.exit(1);
}
const tmp = `.wrangler.merged.json.${process.pid}.tmp`;
writeFileSync(tmp, JSON.stringify(merged, null, 2) + '\n');
renameSync(tmp, '.wrangler.merged.json');
