#!/usr/bin/env node
/**
 * Fetches tech jobs for Ireland and writes data/jobs.json.
 * Sources: Jobicy (remote roles open to Ireland) and the Greenhouse, Ashby, Lever
 * and SmartRecruiters boards listed in data/companies.json. No dependencies,
 * no API keys. Node 18+.
 *
 *   node scripts/fetch-jobs.mjs            normal run
 *   node scripts/fetch-jobs.mjs --dry      fetch and report, write nothing
 *
 * Safety rules:
 *  - One failing source/board never blocks the others; its previous jobs are kept.
 *  - A source whose API suddenly returns no data at all keeps its previous jobs.
 *  - Only jobs posted in the last 15 days are kept.
 *  - jobs.json is never overwritten with an empty list, and is only rewritten
 *    when the jobs actually changed (so the Action commits only on real changes).
 *  - API data is untrusted: strings are cleaned and truncated, links must be
 *    https, and no job descriptions are stored.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'data', 'jobs.json');
const COMPANIES = path.join(ROOT, 'data', 'companies.json');
const DRY = process.argv.includes('--dry');

const JOBICY_URL = 'https://jobicy.com/api/jobs';
const JOBICY_INDUSTRIES = 'engineering,admin,cybersecurity,data-science,qa-testing'; // admin = DevOps & Infrastructure
const MAX_AGE_DAYS = 15;       // keep only jobs posted in the last 15 days (all sources)
const UA = 'techwithkiran-jobs-fetcher (+https://anugurthi.github.io/techwithkiran/)';

/* ---------------- helpers ---------------- */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(...a);

async function getJson(url, tries = 2) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(25000) });
      if (res.status === 429) {
        const wait = Number(res.headers.get('Retry-After')) || 5;
        await sleep(Math.min(wait, 30) * 1000);
        throw new Error('HTTP 429');
      }
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return await res.json();
    } catch (e) { lastErr = e; await sleep(1500); }
  }
  throw lastErr;
}

