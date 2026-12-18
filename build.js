#!/usr/bin/env node
/**
 * Vault indexer. Scans /uploads for files (pdf, docx, xlsx, pptx, csv, zip...) and writes resources.json.
 *
 *   uploads/<Category>/<file>.pdf   -> category = folder name
 *   uploads/<file>.pdf              -> category = "General"
 *
 * Optional: uploads/meta.json to override anything per file, keyed by path
 * relative to /uploads:
 *   {
 *     "DevOps/kubernetes-cheat-sheet.pdf": {
 *       "title": "Kubernetes Cheat Sheet",
 *       "description": "One-page kubectl reference.",
 *       "featured": true,   (shown as "Start here" at the top)
 *       "tags": ["k8s", "kubectl"],
 *       "dateAdded": "2026-12-01"
 *     }
 *   }
 *
 * Run locally: node build.js (add --watch to auto-reindex)    Cloudflare Pages build command: node build.js
 * No dependencies.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = __dirname;
const UPLOADS = path.join(ROOT, 'uploads');
const OUT = path.join(ROOT, 'resources.json');
const EXTS = ['pdf','docx','doc','xlsx','xls','csv','pptx','ppt','zip','txt','md'];
const ACRONYMS = new Set(['aws','ec2','s3','iam','vpc','ci','cd','cicd','k8s','sre','api','sql','ssh','dns','cli','gcp','eks','ecs','rds','sdk','ai','ml','it','qa','tcp','http','https','ssl','tls','yaml','json']);

const SPECIAL = { devops: 'DevOps', k8s: 'K8s', github: 'GitHub', gitlab: 'GitLab', devsecops: 'DevSecOps', mlops: 'MLOps', linkedin: 'LinkedIn' };

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.name.startsWith('.')) return [];
    if (e.isDirectory()) return walk(p);
    return EXTS.includes(path.extname(e.name).slice(1).toLowerCase()) ? [p] : [];
  });
}
const pretty = (base) =>
  base.replace(/[-_]+/g, ' ').trim().split(/\s+/).map((w) => {
    const l = w.toLowerCase();
    if (SPECIAL[l]) return SPECIAL[l];
    if (ACRONYMS.has(l)) return l.toUpperCase();
    return w === l ? w[0].toUpperCase() + w.slice(1) : w;
  }).join(' ');
const fmtSize = (b) => (b < 1024 * 1024 ? Math.max(1, Math.round(b / 1024)) + ' KB' : (b / 1024 / 1024).toFixed(1) + ' MB');
function gitDate(file) {
  try {
    const out = execFileSync('git', ['log', '-1', '--format=%cs', '--', file], { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    return out || null;
  } catch (e) { return null; }
}

function build() {
  if (!fs.existsSync(UPLOADS)) fs.mkdirSync(UPLOADS, { recursive: true });
  let meta = {};
  const metaPath = path.join(UPLOADS, 'meta.json');
  if (fs.existsSync(metaPath)) {
    try { meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')); }
    catch (e) { console.error('uploads/meta.json is invalid JSON:', e.message); throw e; }
  }

  const resources = walk(UPLOADS).map((abs) => {
    const rel = path.relative(UPLOADS, abs).split(path.sep).join('/');
    const parts = rel.split('/');
    const ext = path.extname(abs).slice(1).toLowerCase();
    const base = path.basename(abs, path.extname(abs)).trim();
    const category = parts.length > 1 ? parts[0] : 'General';
    const st = fs.statSync(abs);
    const m = meta[rel] || {};
    const slug = base.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    return {
      id: rel,
      title: m.title || pretty(base),
      category: m.category || category,
      description: m.description || '',
      fileType: ext.toUpperCase(),
      fileSize: fmtSize(st.size),
      dateAdded: m.dateAdded || gitDate(abs) || st.mtime.toISOString().slice(0, 10),
      featured: !!m.featured,
      filePath: './uploads/' + parts.map(encodeURIComponent).join('/'),
      tags: [...new Set([...(m.tags || []), ...slug, category.toLowerCase()])]
    };
  }).sort((a, b) => b.dateAdded.localeCompare(a.dateAdded) || a.title.localeCompare(b.title));

  fs.writeFileSync(OUT, JSON.stringify({ generated: new Date().toISOString(), resources }, null, 2) + '\n');
  console.log(`resources.json: ${resources.length} file(s) indexed`);
}

build();

// node build.js --watch  → re-index automatically whenever /uploads changes
if (process.argv.includes('--watch')) {
  let t;
  console.log('Watching /uploads for changes... (Ctrl+C to stop)');
  fs.watch(UPLOADS, { recursive: true }, () => {
    clearTimeout(t);
    t = setTimeout(() => { try { build(); } catch (e) { console.error(e.message); } }, 300);
  });
}
