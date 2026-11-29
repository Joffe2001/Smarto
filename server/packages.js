// Study packages: declarative JSON (packages/schema/smarto-package.schema.json) → years, semesters, courses, topics.
// Install and update are previewed first and applied as a 3-way merge:
//   base = what the package provided last time (row.pkg_base), current = the row now, next = the new package.
//   next == base → nothing to do; current == base → take next; otherwise the learner changed it → keep theirs, report a conflict.
// Nothing is ever deleted: items that disappear from a package, and everything on uninstall, stay as the learner's own rows.
import fs from 'node:fs';
import path from 'node:path';
import { validate } from './schema.js';

const ROOT = path.join(import.meta.dirname, '..', 'packages');
export const SCHEMA = JSON.parse(fs.readFileSync(path.join(ROOT, 'schema', 'smarto-package.schema.json'), 'utf8'));
export const nameKey = s => String(s ?? '').normalize('NFKC').replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
const cmpVer = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0; };
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export function builtinPackages() {
  return fs.readdirSync(ROOT, { withFileTypes: true }).filter(d => d.isDirectory() && d.name !== 'schema')
    .map(d => path.join(ROOT, d.name, 'smarto-package.json')).filter(f => fs.existsSync(f))
    .map(f => JSON.parse(fs.readFileSync(f, 'utf8')));
}

// Throws a 400-style error listing every schema problem. Also checks cross references the schema cannot express.
export function checkPackage(pkg, appVersion) {
  if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) throw bad(['package must be a JSON object']);
  const errors = validate(SCHEMA, pkg);
  if (!errors.length) {
    const sources = new Set((pkg.provenance?.sources || []).map(s => s.id));
    const groups = Object.fromEntries((pkg.choice_groups || []).map(g => [g.id, new Set(g.options.map(o => o.id))]));
    const refs = new Set();
    const seen = r => { if (refs.has(r)) errors.push(`duplicate ref "${r}"`); refs.add(r); };
    for (const y of pkg.structure.years) { seen(y.ref); for (const s of y.semesters) { seen(s.ref); for (const c of s.courses) {
      seen(c.ref);
      if (c.source && !sources.has(c.source)) errors.push(`${c.ref}: unknown source "${c.source}"`);
      if (c.choice) { const [g, o] = c.choice.split(':'); if (!groups[g]?.has(o)) errors.push(`${c.ref}: unknown choice "${c.choice}"`); }
      const trefs = new Set((c.topics || []).map(t => t.ref));
      for (const t of c.topics || []) { seen(t.ref); for (const p of t.prerequisites || []) if (!trefs.has(p)) errors.push(`${t.ref}: prerequisite "${p}" not in course`); if (t.source && !sources.has(t.source)) errors.push(`${t.ref}: unknown source "${t.source}"`); }
    } } }
    if (pkg.compatibility?.smarto_min && cmpVer(appVersion, pkg.compatibility.smarto_min) < 0) errors.push(`needs Smarto ${pkg.compatibility.smarto_min} or newer (this is ${appVersion})`);
  }
  if (errors.length) throw bad(errors);
  return pkg;
}
const bad = errors => Object.assign(new Error('החבילה אינה תקינה: ' + errors.slice(0, 5).join('; ')), { status: 400, extra: { errors } });

// Values the package controls per level. createOnly fields are set once and then belong to the learner (status, collapsed).
function values(level, x, extra = {}) {
  if (level === 'years') return { name: x.name };
  if (level === 'semesters') return { name: x.name };
  if (level === 'courses') return { name: x.name, credits: x.credits ?? null, counts_credits: x.counts_credits === false ? 0 : 1, choice: x.choice || '' };
  return { name: x.name, origin: x.origin, planned: 1, planned_week: x.planned_week || '', keywords: JSON.stringify(x.keywords || []), objectives: JSON.stringify(x.objectives || []),
    prerequisites: JSON.stringify(x.prerequisites || []), source_note: extra.sourceTitle || '' };
}
const createOnly = (level, x) => level === 'semesters' ? { status: x.default_status || 'planned', collapsed: x.default_status === 'active' ? 0 : 1, notes: x.note || '' }
  : level === 'courses' ? { optional: x.enrollment === 'placement_dependent' || x.enrollment === 'choice' ? 1 : 0, info_md: x.note || '' } : {};