/** Clean untrusted text: drop tags/control chars, collapse spaces, cap length. */
const clean = (v, max = 160) =>
  String(v ?? '').replace(/<[^>]*>/g, ' ').replace(/[\u0000-\u001f\u007f​-‏‪-‮]/g, ' ')
    .replace(/&amp;/g, '&').replace(/&#0?39;|&apos;/g, "'").replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ').trim().slice(0, max);

/** Only https URLs survive. */
function httpsUrl(v) {
  try { const u = new URL(String(v)); return u.protocol === 'https:' ? u.href : ''; } catch { return ''; }
}
const isoDate = (v) => { const d = new Date(v); return isNaN(d) ? '' : d.toISOString(); };

/* ---------------- visa-sponsor matching ----------------
   Matches a job's company against the DETE employment-permit data
   (data/permits/sponsors.json). EXACT normalised-name matches only, plus the
   hand-checked aliases in data/sponsor-aliases.json. No fuzzy/prefix matching:
   "Polar" must never match "Polar Express Refrigerated Logistics". */
const LEGAL_SUFFIXES = [['designated','activity','company'],['unlimited','company'],['company','limited','by','guarantee'],['public','limited','company'],['limited'],['ltd'],['uc'],['dac'],['plc'],['clg'],['teo'],['teoranta']];
function mergeKey(raw) {   // JS port of merge_key() in update_permits.py
  let t = String(raw).normalize('NFKD').toLowerCase().replace(/&/g, ' and ').replace(/[^\p{L}\p{N}_\s]/gu, ' ').split(/\s+/).filter(Boolean);
  let changed = true;
  while (changed && t.length) {
    changed = false;
    for (const s of LEGAL_SUFFIXES) {
      const n = s.length;
      if (t.length > n && s.every((w, i) => t[t.length - n + i] === w)) { t = t.slice(0, -n); changed = true; }
    }
  }
  return t.join(' ');
}
let SPONSORS = null;
function loadSponsors() {
  const p = path.join(ROOT, 'data', 'permits', 'sponsors.json');
  if (!fs.existsSync(p)) return null;
  const d = JSON.parse(fs.readFileSync(p, 'utf8'));
  const byKey = new Map(d.employers.map(([name, counts]) => [mergeKey(name), counts]));
  const byName = new Map(d.employers.map(([name, counts]) => [name, counts]));
  const ap = path.join(ROOT, 'data', 'sponsor-aliases.json');
  const aliases = fs.existsSync(ap) ? JSON.parse(fs.readFileSync(ap, 'utf8')) : {};
  const aliasKeys = Object.fromEntries(Object.entries(aliases).filter(([k]) => !k.startsWith('_')).map(([k, v]) => [mergeKey(k), v]));
  return { years: d.years, byKey, byName, aliasKeys };
}
/** {year, permits, previous} for the latest of the last two years with permits, or null. */
function sponsorInfo(company) {
  if (!SPONSORS) return null;
  const key = mergeKey(company);
  let counts = null;
  if (SPONSORS.aliasKeys[key]) {
    counts = new Array(SPONSORS.years.length).fill(0);
    for (const n of SPONSORS.aliasKeys[key]) (SPONSORS.byName.get(n) || []).forEach((v, i) => { counts[i] += v; });
  } else counts = SPONSORS.byKey.get(key) || null;
  if (!counts) return null;
  const n = counts.length;
  for (const i of [n - 1, n - 2]) if (counts[i] > 0) return { year: SPONSORS.years[i], permits: counts[i] };
  return null;
}

/* ---------------- location rules ---------------- */
/** True only for the Republic of Ireland. Never matches "Northern Ireland"/Belfast, or Dublin in the US. */
function inIreland(loc) {
  const s = String(loc || '')
    .replace(/northern\s+ireland/gi, ' ')
    .replace(/\b(belfast|derry|londonderry)\b/gi, ' ')
    .replace(/dublin\s*,?\s*(ca|oh|ga|va|california|ohio|georgia|virginia)\b/gi, ' ');
  return /\b(ireland|dublin|cork|galway|limerick|waterford|kilkenny|athlone|sligo|drogheda|dundalk)\b/i.test(s);
}
function workplace(loc) {
  if (/\bhybrid\b/i.test(loc)) return 'hybrid';
  if (/\bremote\b/i.test(loc)) return 'remote';
  return '';
}

/* ---------------- tech role classification ---------------- */
const NON_TECH = /\b(sales|account (executive|manager|director)|business development|bdr|sdr|recruit|talent|marketing|legal|counsel|paralegal|finance|accountant|accounting|payroll|customer success|customer support|support (specialist|agent|representative)|people partner|human resources|hr\b|copywriter|designer|content|communications|office manager|executive assistant|compliance analyst|operations manager|solutions? consultant|sales engineer|customer engineer|partner)\b/i;
const DEVOPS = /(devops|\bsre\b|site reliability|platform engineer|infrastructure|reliability engineer|release engineer|build engineer|production engineer|systems? (engineer|administrator|admin)|kubernetes|observability|devsecops|cloud ops)/i;
const CLOUD = /(cloud|\baws\b|azure|\bgcp\b|network engineer|security engineer|cyber|infrastructure|devops|\bsre\b|site reliability|platform engineer|solutions architect|data center|datacenter)/i;
const SOFTWARE = /(software|developer|engineer|backend|back-end|frontend|front-end|full.?stack|mobile|\bios\b|android|machine learning|\bml\b|\bai\b|data (engineer|scientist|analyst)|\bqa\b|\bsdet\b|test automation|architect|programmer|engineering manager)/i;
const GRADUATE = /(graduate|\bintern\b|internship|entry.?level|early career|junior|new grad|apprentice|trainee)/i;

// Never tech, even if the title also contains a tech word.
const ALWAYS_EXCLUDE = /\b(product manager|project manager|program manager|programme manager|consultant|strategist|manager, product|professional services|solutions engineer(ing)?|recruiter|technical writer|sales|marketing|legal|counsel)\b/i;

function classify(title, extra = {}) {
  if (ALWAYS_EXCLUDE.test(title)) return null;
  if (NON_TECH.test(title) && !DEVOPS.test(title)) return null;
  const cats = [];
  if (DEVOPS.test(title)) cats.push('devops');
  if (CLOUD.test(title)) cats.push('cloud');
  if (SOFTWARE.test(title) || DEVOPS.test(title)) cats.push('software');
  if (GRADUATE.test(title) || extra.entry) cats.push('graduate');
  if (!cats.length || (cats.length === 1 && cats[0] === 'graduate' && !SOFTWARE.test(title))) return null;
  return [...new Set(cats)];
}

/* ---------------- sources ---------------- */
async function fetchJobicy() {
  const jobs = [];
  let raw = 0;
  let cursor = '';
  for (let page = 0; page < 6; page++) {
    const q = new URLSearchParams({ count: '100', geo: 'ireland', industry: JOBICY_INDUSTRIES });
    if (cursor) q.set('cursor', cursor);
    const d = await getJson(`${JOBICY_URL}?${q}`);
    raw += (d.jobs || []).length;
    for (const j of d.jobs || []) {
      const title = clean(j.jobTitle);
      const applyUrl = httpsUrl(j.url);       // free API: this is the Jobicy listing URL
      if (!title || !applyUrl) continue;
      if (j.expiryDate && new Date(j.expiryDate) < new Date()) continue;
      const entry = (j.jobLevelSlugs || []).some((l) => ['entry-level', 'junior'].includes(l)) || (j.jobTypeSlugs || []).includes('internship');
      const categories = classify(title, { entry });
      if (!categories) continue;
      let salary = '';
      if (j.salaryMin && j.salaryMax && /^[A-Z]{3}$/.test(j.salaryCurrency || '')) {
        const n = (x) => Math.round(Number(x) / 1000) + 'k';
        salary = `${j.salaryCurrency} ${n(j.salaryMin)}–${n(j.salaryMax)}${j.salaryPeriod === 'yearly' ? '/yr' : j.salaryPeriod ? '/' + clean(j.salaryPeriod, 10) : ''}`;
      }
      jobs.push({
        id: 'jobicy-' + Number(j.id),
        title,
        company: clean(j.companyName, 80),
        location: 'Remote, open to Ireland',
        workplace: 'remote',
        postedAt: isoDate(j.pubDate),
        salary,
        source: 'Jobicy',
        applyUrl,
        categories,
        sponsor: undefined,
      _key: 'jobicy',
        _expires: isoDate(j.expiryDate)
      });
    }
    if (!d.hasMore || !d.nextCursor) break;
    cursor = d.nextCursor;
    await sleep(400);
  }
  return { jobs, raw };
}

async function fetchGreenhouse(token, name) {
  const d = await getJson(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(token)}/jobs`);
  const jobs = [];
  const raw = (d.jobs || []).length;
  for (const j of d.jobs || []) {
    const loc = clean(j.location?.name, 120);
    if (!inIreland(loc)) continue;
    const title = clean(j.title);
    const applyUrl = httpsUrl(j.absolute_url);
    if (!title || !applyUrl) continue;
    const categories = classify(title);
    if (!categories) continue;
    jobs.push({
      id: `gh-${token}-${Number(j.id)}`,
      title,
      company: clean(j.company_name || name, 80),
      location: loc,
      workplace: workplace(loc),
      postedAt: isoDate(j.first_published || j.updated_at),
      salary: '',
      source: 'Greenhouse',
      applyUrl,
      categories,
      sponsor: undefined,
      _key: 'gh:' + token
    });
  }
  return { jobs, raw };
}

async function fetchAshby(token, name) {
  const d = await getJson(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(token)}`);
  const jobs = [];
  const raw = (d.jobs || []).length;
  for (const j of d.jobs || []) {
    if (j.isListed === false) continue;
    const locs = [j.location, ...(j.secondaryLocations || []).map((x) => x.location)].map((x) => clean(x, 120)).filter(Boolean);
    const country = clean(j.address?.postalAddress?.addressCountry, 60);
    const loc = locs.find(inIreland) || (/^ireland$/i.test(country) ? locs[0] || 'Ireland' : '');
    if (!loc) continue;
    const title = clean(j.title);
    const applyUrl = httpsUrl(j.jobUrl);
    if (!title || !applyUrl) continue;
    const categories = classify(title);
    if (!categories) continue;
    jobs.push({
      id: `ashby-${token}-${clean(j.id, 60)}`,
      title, company: name, location: loc,
      workplace: /hybrid/i.test(j.workplaceType || '') ? 'hybrid' : /remote/i.test(j.workplaceType || '') ? 'remote' : /on.?site/i.test(j.workplaceType || '') ? 'onsite' : workplace(loc),
      postedAt: isoDate(j.publishedAt), salary: '', source: 'Ashby', applyUrl, categories, sponsor: undefined, _key: 'ashby:' + token
    });
  }
  return { jobs, raw };
}

