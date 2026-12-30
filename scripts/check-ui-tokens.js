#!/usr/bin/env node
/**
 * Reports UI-consistency debt: fontSize below 12 (too small for a phone), hard-coded hex colours (break dark mode),
 * and spacing off the 4/8/16 scale. Run: node scripts/check-ui-tokens.js [--max-small-font=0] [--baseline=path.json]
 * With --baseline the script FAILS when a count grows compared to the saved numbers (so debt cannot come back);
 * run once with --write-baseline to save the current numbers.
 */
const fs = require('fs');
const path = require('path');

const ROOTS = ['app', 'components'];
const counts = { smallFont: 0, hexColors: 0, offScaleSpacing: 0 };
const perFile = {};

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(e.name)) out.push(p);
  }
  return out;
}

for (const root of ROOTS) {
  if (!fs.existsSync(root)) continue;
  for (const f of walk(root)) {
    const s = fs.readFileSync(f, 'utf8');
    const small = (s.match(/fontSize:\s*(?:[0-9]|1[01])(?:\.\d+)?\b/g) || []).length;
    const hex = (s.match(/['"]#[0-9a-fA-F]{3,8}['"]/g) || []).length;
    const sp = (s.match(/\b(?:padding|margin)(?:Horizontal|Vertical|Top|Bottom|Start|End|Left|Right)?:\s*(?:6|10|12)\b/g) || []).length;
    counts.smallFont += small; counts.hexColors += hex; counts.offScaleSpacing += sp;
    if (small || hex) perFile[f] = { small, hex };
  }
}

console.log('UI token report', counts);
const worst = Object.entries(perFile).sort((a, b) => (b[1].hex + b[1].small) - (a[1].hex + a[1].small)).slice(0, 10);
console.log('Top files:'); worst.forEach(([f, v]) => console.log('  ', f, v));

const arg = (n) => (process.argv.find((a) => a.startsWith(`--${n}=`)) || '').split('=')[1];
const baselinePath = arg('baseline') || 'scripts/ui-tokens.baseline.json';
if (process.argv.includes('--write-baseline')) {
  fs.writeFileSync(baselinePath, JSON.stringify(counts, null, 2));
  console.log('Baseline written to', baselinePath);
} else if (fs.existsSync(baselinePath)) {
  const base = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
  const grew = Object.keys(counts).filter((k) => counts[k] > base[k]);
  if (grew.length) { console.error('Grew vs baseline:', grew.map((k) => `${k} ${base[k]} -> ${counts[k]}`).join(', ')); process.exit(1); }
}