const PARENT = { semesters: 'year_id', courses: 'semester_id', topics: 'course_id' };

export function plan(ctx, pkg, choices = {}) {
  const { q } = ctx;
  const sources = Object.fromEntries((pkg.provenance?.sources || []).map(s => [s.id, s.title]));
  const items = [];
  const claimed = new Set(); // row ids matched in this run, per level (one row is never matched twice)
  const match = (level, x, parentId) => {
    const live = q(`SELECT * FROM ${level} WHERE deleted_at IS NULL${parentId != null ? ` AND ${PARENT[level]}=?` : ''}`, ...(parentId != null ? [parentId] : []));
    const free = live.filter(r => !claimed.has(`${level}:${r.id}`));
    const keys = [x.name, ...(x.aliases || [])].map(nameKey);
    return free.find(r => r.pkg === pkg.id && r.pkg_ref === x.ref) || free.find(r => !r.pkg_ref && keys.includes(nameKey(r.name)));
  };
  const visit = (level, x, parent, parentId) => {
    const next = values(level, x, { sourceTitle: sources[x.source] });
    const row = parentId === undefined && level !== 'years' ? null : match(level, x, level === 'years' ? null : parentId);
    const it = { level, ref: x.ref, parent, name: x.name, next, create: createOnly(level, x), row_id: row?.id ?? null, changes: {}, conflicts: [] };
    if (!row) it.action = 'create';
    else {
      claimed.add(`${level}:${row.id}`);
      const base = row.pkg_base ? JSON.parse(row.pkg_base) : null;
      for (const [f, v] of Object.entries(next)) {
        const cur = row[f];
        if (same(cur, v)) continue;
        if (base && same(base[f], v)) continue; // package did not change this field; any difference is the learner's
        if (base ? same(cur, base[f]) : (cur == null || cur === '')) it.changes[f] = { from: cur, to: v };
        else it.conflicts.push({ field: f, yours: cur, package: v });
      }
      it.action = !base || row.pkg !== pkg.id ? 'adopt' : Object.keys(it.changes).length ? 'update' : 'unchanged';
    }
    items.push(it);
    return it.row_id; // undefined children of a new parent are always created
  };
  for (const y of pkg.structure.years) {
    const yid = visit('years', y, null, null);
    for (const s of y.semesters) {
      const sid = yid ? visit('semesters', s, y.ref, yid) : visit('semesters', s, y.ref, undefined);
      for (const c of s.courses) {
        if (c.choice) { const [g, o] = c.choice.split(':'); if (choices[g] !== o) continue; }
        const cid = sid ? visit('courses', c, s.ref, sid) : visit('courses', c, s.ref, undefined);
        for (const t of c.topics || []) cid ? visit('topics', t, c.ref, cid) : visit('topics', t, c.ref, undefined);
      }
    }
  }
  const inPkg = new Set(items.map(i => `${i.level}:${i.ref}`));
  const kept = ['years', 'semesters', 'courses', 'topics'].flatMap(l => q(`SELECT id, name, pkg_ref FROM ${l} WHERE pkg=? AND deleted_at IS NULL`, pkg.id)
    .filter(r => !inPkg.has(`${l}:${r.pkg_ref}`)).map(r => ({ level: l, id: r.id, name: r.name })));
  const installed = ctx.one('SELECT * FROM packages WHERE key=?', pkg.id);
  const count = a => items.filter(i => i.action === a).length;
  return { package: { id: pkg.id, version: pkg.version, name: pkg.name, installed: installed && !installed.removed_at ? installed.version : null },
    summary: { create: count('create'), adopt: count('adopt'), update: count('update'), unchanged: count('unchanged'), conflicts: items.reduce((n, i) => n + i.conflicts.length, 0), kept: kept.length },
    items, kept, review_notes: pkg.review_notes || [], choice_groups: pkg.choice_groups || [], choices };
}

