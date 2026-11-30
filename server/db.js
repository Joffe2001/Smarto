// SQLite storage (built into Node 22.13+/24 as node:sqlite). One file: <data folder>/study.db
import { DatabaseSync } from 'node:sqlite';

export const SCHEMA_VERSION = 6;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS years (id INTEGER PRIMARY KEY, name TEXT NOT NULL, sort INTEGER DEFAULT 0, archived INTEGER DEFAULT 0, deleted_at TEXT, created_at TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS semesters (id INTEGER PRIMARY KEY, year_id INTEGER NOT NULL, name TEXT NOT NULL, status TEXT DEFAULT 'planned', notes TEXT DEFAULT '', sort INTEGER DEFAULT 0, deleted_at TEXT, created_at TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS courses (id INTEGER PRIMARY KEY, semester_id INTEGER NOT NULL, name TEXT NOT NULL, code TEXT DEFAULT '', credits REAL, counts_credits INTEGER DEFAULT 1, optional INTEGER DEFAULT 0,
  lecturer TEXT DEFAULT '', lecturer_contact TEXT DEFAULT '', office_hours TEXT DEFAULT '', grading TEXT DEFAULT '[]', info_md TEXT DEFAULT '', syllabus_resource_id INTEGER,
  sort INTEGER DEFAULT 0, archived INTEGER DEFAULT 0, deleted_at TEXT, created_at TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS folders (id INTEGER PRIMARY KEY, course_id INTEGER NOT NULL, parent_id INTEGER, name TEXT NOT NULL, sort INTEGER DEFAULT 0, archived INTEGER DEFAULT 0, deleted_at TEXT, created_at TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS topics (id INTEGER PRIMARY KEY, course_id INTEGER NOT NULL, name TEXT NOT NULL, description TEXT DEFAULT '', sort INTEGER DEFAULT 0, archived INTEGER DEFAULT 0, deleted_at TEXT, created_at TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS lessons (id INTEGER PRIMARY KEY, course_id INTEGER NOT NULL, title TEXT DEFAULT '', date TEXT, kind TEXT DEFAULT 'lecture', notes_md TEXT DEFAULT '', catch_up INTEGER DEFAULT 0, sort INTEGER DEFAULT 0, deleted_at TEXT, created_at TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS blobs (sha TEXT PRIMARY KEY, size INTEGER, created_at TEXT);
CREATE TABLE IF NOT EXISTS resources (id INTEGER PRIMARY KEY, course_id INTEGER, folder_id INTEGER, lesson_id INTEGER, title TEXT NOT NULL, kind TEXT NOT NULL, role TEXT DEFAULT 'material',
  source TEXT DEFAULT 'other', url TEXT, blob_sha TEXT, original_name TEXT, mime TEXT, body TEXT, tags TEXT DEFAULT '[]', notes TEXT DEFAULT '',
  text_content TEXT, text_status TEXT DEFAULT 'none', html_scripts INTEGER DEFAULT 1, html_external INTEGER DEFAULT 0, catch_up INTEGER DEFAULT 0, sort INTEGER DEFAULT 0,
  deleted_at TEXT, created_at TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS resource_versions (id INTEGER PRIMARY KEY, resource_id INTEGER NOT NULL, blob_sha TEXT, original_name TEXT, body TEXT, label TEXT DEFAULT '', created_at TEXT);
CREATE TABLE IF NOT EXISTS resource_topics (resource_id INTEGER NOT NULL, topic_id INTEGER NOT NULL, PRIMARY KEY (resource_id, topic_id));
CREATE TABLE IF NOT EXISTS resource_relations (resource_id INTEGER NOT NULL, related_id INTEGER NOT NULL, PRIMARY KEY (resource_id, related_id));
CREATE TABLE IF NOT EXISTS flags (id INTEGER PRIMARY KEY, resource_id INTEGER, course_id INTEGER, text TEXT NOT NULL, location TEXT DEFAULT '', status TEXT DEFAULT 'open', task_id INTEGER, deleted_at TEXT, created_at TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS tasks (id INTEGER PRIMARY KEY, course_id INTEGER, title TEXT NOT NULL, notes TEXT DEFAULT '', due_date TEXT, due_time TEXT, planned_date TEXT, planned_time TEXT,
  done INTEGER DEFAULT 0, done_at TEXT, origin TEXT DEFAULT 'manual', ref_type TEXT, ref_id INTEGER, deleted_at TEXT, created_at TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS assignments (id INTEGER PRIMARY KEY, course_id INTEGER, title TEXT NOT NULL, status TEXT DEFAULT 'not_started', instructions_md TEXT DEFAULT '',
  due_date TEXT, due_time TEXT, planned_date TEXT, planned_time TEXT, next_action TEXT DEFAULT '', notes_md TEXT DEFAULT '', draft_md TEXT DEFAULT '',
  grade TEXT DEFAULT '', feedback_md TEXT DEFAULT '', submitted_at TEXT, confirmation TEXT DEFAULT '', deleted_at TEXT, created_at TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS assignment_topics (assignment_id INTEGER NOT NULL, topic_id INTEGER NOT NULL, PRIMARY KEY (assignment_id, topic_id));
CREATE TABLE IF NOT EXISTS assignment_resources (assignment_id INTEGER NOT NULL, resource_id INTEGER NOT NULL, role TEXT DEFAULT 'attachment', PRIMARY KEY (assignment_id, resource_id));
CREATE TABLE IF NOT EXISTS checklist (id INTEGER PRIMARY KEY, owner_type TEXT NOT NULL, owner_id INTEGER NOT NULL, text TEXT NOT NULL, done INTEGER DEFAULT 0, sort INTEGER DEFAULT 0, created_at TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS exams (id INTEGER PRIMARY KEY, course_id INTEGER, title TEXT NOT NULL, date TEXT, time TEXT, location TEXT DEFAULT '', notes_md TEXT DEFAULT '', grade TEXT DEFAULT '', deleted_at TEXT, created_at TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS exam_topics (exam_id INTEGER NOT NULL, topic_id INTEGER NOT NULL, PRIMARY KEY (exam_id, topic_id));
CREATE TABLE IF NOT EXISTS exam_resources (exam_id INTEGER NOT NULL, resource_id INTEGER NOT NULL, PRIMARY KEY (exam_id, resource_id));
CREATE TABLE IF NOT EXISTS reminders (id INTEGER PRIMARY KEY, target_type TEXT NOT NULL, target_id INTEGER NOT NULL, remind_at TEXT NOT NULL, offset_minutes INTEGER, label TEXT DEFAULT '', status TEXT DEFAULT 'pending', created_at TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS today (id INTEGER PRIMARY KEY, date TEXT NOT NULL, text TEXT NOT NULL, ref_type TEXT, ref_id INTEGER, done INTEGER DEFAULT 0, sort INTEGER DEFAULT 0, created_at TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS summary_chapters (id INTEGER PRIMARY KEY, course_id INTEGER NOT NULL, topic_id INTEGER, title TEXT NOT NULL, body_md TEXT DEFAULT '', sort INTEGER DEFAULT 0, deleted_at TEXT, created_at TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS summary_sources (chapter_id INTEGER NOT NULL, resource_id INTEGER NOT NULL, PRIMARY KEY (chapter_id, resource_id));
CREATE TABLE IF NOT EXISTS summary_versions (id INTEGER PRIMARY KEY, course_id INTEGER NOT NULL, snapshot TEXT NOT NULL, reason TEXT DEFAULT '', created_at TEXT);
CREATE TABLE IF NOT EXISTS proposals (id INTEGER PRIMARY KEY, course_id INTEGER NOT NULL, body_md TEXT NOT NULL, origin TEXT DEFAULT 'other', source_ids TEXT DEFAULT '[]', status TEXT DEFAULT 'open', created_at TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS applications (id INTEGER PRIMARY KEY, course_id INTEGER, topic_id INTEGER, resource_id INTEGER, title TEXT NOT NULL, learned TEXT DEFAULT '', target TEXT DEFAULT 'both', target_other TEXT DEFAULT '',
  problem TEXT DEFAULT '', proposal TEXT DEFAULT '', benefit TEXT DEFAULT '', questions TEXT DEFAULT '', acceptance TEXT DEFAULT '', next_action TEXT DEFAULT '', status TEXT DEFAULT 'idea',
  deleted_at TEXT, created_at TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS activity (id INTEGER PRIMARY KEY, entity_type TEXT NOT NULL, entity_id INTEGER NOT NULL, last_opened_at TEXT, position TEXT DEFAULT '', scroll REAL, next_step TEXT DEFAULT '', done INTEGER DEFAULT 0, created_at TEXT, updated_at TEXT, UNIQUE(entity_type, entity_id));
CREATE INDEX IF NOT EXISTS idx_res_course ON resources(course_id);
CREATE INDEX IF NOT EXISTS idx_res_blob ON resources(blob_sha);
`;

export const now = () => new Date().toISOString();

export function openDb(file) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=OFF; PRAGMA busy_timeout=3000;');
  const v = db.prepare('PRAGMA user_version').get().user_version;
  if (v > SCHEMA_VERSION) { db.close(); throw new Error(`Database schema ${v} is newer than this app (${SCHEMA_VERSION})`); }
  db.exec(SCHEMA);
  if (v < 2) migrateTo2(db, v === 0);
  if (v < 3) migrateTo3(db);
  if (v < 4) migrateTo4(db);
  if (v < 5) migrateTo5(db);
  if (v < 6) { addCol(db, 'sessions', "resource_ids TEXT DEFAULT '[]'"); db.exec('PRAGMA user_version=6'); } // v6: lessons on selected files
  return db;
}

const hasCol = (db, t, c) => db.prepare(`PRAGMA table_info(${t})`).all().some(x => x.name === c);
const addCol = (db, t, def) => { if (!hasCol(db, t, def.split(' ')[0])) db.exec(`ALTER TABLE ${t} ADD COLUMN ${def}`); };

// v2: configurable projects (instead of fixed targets), course identity, sample-data flags. A fresh database starts empty (onboarding).
function migrateTo2(db, fresh) {
  db.exec('BEGIN');
  try {
    for (const t of ['years', 'semesters', 'courses']) addCol(db, t, 'sample INTEGER DEFAULT 0');
    addCol(db, 'courses', "color TEXT DEFAULT ''");
    addCol(db, 'courses', "icon TEXT DEFAULT ''");
    db.exec(`CREATE TABLE IF NOT EXISTS projects (id INTEGER PRIMARY KEY, name TEXT NOT NULL, description TEXT DEFAULT '', color TEXT DEFAULT '', archived INTEGER DEFAULT 0, sample INTEGER DEFAULT 0, sort INTEGER DEFAULT 0, deleted_at TEXT, created_at TEXT, updated_at TEXT);
      CREATE TABLE IF NOT EXISTS application_projects (application_id INTEGER NOT NULL, project_id INTEGER NOT NULL, PRIMARY KEY (application_id, project_id));`);
    if (!fresh) {
      // v1 stored a fixed target per application ('resego' | 'tori' | 'both' | 'other'). Turn the ones in use into editable projects.
      const t = now();
      const ids = {};
      const project = name => ids[name] ??= Number(db.prepare('INSERT INTO projects (name, sort, created_at, updated_at) VALUES (?,?,?,?)').run(name, Object.keys(ids).length + 1, t, t).lastInsertRowid);
      const link = db.prepare('INSERT OR IGNORE INTO application_projects (application_id, project_id) VALUES (?,?)');
      for (const a of db.prepare('SELECT id, target, target_other FROM applications').all()) {
        const names = a.target === 'resego' ? ['ReSeGo'] : a.target === 'tori' ? ['Tori'] : a.target === 'both' ? ['ReSeGo', 'Tori'] : [a.target_other?.trim() || 'פרויקט אחר'];
        for (const n of names) link.run(a.id, project(n));
      }
      db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('onboarded', '1')").run();
    }
    db.exec('PRAGMA user_version=2');
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

// v3: summaries live in folders (any depth) instead of one master summary per course. Existing chapters become summaries at the top level.
function migrateTo3(db) {
  db.exec('BEGIN');
  try {
    db.exec('CREATE TABLE IF NOT EXISTS summary_folders (id INTEGER PRIMARY KEY, course_id INTEGER NOT NULL, parent_id INTEGER, name TEXT NOT NULL, sort INTEGER DEFAULT 0, deleted_at TEXT, created_at TEXT, updated_at TEXT)');
    addCol(db, 'summary_chapters', 'folder_id INTEGER');
    db.exec('PRAGMA user_version=3');
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

// v4 (Smarto): packages, located chunks, jobs, topic coverage facts, assignment scope snapshots, tutoring, evidence, usage.
// Additive only: no existing column or row is changed, so v3 data keeps working and a v3 backup still restores.
function migrateTo4(db) {
  db.exec('BEGIN');
  try {
    // Package provenance on structure rows. pkg_base = the values the package last provided (3-way merge on update).
    for (const t of ['years', 'semesters', 'courses', 'topics']) { addCol(db, t, "pkg TEXT DEFAULT ''"); addCol(db, t, "pkg_ref TEXT DEFAULT ''"); addCol(db, t, 'pkg_base TEXT'); }
    addCol(db, 'semesters', 'collapsed INTEGER DEFAULT 0');
    addCol(db, 'courses', "choice TEXT DEFAULT ''"); // "group:option" for specialization courses
    // Topic coverage: planned (package/syllabus) and taught (learner confirmed) are stored; present/practiced/mastery are derived.
    addCol(db, 'topics', "origin TEXT DEFAULT 'user'"); // official | inferred | enrichment | user
    addCol(db, 'topics', 'planned INTEGER DEFAULT 0');
    addCol(db, 'topics', "planned_week TEXT DEFAULT ''");
    addCol(db, 'topics', 'taught_at TEXT');
    addCol(db, 'topics', 'taught_lesson_id INTEGER');
    addCol(db, 'topics', "objectives TEXT DEFAULT '[]'");
    addCol(db, 'topics', "prerequisites TEXT DEFAULT '[]'");
    addCol(db, 'topics', "source_note TEXT DEFAULT ''");
    addCol(db, 'topics', "summary_md TEXT DEFAULT ''");
    addCol(db, 'topics', "keywords TEXT DEFAULT '[]'");
    // Extraction state per resource: what was processed, how well, and whether the learner reviewed it.
    addCol(db, 'resources', 'chunked_sha TEXT');
    addCol(db, 'resources', 'coverage TEXT');
    addCol(db, 'resources', 'extract_reviewed INTEGER DEFAULT 0');
    addCol(db, 'resources', "gen_kind TEXT DEFAULT ''"); // topic_short | topic_detailed | exam_sheet | master (generated summaries)
    addCol(db, 'resources', 'gen_topic_id INTEGER');
    addCol(db, 'resources', "citations TEXT DEFAULT '[]'");
    addCol(db, 'resources', 'gen_body TEXT'); // body as generated; differs from body once the learner edits it
    addCol(db, 'resources', 'stale INTEGER DEFAULT 0');
    addCol(db, 'resources', 'aligned_resource_id INTEGER'); // recording -> slide deck it was aligned with
    addCol(db, 'proposals', 'resource_id INTEGER');
    addCol(db, 'proposals', "kind TEXT DEFAULT ''");
    addCol(db, 'lessons', 'number INTEGER');
    db.exec(`
CREATE TABLE IF NOT EXISTS packages (id INTEGER PRIMARY KEY, key TEXT UNIQUE NOT NULL, version TEXT NOT NULL, name TEXT NOT NULL, manifest TEXT NOT NULL, choices TEXT DEFAULT '{}', installed_at TEXT, updated_at TEXT, removed_at TEXT);
CREATE TABLE IF NOT EXISTS chunks (id INTEGER PRIMARY KEY, resource_id INTEGER NOT NULL, blob_sha TEXT, ord INTEGER NOT NULL, loc_type TEXT NOT NULL, loc TEXT NOT NULL, loc_json TEXT DEFAULT '{}', heading TEXT DEFAULT '', text TEXT NOT NULL, created_at TEXT);
CREATE INDEX IF NOT EXISTS idx_chunks_res ON chunks(resource_id, blob_sha);
CREATE TABLE IF NOT EXISTS jobs (id INTEGER PRIMARY KEY, kind TEXT NOT NULL, resource_id INTEGER, status TEXT DEFAULT 'queued', progress REAL DEFAULT 0, message TEXT DEFAULT '', error TEXT DEFAULT '', attempts INTEGER DEFAULT 0, input_sha TEXT, options TEXT DEFAULT '{}', result TEXT, created_at TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS topic_detections (id INTEGER PRIMARY KEY, resource_id INTEGER NOT NULL, course_id INTEGER, name TEXT NOT NULL, topic_id INTEGER, chunk_ids TEXT DEFAULT '[]', method TEXT DEFAULT 'heading', status TEXT DEFAULT 'pending', created_at TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS assignment_scopes (id INTEGER PRIMARY KEY, assignment_id INTEGER NOT NULL, version INTEGER NOT NULL, topics TEXT DEFAULT '[]', techniques TEXT DEFAULT '[]', restrictions TEXT DEFAULT '', source_refs TEXT DEFAULT '[]', reason TEXT DEFAULT '', created_at TEXT, UNIQUE(assignment_id, version));
CREATE TABLE IF NOT EXISTS sessions (id INTEGER PRIMARY KEY, course_id INTEGER, topic_id INTEGER, assignment_id INTEGER, scope_version INTEGER, mode TEXT DEFAULT 'learn', scope TEXT DEFAULT 'course', minutes INTEGER DEFAULT 15, status TEXT DEFAULT 'active', step TEXT DEFAULT 'start', next_step TEXT DEFAULT '', current_question_id INTEGER, hint_level INTEGER DEFAULT 0, provider TEXT DEFAULT '', created_at TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY, session_id INTEGER NOT NULL, role TEXT NOT NULL, kind TEXT DEFAULT 'text', content TEXT NOT NULL, citations TEXT DEFAULT '[]', label TEXT DEFAULT '', provider TEXT DEFAULT '', model TEXT DEFAULT '', created_at TEXT);
CREATE INDEX IF NOT EXISTS idx_msg_session ON messages(session_id);
CREATE TABLE IF NOT EXISTS questions (id INTEGER PRIMARY KEY, course_id INTEGER, topic_id INTEGER, session_id INTEGER, assignment_id INTEGER, format TEXT NOT NULL, skill TEXT DEFAULT '', prompt TEXT NOT NULL, choices TEXT DEFAULT '[]', answer_key TEXT DEFAULT '', accepted TEXT DEFAULT '[]', rubric TEXT DEFAULT '', explanation TEXT DEFAULT '', code TEXT DEFAULT '', difficulty INTEGER DEFAULT 1, citations TEXT DEFAULT '[]', source_shas TEXT DEFAULT '[]', enrichment INTEGER DEFAULT 0, status TEXT DEFAULT 'active', status_reason TEXT DEFAULT '', variant_of INTEGER, origin TEXT DEFAULT '', created_at TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS attempts (id INTEGER PRIMARY KEY, question_id INTEGER NOT NULL, session_id INTEGER, topic_id INTEGER, answer TEXT DEFAULT '', verdict TEXT DEFAULT 'ungraded', hints_used INTEGER DEFAULT 0, independent INTEGER DEFAULT 1, difficulty INTEGER DEFAULT 1, format TEXT DEFAULT '', misconceptions TEXT DEFAULT '[]', feedback TEXT DEFAULT '', grader TEXT DEFAULT '', source_shas TEXT DEFAULT '[]', retrieval INTEGER DEFAULT 0, disputed INTEGER DEFAULT 0, dispute_note TEXT DEFAULT '', voided INTEGER DEFAULT 0, void_reason TEXT DEFAULT '', regraded_from TEXT, created_at TEXT, updated_at TEXT);
CREATE INDEX IF NOT EXISTS idx_att_topic ON attempts(topic_id);
CREATE TABLE IF NOT EXISTS usage (id INTEGER PRIMARY KEY, provider TEXT NOT NULL, model TEXT NOT NULL, purpose TEXT DEFAULT '', session_id INTEGER, input_tokens INTEGER DEFAULT 0, output_tokens INTEGER DEFAULT 0, cost_usd REAL, status TEXT DEFAULT 'ok', error TEXT DEFAULT '', shared_summary TEXT DEFAULT '', created_at TEXT);
CREATE TABLE IF NOT EXISTS progress_resets (id INTEGER PRIMARY KEY, scope TEXT NOT NULL, ref_id INTEGER, before TEXT, created_at TEXT);
`);
    db.exec('PRAGMA user_version=4');
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

// v5: bulk import with a traceable outcome per file, nested topics, material type (separate from topic), courses studied ahead of their semester.
// Additive only, like v4.
function migrateTo5(db) {
  db.exec('BEGIN');
  try {
    addCol(db, 'topics', 'parent_id INTEGER');
    addCol(db, 'topics', "aliases TEXT DEFAULT '[]'");
    addCol(db, 'resources', "material_type TEXT DEFAULT ''"); // slides | reading | exercise | solution | assignment | summary | transcript | syllabus | other
    addCol(db, 'resources', 'import_id INTEGER');
    addCol(db, 'resources', 'solution_for INTEGER'); // answer key -> the exercise it solves
    addCol(db, 'courses', 'study_now INTEGER DEFAULT 0'); // learner started a planned-semester course early
    db.exec(`
CREATE TABLE IF NOT EXISTS imports (id INTEGER PRIMARY KEY, label TEXT DEFAULT '', status TEXT DEFAULT 'receiving', expected INTEGER DEFAULT 0, ai TEXT DEFAULT '', undone_at TEXT, created_at TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS import_items (id INTEGER PRIMARY KEY, import_id INTEGER NOT NULL, ord INTEGER DEFAULT 0, name TEXT NOT NULL, rel_path TEXT DEFAULT '', size INTEGER DEFAULT 0, sha TEXT,
  resource_id INTEGER, status TEXT DEFAULT 'received', outcome TEXT DEFAULT '', reason TEXT DEFAULT '', proposal TEXT DEFAULT '{}', evidence TEXT DEFAULT '[]', confidence TEXT DEFAULT '', error TEXT DEFAULT '',
  duplicate_of INTEGER, version_of INTEGER, created_at TEXT, updated_at TEXT);
CREATE INDEX IF NOT EXISTS idx_items_import ON import_items(import_id);
`);
    db.exec('PRAGMA user_version=5');
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

// Column whitelist per table, read from the live schema (guards dynamic SQL).
export function tableColumns(db) {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name);
  const out = {};
  for (const t of tables) out[t] = db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name);
  return out;
}