async function fetchLever(token, name) {
  const d = await getJson(`https://api.lever.co/v0/postings/${encodeURIComponent(token)}?mode=json`);
  const list = Array.isArray(d) ? d : [];
  const jobs = [];
  for (const j of list) {
    const locs = [j.categories?.location, ...(j.categories?.allLocations || [])].map((x) => clean(x, 120)).filter(Boolean);
    const loc = locs.find(inIreland) || (j.country === 'IE' ? locs[0] || 'Ireland' : '');
    if (!loc) continue;
    const title = clean(j.text);
    const applyUrl = httpsUrl(j.hostedUrl);
    if (!title || !applyUrl) continue;
    const categories = classify(title);
    if (!categories) continue;
    const wt = String(j.workplaceType || '').toLowerCase();
    jobs.push({
      id: `lever-${token}-${clean(j.id, 60)}`,
      title, company: name, location: loc,
      workplace: wt === 'hybrid' ? 'hybrid' : wt === 'remote' ? 'remote' : wt === 'on-site' ? 'onsite' : workplace(loc),
      postedAt: isoDate(j.createdAt), salary: '', source: 'Lever', applyUrl, categories, sponsor: undefined, _key: 'lever:' + token
    });
  }
  return { jobs, raw: list.length };
}

async function fetchSmartRecruiters(token, name) {
  const jobs = [];
  let raw = 0;
  for (let offset = 0; offset < 500; offset += 100) {
    const d = await getJson(`https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(token)}/postings?country=ie&limit=100&offset=${offset}`);
    const list = d.content || [];
    raw += list.length;
    for (const j of list) {
      if (String(j.location?.country || '').toLowerCase() !== 'ie') continue;
      const title = clean(j.name);
      const ident = clean(j.company?.identifier || token, 60);
      const applyUrl = httpsUrl(`https://jobs.smartrecruiters.com/${encodeURIComponent(ident)}/${encodeURIComponent(String(j.id))}`);
      if (!title || !applyUrl) continue;
      const categories = classify(title);
      if (!categories) continue;
      const loc = clean(j.location?.fullLocation || [j.location?.city, 'Ireland'].filter(Boolean).join(', '), 120);
      jobs.push({
        id: `sr-${token}-${clean(j.id, 60)}`,
        title, company: clean(j.company?.name || name, 80), location: loc,
        workplace: j.location?.remote ? 'remote' : j.location?.hybrid ? 'hybrid' : '',
        postedAt: isoDate(j.releasedDate), salary: '', source: 'SmartRecruiters', applyUrl, categories, sponsor: undefined, _key: 'sr:' + token
      });
    }
    if (list.length < 100) break;
    await sleep(300);
  }
  return { jobs, raw };
}