export function apply(ctx, pkg, choices = {}) {
  const { tx, insert, run, one, now } = ctx;
  return tx(() => {
    const p = plan(ctx, pkg, choices);
    const ids = {};
    for (const it of p.items) {
      const parentCol = PARENT[it.level];
      const base = JSON.stringify(it.next);
      if (it.action === 'create') {
        const parent = parentCol ? ids[`${it.parent}`] : null;
        const sort = parentCol ? one(`SELECT COUNT(*) n FROM ${it.level} WHERE ${parentCol}=?`, parent).n + 1 : one(`SELECT COUNT(*) n FROM ${it.level}`).n + 1;
        ids[it.ref] = insert(it.level, { ...it.next, ...it.create, ...(parentCol ? { [parentCol]: parent } : {}), sort, pkg: pkg.id, pkg_ref: it.ref, pkg_base: base }).id;
      } else {
        ids[it.ref] = it.row_id;
        const set = Object.fromEntries(Object.entries(it.changes).map(([f, c]) => [f, c.to]));
        const keys = Object.keys(set);
        run(`UPDATE ${it.level} SET ${[...keys.map(k => k + '=?'), 'pkg=?', 'pkg_ref=?', 'pkg_base=?', 'updated_at=?'].join(',')} WHERE id=?`, ...keys.map(k => set[k]), pkg.id, it.ref, base, now(), it.row_id);
      }
    }
    // Topic prerequisites are package refs; keep them as refs (resolved on read) so they survive renames.
    const t = now();
    const existing = one('SELECT id FROM packages WHERE key=?', pkg.id);
    if (existing) run('UPDATE packages SET version=?, name=?, manifest=?, choices=?, updated_at=?, removed_at=NULL WHERE id=?', pkg.version, pkg.name, JSON.stringify(pkg), JSON.stringify(choices), t, existing.id);
    else run('INSERT INTO packages (key, version, name, manifest, choices, installed_at, updated_at) VALUES (?,?,?,?,?,?,?)', pkg.id, pkg.version, pkg.name, JSON.stringify(pkg), JSON.stringify(choices), t, t);
    return { ...p.summary, conflicts: p.items.flatMap(i => i.conflicts.map(c => ({ ...c, level: i.level, name: i.name }))) };
  });
}

// Uninstall forgets the package; every row stays and becomes the learner's own (pkg cleared). Nothing is deleted.
export function uninstall(ctx, key) {
  const { tx, run, q, now } = ctx;
  return tx(() => {
    const kept = Object.fromEntries(['years', 'semesters', 'courses', 'topics'].map(l => [l, q(`SELECT id FROM ${l} WHERE pkg=?`, key).length]));
    for (const l of Object.keys(kept)) run(`UPDATE ${l} SET pkg='', pkg_ref='', pkg_base=NULL WHERE pkg=?`, key);
    run('UPDATE packages SET removed_at=? WHERE key=?', now(), key);
    return { ok: true, kept };
  });
}

// A package skeleton from the learner's own structure, to share or to start a package for another program. No files, notes or progress.
export function exportFromData(ctx, { id = 'my-study-package', name = 'החבילה שלי' } = {}) {
  const { q } = ctx;
  const ref = (p, n) => `${p}-${n}`;
  const years = q('SELECT * FROM years WHERE deleted_at IS NULL AND sample=0 ORDER BY sort, id').map(y => ({ ref: ref('y', y.id), name: y.name,
    semesters: q('SELECT * FROM semesters WHERE year_id=? AND deleted_at IS NULL ORDER BY sort, id', y.id).map(s => ({ ref: ref('s', s.id), name: s.name, default_status: ['active', 'planned', 'done'].includes(s.status) ? s.status : 'planned',
      courses: q('SELECT * FROM courses WHERE semester_id=? AND deleted_at IS NULL ORDER BY sort, id', s.id).map(c => ({ ref: ref('c', c.id), name: c.name, credits: c.credits, ...(c.counts_credits ? {} : { counts_credits: false }),
        topics: q('SELECT * FROM topics WHERE course_id=? AND deleted_at IS NULL ORDER BY sort, id', c.id).map(t => ({ ref: ref('t', t.id), name: t.name, origin: ['official', 'inferred', 'enrichment'].includes(t.origin) ? t.origin : 'inferred' })) })) })) }));
  return { format: 'smarto-package/1', id, version: '0.1.0', name, language: 'he', provenance: { compiled_at: new Date().toISOString().slice(0, 10), sources: [] }, structure: { years } };
}
