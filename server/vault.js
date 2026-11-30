// Local credential storage. Secrets never go to the database, backups, packages, exports, logs or API responses.
// Where the OS offers a user-bound secret store, the secret is kept there; otherwise in a plain file readable only by this user.
//   Windows: DPAPI (CurrentUser). The ciphertext is in <data>/secrets.json; the key that decrypts it belongs to the Windows login,
//            not to this folder, so copying the folder to another account or computer does not reveal the secret.
//   macOS:   login Keychain, through the `security` tool (secret passed on stdin, not on the command line).
//   Linux:   Secret Service (GNOME Keyring / KWallet) through `secret-tool`, when installed.
//   Fallback ('file'): PLAINTEXT JSON with mode 600. Not encrypted; protected only by file permissions. The UI says so.
// SMARTO_SECRET_BACKEND=file forces the fallback (tests, portable installs).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const SERVICE = 'smarto';
const run = (cmd, args, input) => {
  const r = spawnSync(cmd, args, { input, encoding: 'utf8', windowsHide: true, timeout: 20000 });
  if (r.error || r.status !== 0) throw new Error(`${cmd} failed`); // stderr deliberately not included: it can echo input
  return r.stdout;
};
const PS = ['-NoProfile', '-NonInteractive', '-Command'];
const dpapi = {
  name: 'dpapi',
  protect: s => run('powershell.exe', [...PS, "Add-Type -AssemblyName System.Security; $i=[Console]::In.ReadToEnd(); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($i),$null,'CurrentUser'))"], s).trim(),
  unprotect: b => run('powershell.exe', [...PS, "Add-Type -AssemblyName System.Security; $i=[Console]::In.ReadToEnd().Trim(); [Console]::Out.Write([Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($i),$null,'CurrentUser')))"], b),
};
// Keychain / Secret Service hold the secret themselves; the JSON file only records that it exists.
const q = s => `"${String(s).replace(/(["\\])/g, '\\$1')}"`;
const keychain = {
  name: 'keychain',
  put: (n, s) => run('security', ['-i'], `add-generic-password -U -s ${SERVICE} -a ${q(n)} -w ${q(s)}\n`),
  get: n => run('security', ['find-generic-password', '-s', SERVICE, '-a', n, '-w']).replace(/\n$/, ''),
  del: n => { try { run('security', ['delete-generic-password', '-s', SERVICE, '-a', n]); } catch { /* already gone */ } },
};
const secretTool = {
  name: 'secret-service',
  put: (n, s) => run('secret-tool', ['store', '--label', `Smarto ${n}`, 'service', SERVICE, 'account', n], s),
  get: n => run('secret-tool', ['lookup', 'service', SERVICE, 'account', n]),
  del: n => { try { run('secret-tool', ['clear', 'service', SERVICE, 'account', n]); } catch { /* already gone */ } },
};
const has = cmd => { try { return spawnSync(cmd, ['--help'], { windowsHide: true, timeout: 5000 }).error == null; } catch { return false; } };
function pickBackend() {
  const forced = process.env.SMARTO_SECRET_BACKEND;
  if (forced === 'file') return null;
  if (process.platform === 'win32') return dpapi;
  if (process.platform === 'darwin') return keychain;
  if (has('secret-tool')) return secretTool;
  return null;
}
export const STORAGE_LABEL = {
  dpapi: 'מוצפן עם Windows DPAPI, קשור למשתמש Windows שלך',
  keychain: 'ב-Keychain של macOS',
  'secret-service': 'ב-Secret Service של לינוקס (Keyring)',
  file: 'בקובץ במחשב, לא מוצפן, נגיש רק למשתמש שלך',
  env: 'ממשתנה סביבה',
};

export function createVault(dataDir, backend = pickBackend()) {
  const file = path.join(dataDir, 'secrets.json');
  const cache = new Map();
  const read = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; } };
  const write = o => fs.writeFileSync(file, JSON.stringify(o, null, 2), { mode: 0o600 });
  function get(name) {
    if (cache.has(name)) return cache.get(name);
    const e = read()[name]; let v = '';
    if (e?.store === 'dpapi') { try { v = dpapi.unprotect(e.blob); } catch { v = ''; } }
    else if (e?.store === 'keychain' || e?.store === 'secret-service') { try { v = (e.store === 'keychain' ? keychain : secretTool).get(name); } catch { v = ''; } }
    else if (e?.store === 'file') v = e.value || '';
    else if (e?.key) v = e.key; // secrets.json from before the vault (plaintext): still readable, rewritten on next save
    cache.set(name, v);
    return v;
  }
  function set(name, value) {
    const all = read(), prev = all[name];
    if (prev && (prev.store === 'keychain' || prev.store === 'secret-service')) (prev.store === 'keychain' ? keychain : secretTool).del(name);
    cache.delete(name);
    if (!value) { delete all[name]; write(all); return ''; }
    let entry;
    try {
      if (backend === dpapi) entry = { store: 'dpapi', blob: dpapi.protect(value) };
      else if (backend) { backend.put(name, value); entry = { store: backend.name }; }
    } catch { entry = null; } // OS store unavailable: fall back honestly
    entry ||= { store: 'file', value };
    all[name] = { ...entry, saved_at: new Date().toISOString() };
    write(all); cache.set(name, value);
    return entry.store;
  }
  const storage = name => read()[name]?.store || (read()[name]?.key ? 'file' : '');
  const savedAt = name => read()[name]?.saved_at || '';
  return { file, get, set, storage, savedAt, backend: backend?.name || 'file' };
}

// Runnable check: node server/vault.js
if (process.argv[1] && import.meta.filename === path.resolve(process.argv[1])) {
  const os = await import('node:os'), assert = (await import('node:assert/strict')).default;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-'));
  const v = createVault(dir); const secret = 'AIzaTEST-not-a-real-key-123456';
  const store = v.set('gemini', secret);
  assert.equal(createVault(dir).get('gemini'), secret, 'survives a new instance');
  if (store !== 'file') assert.ok(!fs.readFileSync(v.file, 'utf8').includes(secret), 'OS-backed store: no plaintext on disk');
  v.set('gemini', ''); assert.equal(createVault(dir).get('gemini'), '');
  console.log('vault ok, backend:', store);
}