/* ---------------- main ---------------- */
const prev = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : { jobs: [] };
const prevJobs = Array.isArray(prev.jobs) ? prev.jobs : [];
const prevByKey = (key) => prevJobs.filter((j) => (j._key || '') === key);

const cfg = JSON.parse(fs.readFileSync(COMPANIES, 'utf8'));
const report = {};
let all = [];

async function runSource(key, label, fn) {
  const before = prevByKey(key);
  try {
    const { jobs: fresh, raw } = await fn();
    // An empty API response is treated as an outage. A response that has jobs
    // but none matching our filters is a legitimate "0".
    if (raw === 0 && before.length > 0) throw new Error('API returned no data, keeping previous ' + before.length);
    report[key] = { label, status: 'ok', count: fresh.length };
    all.push(...fresh);
  } catch (e) {
    report[key] = { label, status: 'failed (' + e.message + ')', count: before.length, kept: true };
    all.push(...before);
  }
}

await runSource('jobicy', 'Jobicy', fetchJobicy);
const BOARD_SOURCES = [
  ['greenhouse', 'gh', 'Greenhouse', fetchGreenhouse],
  ['ashby', 'ashby', 'Ashby', fetchAshby],
  ['lever', 'lever', 'Lever', fetchLever],
  ['smartrecruiters', 'sr', 'SmartRecruiters', fetchSmartRecruiters]
];
for (const [field, prefix, label, fn] of BOARD_SOURCES) {
  for (const b of cfg[field] || []) {
    await runSource(prefix + ':' + b.token, label + '/' + b.name, () => fn(b.token, b.name));
    await sleep(250);
  }
}

