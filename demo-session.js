const crypto = require('node:crypto');
const zlib = require('node:zlib');

// Only anonymous, resettable virtual-point state. No passwords, admin credentials,
// payment data or working data/ directory is ever present in this mode.
const cookieName = 'slot_demo_v1';
const maxAge = 7 * 24 * 60 * 60;
const maxCookie = 3600;
const tableNames = [
  'game_wallets', 'user_balances', 'game_bonus_sessions', 'classic_bonus_wild_locks',
  'space_bonus_pending', 'space_bonus_multipliers', 'egypt_bonus_chains', 'egypt_bonus_pending',
];
function signature(secret, text) {
  return crypto.createHmac('sha256', secret).update(text).digest('base64url');
}
function encode(secret, data) {
  const part = zlib.deflateRawSync(Buffer.from(JSON.stringify(data))).toString('base64url');
  const raw = part + '.' + signature(secret, part);
  if (raw.length > maxCookie) throw new Error('Demo session limit reached');
  return raw;
}
function decode(secret, raw) {
  if (typeof raw !== 'string' || raw.length > maxCookie || !/^[\w-]+\.[\w-]{43}$/.test(raw)) return null;
  try {
    const [part, sig] = raw.split('.');
    const expected = signature(secret, part);
    if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
    const data = JSON.parse(zlib.inflateRawSync(Buffer.from(part, 'base64url'), {maxOutputLength: 64 * 1024}));
    if (data.version !== 1 || !Number.isSafeInteger(data.exp) || data.exp <= Date.now() ||
        !/^[a-f0-9]{64}$/.test(data.csrf) || !Array.isArray(data.state)) return null;
    return data;
  } catch { return null; }
}
function createDemoMiddleware({db, secret, cookies, setCookie, clearCookie}) {
  if (!Buffer.isBuffer(secret) || secret.length < 32) throw new Error('SLOT_DEMO_SECRET must be at least 32 bytes');
  const tables = tableNames.map(name => {
    const fields = db.pragma('table_info(' + name + ')').map(row => row.name).filter(name => name !== 'user_id');
    return {
      fields,
      select: db.prepare('SELECT ' + fields.join(',') + ' FROM ' + name + ' WHERE user_id = ?'),
      insert: db.prepare('INSERT INTO ' + name + ' (user_id,' + fields.join(',') + ') VALUES (?,' + fields.map(() => '?').join(',') + ')'),
    };
  });
  const create = db.prepare("INSERT INTO users(username,password_hash,role) VALUES(?,?,'admin')");
  const destroy = db.prepare('DELETE FROM users WHERE id=?');
  const importState = db.transaction((data) => {
    const id = Number(create.run('demo_' + crypto.randomBytes(10).toString('hex'), '!').lastInsertRowid);
    if (data) tables.forEach((table, i) => {
      for (const row of data.state[i] || []) table.insert.run(id, ...row);
    });
    return id;
  });
  function exportState(id) {
    return tables.map(table => table.select.all(id).map(row => table.fields.map(field => row[field])));
  }
  return (req, res, next) => {
    // The full admin UI is for inspection only. Reject every mutation before any upload
    // middleware or database handler can run. Registration/login aren't available.
    if ((req.path.startsWith('/admin') && !['GET','HEAD'].includes(req.method)) ||
        ['/register','/login'].includes(req.path)) {
      if (['GET','HEAD'].includes(req.method)) return res.redirect('/');
      return res.status(403).send('Демонстрационный режим: изменение настроек и создание аккаунтов отключено.');
    }
    const data = decode(secret, cookies(req)[cookieName]);
    // Asset endpoints only serve built-in data in demo mode and never mutate state.
    if (/^\/(game-assets|game-library)\//.test(req.path)) {
      req.user = {id: 0, username:'Гость', role:'admin', active:1};
      return next();
    }
    let id;
    try { id = importState(data); } catch { id = importState(null); }
    const csrf = data?.csrf || crypto.randomBytes(32).toString('hex');
    req.user = {id, username:'Гость', role:'admin', active:1};
    req.session = {csrf_token:csrf};
    req.sessionToken = null;
    req.demo = true;
    const finish = res.end;
    let cleaned = false;
    function cleanup() {
      if (!cleaned) {
        cleaned = true;
        destroy.run(id);
      }
    }
    res.once('close', cleanup);
    res.end = function (...args) {
      if (!cleaned && !res.headersSent) {
        try {
          if (req.demoReset) clearCookie(res, cookieName, req.secure);
          else {
            const raw = encode(secret, {version:1, exp:Date.now()+maxAge*1000, csrf, state:exportState(id)});
            setCookie(res, cookieName, raw, maxAge, req.secure);
          }
        } catch {
          // The previous signed cookie remains intact; no partial state is returned.
          res.statusCode = 409;
          res.removeHeader('Content-Length');
          res.removeHeader('ETag');
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          args = [JSON.stringify({error:'Достигнут лимит демо-сеанса. Обновите страницу или начните заново.'})];
        }
      }
      cleanup();
      return finish.apply(this,args);
    };
    next();
  };
}
module.exports = {createDemoMiddleware, encode, decode};
