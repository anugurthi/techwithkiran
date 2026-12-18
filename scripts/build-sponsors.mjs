#!/usr/bin/env node
/**
 * Builds data/permits/sponsors.json (employer list) and summary.json (top sectors/counties/
 * nationalities per year, for first paint) for the Visa Sponsors tab.
 * Input:  data/permits/companies.json + data-manifest.json (from update_permits.py)
 * Output: { years: [...], latest: {...}, employers: [[name, [permits per year...]], ...] }
 * Employers are sorted by their most recent year, then total. No dependencies.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'permits');
const rows = JSON.parse(fs.readFileSync(path.join(DIR, 'companies.json'), 'utf8'));
const manifest = JSON.parse(fs.readFileSync(path.join(DIR, 'data-manifest.json'), 'utf8'));

const years = manifest.years.map((y) => y.year).sort((a, b) => a - b);
const idx = Object.fromEntries(years.map((y, i) => [y, i]));
const byName = new Map();
for (const r of rows) {
  if (!byName.has(r.company)) byName.set(r.company, new Array(years.length).fill(0));
  byName.get(r.company)[idx[r.year]] += r.permitsIssued;
}
const last = years.length - 1;
const employers = [...byName.entries()]
  .sort((a, b) => b[1][last] - a[1][last] || b[1].reduce((x, y) => x + y) - a[1].reduce((x, y) => x + y) || a[0].localeCompare(b[0]));

const out = {
  source: manifest.source,
  sourceUrl: manifest.sourceUrl,
  years,
  yearInfo: manifest.years.map((y) => ({ year: y.year, permitsIssued: y.permitsIssued, employers: y.employers, partial: y.partial, throughMonthName: y.throughMonthName })),
  employers
};
fs.writeFileSync(path.join(DIR, 'sponsors.json'), JSON.stringify(out) + '\n');

// Small file for first paint: per-year top sectors / counties / nationalities.
const stats = JSON.parse(fs.readFileSync(path.join(DIR, 'permit-stats.json'), 'utf8'));
const summary = { source: out.source, sourceUrl: out.sourceUrl, years, yearInfo: out.yearInfo, stats: {} };
for (const y of years) {
  summary.stats[y] = {};
  for (const dim of ['sector', 'county', 'nationality']) {
    summary.stats[y][dim] = stats.filter((s) => s.year === y && s.dimension === dim)
      .sort((a, b) => b.permitsIssued - a.permitsIssued).slice(0, 10).map((s) => [s.category, s.permitsIssued]);
  }
}
fs.writeFileSync(path.join(DIR, 'summary.json'), JSON.stringify(summary) + '\n');
console.log(`sponsors.json: ${employers.length} employers, ${years[0]}-${years[last]}, ${(fs.statSync(path.join(DIR, 'sponsors.json')).size / 1024).toFixed(0)} KB`);
