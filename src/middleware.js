const { db } = require('./db');
const { creditDueDailyIncome } = require('./services/finance');

function getSessionUser(req) {
  const token = req.cookies?.gritzo_session;
  if (!token) return null;

  const session = db
    .prepare(
      `SELECT s.principal_id, s.expires_at
       FROM sessions s
       WHERE s.token = ? AND s.role = 'user' AND datetime(s.expires_at) > datetime('now')`
    )
    .get(token);

  if (!session) return null;

  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(session.principal_id);
  if (!user || user.status !== 'active') return null;

  // Lazily credit any due 24h daily income cycles
  creditDueDailyIncome(user.id);
  return db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
}

function requireUserPage(req, res, next) {
  const user = getSessionUser(req);
  if (!user) {
    return res.redirect('/h5/pages/reset/login');
  }
  req.user = user;
  next();
}

function requireUserApi(req, res, next) {
  const user = getSessionUser(req);
  if (!user) {
    return res.status(401).json({ ok: false, error: 'Unauthorized. Please login.' });
  }
  req.user = user;
  next();
}

function getSessionAdmin(req) {
  const token = req.cookies?.plix_admin_session || req.cookies?.gritzo_admin_session;
  if (!token) return null;

  const session = db
    .prepare(
      `SELECT s.principal_id, s.expires_at
       FROM sessions s
       WHERE s.token = ? AND s.role = 'admin' AND datetime(s.expires_at) > datetime('now')`
    )
    .get(token);

  if (!session) return null;
  return db.prepare('SELECT id, username, created_at FROM admins WHERE id = ?').get(session.principal_id);
}

function requireAdminPage(req, res, next) {
  const admin = getSessionAdmin(req);
  if (!admin) {
    return res.redirect('/admin/login');
  }
  req.admin = admin;
  next();
}

function requireAdminApi(req, res, next) {
  const admin = getSessionAdmin(req);
  if (!admin) {
    return res.status(401).json({ ok: false, error: 'Admin authentication required.' });
  }
  req.admin = admin;
  next();
}

module.exports = {
  getSessionUser,
  requireUserPage,
  requireUserApi,
  getSessionAdmin,
  requireAdminPage,
  requireAdminApi,
};
