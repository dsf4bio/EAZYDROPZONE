// Builds single-file.ts (index.ts + its helper module in one file) for pasting
// into Supabase Dashboard → Edge Functions → Via Editor.
// Run: node tools/build-edge-single.mjs   (builds every function below)
import { readFileSync, writeFileSync } from 'node:fs';

const FUNCTIONS = [
  ['verify-donation', 'verify.ts'],
  ['verify-share', 'share.ts'],
];

for (const [name, helper] of FUNCTIONS) {
  const dir = new URL(`../supabase/functions/${name}/`, import.meta.url);
  const index = readFileSync(new URL('index.ts', dir), 'utf8');
  const mod = readFileSync(new URL(helper, dir), 'utf8')
    .replace(/^export (?=(async function|function|type|const))/gm, '');
  const importLine = new RegExp(`^import \\{[^}]*\\} from '\\./${helper.replace('.', '\\.')}';\\n`, 'm');
  if (!importLine.test(index)) throw new Error(`${helper} import not found in ${name}/index.ts`);
  const [head, tail] = index.split(importLine);
  const out = `// SINGLE-FILE version of ${name} (index.ts + ${helper}), for pasting
// into Supabase Dashboard → Edge Functions → Deploy a new function → Via Editor.
// The function name must be exactly: ${name}
// Generated from the files next to it: edit those, not this one.
${head}\n${mod.trim()}\n\n${tail}`;
  writeFileSync(new URL('single-file.ts', dir), out);
  console.log(`${name}/single-file.ts written`);
}
