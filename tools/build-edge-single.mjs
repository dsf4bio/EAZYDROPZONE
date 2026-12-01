// Builds supabase/functions/verify-donation/single-file.ts (index.ts + verify.ts in one
// file) for pasting into Supabase Dashboard → Edge Functions → Via Editor.
// Run: node tools/build-edge-single.mjs
import { readFileSync, writeFileSync } from 'node:fs';

const dir = new URL('../supabase/functions/verify-donation/', import.meta.url);
const index = readFileSync(new URL('index.ts', dir), 'utf8');
const verify = readFileSync(new URL('verify.ts', dir), 'utf8')
  .split('\n').filter((l, i) => !(i < 2 && l.startsWith('//'))).join('\n')
  .replace(/^export (?=(async function|function|type|const))/gm, '');

const importLine = /^import \{[^}]*\} from '\.\/verify\.ts';\n/m;
if (!importLine.test(index)) throw new Error('verify.ts import not found in index.ts');
const [head, tail] = index.split(importLine);
const out = `// SINGLE-FILE version of verify-donation (index.ts + verify.ts), for pasting
// into Supabase Dashboard → Edge Functions → Deploy a new function → Via Editor.
// Generated from the two files next to it: edit those, not this one.
${head}\n${verify.trim()}\n\n${tail}`;
writeFileSync(new URL('single-file.ts', dir), out);
console.log('single-file.ts written');