/* attach visa-sponsor info (recomputed every run, also for carried-over jobs) */
SPONSORS = loadSponsors();
let sponsored = 0;
for (const j of all) {
  const s = sponsorInfo(j.company);
  if (s) { j.sponsor = s; sponsored++; } else delete j.sponsor;
}
log(`Visa-sponsor matches: ${sponsored} of ${all.length} jobs`);

/* expire + de-duplicate (Greenhouse beats Jobicy) */
const now = Date.now();
all = all.filter((j) => {
  if (j._expires && new Date(j._expires) < now) return false;
  if (!j.postedAt || now - new Date(j.postedAt) > MAX_AGE_DAYS * 864e5) return false;   // too old or undated
  return true;
});
const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const seen = new Map();
const rank = (j) => (j.source === 'Jobicy' ? 1 : 0);   // company boards beat Jobicy when both list a job
for (const j of all.sort((a, b) => rank(a) - rank(b))) {
  const k = [norm(j.company), norm(j.title), j.source === 'Jobicy' ? 'r' : norm(j.location)].join('|');
  if (!seen.has(k)) seen.set(k, j);
}
const jobs = [...seen.values()].sort((a, b) => (b.postedAt || '').localeCompare(a.postedAt || '') || a.title.localeCompare(b.title));

/* summary */
log('\nSource                     status   jobs');
for (const r of Object.values(report)) log(r.label.padEnd(26), r.status.slice(0, 40).padEnd(8), r.count);
const bySource = jobs.reduce((m, j) => ((m[j.source] = (m[j.source] || 0) + 1), m), {});
log('\nAfter de-duplication:', JSON.stringify(bySource), '· total', jobs.length);

if (jobs.length === 0 && prevJobs.length > 0) { log('Refusing to overwrite good data with an empty list.'); process.exit(0); }
if (DRY) { log('(dry run, nothing written)'); process.exit(0); }

const same = JSON.stringify(jobs) === JSON.stringify(prevJobs);
if (same) { log('No changes, jobs.json left untouched.'); process.exit(0); }

const out = {
  updatedAt: new Date().toISOString(),
  sources: Object.fromEntries(Object.entries(report).map(([k, v]) => [k, { label: v.label, status: v.status, count: v.count }])),
  jobs
};
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT + '.tmp', JSON.stringify(out, null, 1) + '\n');
fs.renameSync(OUT + '.tmp', OUT);
log('Wrote data/jobs.json');
