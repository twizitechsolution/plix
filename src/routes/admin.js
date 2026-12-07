const express = require('express');
const path = require('node:path');
const fs = require('node:fs');
const multer = require('multer');
const { db, getAllSettings } = require('../db');
const { hashPassword, verifyPassword, generateToken } = require('../auth');
const { requireAdminApi } = require('../middleware');
const { recordTransaction, creditDueDailyIncome, reconcilePendingDeposits } = require('../services/finance');

const router = express.Router();

const uploadDir = path.join(__dirname, '..', '..', 'public', 'img');
fs.mkdirSync(uploadDir, { recursive: true });
const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, uploadDir),
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname) || '.jpg';
      cb(null, `${Date.now()}_${Math.random().toString(36).slice(2, 8)}${ext}`);
    },
  }),
  limits: { fileSize: 5 * 1024 * 1024 },
});

// Admin Login
router.post('/login', async (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) {
    return res.status(400).json({ ok: false, error: 'Username and password are required.' });
  }
  const admin = await db.get('SELECT * FROM admins WHERE username = ?', [String(username).trim()]);
  if (!admin || !verifyPassword(password, admin.password_hash)) {
    return res.status(401).json({ ok: false, error: 'Invalid admin credentials.' });
  }

  const token = generateToken();
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 19)
    .replace('T', ' ');
  await db.run("INSERT INTO sessions (token, principal_id, role, expires_at) VALUES (?, ?, 'admin', ?)", [
    token,
    admin.id,
    expiresAt,
  ]);

  res.cookie('plix_admin_session', token, {
    httpOnly: true,
    sameSite: 'lax',
    maxAge: 24 * 60 * 60 * 1000,
    path: '/',
  });
  res.json({ ok: true, redirect: '/piksa-manage-area' });
});

router.post('/logout', async (req, res) => {
  const token = req.cookies?.plix_admin_session;
  if (token) await db.run('DELETE FROM sessions WHERE token = ?', [token]);
  res.clearCookie('plix_admin_session', { path: '/' });
  res.json({ ok: true, redirect: '/piksa-manage-area/login' });
});

router.get('/me', requireAdminApi, (req, res) => {
  res.json({ ok: true, admin: req.admin });
});

// Dashboard Stats
router.get('/stats', requireAdminApi, async (_req, res) => {
  const totalUsers = (await db.get('SELECT COUNT(*) AS cnt FROM users')).cnt;
  const activeUsers = (await db.get("SELECT COUNT(*) AS cnt FROM users WHERE status = 'active'")).cnt;
  const totalBalance = (await db.get('SELECT COALESCE(SUM(balance), 0) AS s FROM users')).s;

  const approvedDeposits = await db.get(
    "SELECT COALESCE(SUM(amount), 0) AS s, COUNT(*) AS cnt FROM deposits WHERE status = 'approved'"
  );
  const pendingDeposits = await db.get(
    "SELECT COALESCE(SUM(amount), 0) AS s, COUNT(*) AS cnt FROM deposits WHERE status = 'pending'"
  );

  const approvedWithdrawals = await db.get(
    "SELECT COALESCE(SUM(amount), 0) AS s, COUNT(*) AS cnt FROM withdrawals WHERE status = 'approved'"
  );
  const pendingWithdrawals = await db.get(
    "SELECT COALESCE(SUM(amount), 0) AS s, COUNT(*) AS cnt FROM withdrawals WHERE status = 'pending'"
  );

  const activeInvestments = await db.get(
    "SELECT COALESCE(SUM(amount), 0) AS s, COUNT(*) AS cnt FROM user_plans WHERE status = 'active'"
  );

  res.json({
    ok: true,
    stats: {
      total_users: totalUsers,
      active_users: activeUsers,
      total_balance: totalBalance,
      approved_deposits_amount: approvedDeposits.s,
      approved_deposits_count: approvedDeposits.cnt,
      pending_deposits_amount: pendingDeposits.s,
      pending_deposits_count: pendingDeposits.cnt,
      approved_withdrawals_amount: approvedWithdrawals.s,
      approved_withdrawals_count: approvedWithdrawals.cnt,
      pending_withdrawals_amount: pendingWithdrawals.s,
      pending_withdrawals_count: pendingWithdrawals.cnt,
      active_investments_amount: activeInvestments.s,
      active_investments_count: activeInvestments.cnt,
    },
  });
});

// Users (20 per page + search)
router.get('/users', requireAdminApi, async (req, res) => {
  const q = String(req.query.q || '').trim();
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit || '20', 10) || 20));
  const page = Math.max(1, parseInt(req.query.page || '1', 10) || 1);
  const offset = (page - 1) * limit;

  let whereSql = '';
  let params = [];
  if (q) {
    const like = `%${q}%`;
    whereSql = 'WHERE phone LIKE ? OR name LIKE ? OR CAST(id AS CHAR) = ? OR referral_code LIKE ?';
    params = [like, like, q, like];
  }

  const countRow = await db.get(`SELECT COUNT(*) AS cnt FROM users ${whereSql}`, params);
  const total = Number(countRow?.cnt || 0);
  const total_pages = Math.max(1, Math.ceil(total / limit));
  const users = await db.all(
    `SELECT id, name, phone, plain_password, referral_code, referred_by, vip_level, balance, total_recharge, total_withdraw, status, created_at
     FROM users ${whereSql}
     ORDER BY id DESC LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );

  res.json({ ok: true, users, page, limit, total, total_pages });
});

router.patch('/users/:id', requireAdminApi, async (req, res) => {
  const userId = parseInt(req.params.id, 10);
  const user = await db.get('SELECT * FROM users WHERE id = ?', [userId]);
  if (!user) return res.status(404).json({ ok: false, error: 'User not found.' });

  const { status, vip_level, name, balance_delta, balance_reason } = req.body || {};
  if (status && ['active', 'banned'].includes(status)) {
    await db.run('UPDATE users SET status = ? WHERE id = ?', [status, userId]);
  }
  if (vip_level) {
    await db.run('UPDATE users SET vip_level = ? WHERE id = ?', [String(vip_level).trim(), userId]);
  }
  if (name) {
    await db.run('UPDATE users SET name = ? WHERE id = ?', [String(name).trim(), userId]);
  }
  if (balance_delta !== undefined && balance_delta !== null && balance_delta !== '') {
    const delta = parseFloat(balance_delta);
    if (!Number.isNaN(delta) && delta !== 0) {
      if (delta > 0) {
        await db.run(
          'UPDATE users SET balance = balance + ?, commission_balance = commission_balance + ? WHERE id = ?',
          [delta, delta, userId]
        );
      } else {
        await db.run(
          'UPDATE users SET balance = GREATEST(0, balance + ?), commission_balance = LEAST(GREATEST(0, balance + ?), GREATEST(0, commission_balance + ?)) WHERE id = ?',
          [delta, delta, delta, userId]
        );
      }
      await recordTransaction(
        userId,
        'admin_adjust',
        'all',
        Math.abs(delta),
        delta >= 0 ? 'credit' : 'debit',
        balance_reason || `Admin balance adjustment (${delta >= 0 ? '+' : ''}₹${delta})`
      );
    }
  }
  const updated = await db.get(
    'SELECT id, name, phone, plain_password, referral_code, vip_level, balance, commission_balance, total_recharge, total_withdraw, status, created_at FROM users WHERE id = ?',
    [userId]
  );
  res.json({ ok: true, user: updated });
});

router.post('/users/:id/reset-password', requireAdminApi, async (req, res) => {
  const userId = parseInt(req.params.id, 10);
  const newPass = String(req.body?.new_password || '').trim();
  if (newPass.length < 4) {
    return res.status(400).json({ ok: false, error: 'Password must be at least 4 characters.' });
  }
  await db.run('UPDATE users SET password_hash = ?, plain_password = ? WHERE id = ?', [
    hashPassword(newPass),
    newPass,
    userId,
  ]);
  res.json({ ok: true, message: 'Password updated.' });
});

router.get('/users/:id/details', requireAdminApi, async (req, res) => {
  const userId = parseInt(req.params.id, 10);
  const user = await db.get(
    `SELECT id, name, phone, plain_password, referral_code, referred_by, vip_level, balance, commission_balance, total_recharge, total_withdraw, status, created_at
     FROM users WHERE id = ?`,
    [userId]
  );
  if (!user) return res.status(404).json({ ok: false, error: 'User not found.' });

  const upline = user.referred_by
    ? await db.get('SELECT id, name, phone, referral_code FROM users WHERE id = ?', [user.referred_by])
    : null;

  const plans = await db.all('SELECT * FROM user_plans WHERE user_id = ? ORDER BY id DESC', [userId]);
  const deposits = await db.all(
    `SELECT id, amount, gateway, utr_ref, mch_order_no, gateway_order_no, status, admin_note, created_at, processed_at
     FROM deposits WHERE user_id = ? ORDER BY id DESC`,
    [userId]
  );
  const withdrawals = await db.all(
    `SELECT id, amount, fee, net_amount, realname, bank_account, ifsc, status, admin_note, created_at, processed_at
     FROM withdrawals WHERE user_id = ? ORDER BY id DESC`,
    [userId]
  );
  const checkins = await db.all('SELECT id, code, reward, created_at FROM checkins WHERE user_id = ? ORDER BY id DESC', [
    userId,
  ]);
  const transactions = await db.all(
    `SELECT id, type, category, amount, direction, description, created_at
     FROM transactions WHERE user_id = ? ORDER BY id DESC LIMIT 200`,
    [userId]
  );

  const fetchDownline = async (parentIds, level) => {
    if (!parentIds.length) return [];
    const ph = parentIds.map(() => '?').join(',');
    return db.all(
      `SELECT u.id, u.name, u.phone, u.referral_code, u.referred_by, u.vip_level, u.status, u.created_at,
              ? AS level,
              COALESCE((SELECT SUM(d.amount) FROM deposits d WHERE d.user_id = u.id AND d.status = 'approved'), 0) AS approved_deposit,
              COALESCE((SELECT COUNT(*) FROM deposits d WHERE d.user_id = u.id AND d.status = 'approved'), 0) AS deposit_count,
              COALESCE((SELECT COUNT(*) FROM user_plans up WHERE up.user_id = u.id), 0) AS plans_count,
              COALESCE((SELECT SUM(up.amount) FROM user_plans up WHERE up.user_id = u.id), 0) AS total_invested
       FROM users u
       WHERE u.referred_by IN (${ph})
       ORDER BY u.id DESC`,
      [level, ...parentIds]
    );
  };

  const l1 = await fetchDownline([userId], 1);
  const l2 = await fetchDownline(l1.map((u) => u.id), 2);
  const l3 = await fetchDownline(l2.map((u) => u.id), 3);
  const team = [...l1, ...l2, ...l3];

  const sumBy = (arr, fn) => arr.reduce((acc, item) => acc + (Number(fn(item)) || 0), 0);
  const approvedDeposits = deposits.filter((d) => d.status === 'approved');
  const approvedWithdrawals = withdrawals.filter((w) => w.status === 'approved');
  const pendingWithdrawals = withdrawals.filter((w) => w.status === 'pending');
  const activePlans = plans.filter((p) => p.status === 'active');

  const summary = {
    total_approved_deposits: sumBy(approvedDeposits, (d) => d.amount),
    approved_deposits_count: approvedDeposits.length,
    total_withdrawals_approved: sumBy(approvedWithdrawals, (w) => w.amount),
    total_withdrawals_pending: sumBy(pendingWithdrawals, (w) => w.amount),
    active_plans_count: activePlans.length,
    total_plans_count: plans.length,
    total_plans_invested: sumBy(plans, (p) => p.amount),
    active_daily_income: sumBy(activePlans, (p) => p.daily_income),
    total_plan_earned: sumBy(plans, (p) => p.total_earned),
    total_checkin_count: checkins.length,
    total_checkin_reward: sumBy(checkins, (c) => c.reward),
    total_daily_income_credited: sumBy(
      transactions.filter((t) => t.type === 'daily_income'),
      (t) => t.amount
    ),
    total_commission_earned: sumBy(
      transactions.filter((t) => t.type === 'commission'),
      (t) => t.amount
    ),
    total_admin_credited: sumBy(
      transactions.filter((t) => t.type === 'admin_adjust' && t.direction === 'credit'),
      (t) => t.amount
    ),
    total_admin_deducted: sumBy(
      transactions.filter((t) => t.type === 'admin_adjust' && t.direction === 'debit'),
      (t) => t.amount
    ),
    admin_adjust_count: transactions.filter((t) => t.type === 'admin_adjust').length,
  };

  const team_summary = {
    l1_count: l1.length,
    l1_deposit: sumBy(l1, (u) => u.approved_deposit),
    l2_count: l2.length,
    l2_deposit: sumBy(l2, (u) => u.approved_deposit),
    l3_count: l3.length,
    l3_deposit: sumBy(l3, (u) => u.approved_deposit),
    total_count: team.length,
    total_deposit: sumBy(team, (u) => u.approved_deposit),
  };

  res.json({
    ok: true,
    user,
    upline,
    summary,
    plans,
    deposits,
    withdrawals,
    checkins,
    transactions,
    team,
    team_summary,
  });
});

// Plans
router.get('/plans', requireAdminApi, async (_req, res) => {
  const plans = await db.all('SELECT * FROM plans ORDER BY is_vip ASC, sort_order ASC, id ASC');
  res.json({ ok: true, plans });
});

router.post('/plans', requireAdminApi, upload.single('image'), async (req, res) => {
  const { title, price, daily_income, cycle_days, total_income, is_vip, badge, sort_order, image_url } = req.body || {};
  if (!title || !price || !daily_income || !cycle_days) {
    return res.status(400).json({ ok: false, error: 'Title, price, daily income, and cycle days are required.' });
  }
  const p = parseFloat(price);
  const d = parseFloat(daily_income);
  const c = parseInt(cycle_days, 10);
  const t = total_income ? parseFloat(total_income) : d * c;
  const img = req.file ? `/img/${req.file.filename}` : image_url || '/img/1792580372_IMG_5414.jpeg';

  const info = await db.run(
    `INSERT INTO plans (title, price, daily_income, cycle_days, total_income, is_vip, image_url, badge, status, sort_order)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`,
    [
      String(title).trim(),
      p,
      d,
      c,
      t,
      is_vip === 'yes' ? 'yes' : 'no',
      img,
      String(badge || '').trim(),
      parseInt(sort_order || '10', 10),
    ]
  );
  const created = await db.get('SELECT * FROM plans WHERE id = ?', [info.lastInsertRowid]);
  res.json({ ok: true, plan: created });
});

router.put('/plans/:id', requireAdminApi, upload.single('image'), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const existing = await db.get('SELECT * FROM plans WHERE id = ?', [id]);
  if (!existing) return res.status(404).json({ ok: false, error: 'Plan not found.' });

  const b = req.body || {};
  const title = b.title !== undefined ? String(b.title).trim() : existing.title;
  const price = b.price !== undefined ? parseFloat(b.price) : existing.price;
  const daily_income = b.daily_income !== undefined ? parseFloat(b.daily_income) : existing.daily_income;
  const cycle_days = b.cycle_days !== undefined ? parseInt(b.cycle_days, 10) : existing.cycle_days;
  const total_income = b.total_income !== undefined ? parseFloat(b.total_income) : existing.total_income;
  const is_vip = b.is_vip !== undefined ? (b.is_vip === 'yes' ? 'yes' : 'no') : existing.is_vip;
  const status = b.status !== undefined && ['active', 'inactive'].includes(b.status) ? b.status : existing.status;
  const badge = b.badge !== undefined ? String(b.badge).trim() : existing.badge;
  const sort_order = b.sort_order !== undefined ? parseInt(b.sort_order, 10) : existing.sort_order;
  let image_url = existing.image_url;
  if (req.file) {
    image_url = `/img/${req.file.filename}`;
  } else if (b.remove_image === '1' || b.remove_image === true) {
    image_url = '/assets/img/logo_a.png';
  } else if (b.image_url) {
    image_url = b.image_url;
  }

  await db.run(
    `UPDATE plans
     SET title = ?, price = ?, daily_income = ?, cycle_days = ?, total_income = ?, is_vip = ?, image_url = ?, badge = ?, status = ?, sort_order = ?
     WHERE id = ?`,
    [title, price, daily_income, cycle_days, total_income, is_vip, image_url, badge, status, sort_order, id]
  );

  res.json({ ok: true, plan: await db.get('SELECT * FROM plans WHERE id = ?', [id]) });
});

router.delete('/plans/:id', requireAdminApi, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const row = await db.get('SELECT COUNT(*) AS cnt FROM user_plans WHERE plan_id = ?', [id]);
  if ((row?.cnt || 0) > 0) {
    await db.run("UPDATE plans SET status = 'inactive' WHERE id = ?", [id]);
    return res.json({ ok: true, message: 'Plan has existing purchases; marked inactive.' });
  }
  await db.run('DELETE FROM plans WHERE id = ?', [id]);
  res.json({ ok: true, message: 'Plan deleted.' });
});

// Deposits (20 per page + search/filter + auto-reconcile >1h pending)
router.get('/deposits', requireAdminApi, async (req, res) => {
  await reconcilePendingDeposits().catch(() => {});
  const status = String(req.query.status || 'all');
  const q = String(req.query.q || '').trim();
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit || '20', 10) || 20));
  const page = Math.max(1, parseInt(req.query.page || '1', 10) || 1);
  const offset = (page - 1) * limit;

  const clauses = [];
  const params = [];
  if (status !== 'all') {
    clauses.push('d.status = ?');
    params.push(status);
  }
  if (q) {
    const like = `%${q}%`;
    clauses.push(
      '(u.phone LIKE ? OR u.name LIKE ? OR CAST(d.id AS CHAR) = ? OR CAST(d.user_id AS CHAR) = ? OR d.mch_order_no LIKE ? OR d.utr_ref LIKE ? OR d.gateway_order_no LIKE ?)'
    );
    params.push(like, like, q, q, like, like, like);
  }
  const where = clauses.length ? 'WHERE ' + clauses.join(' AND ') : '';

  const countRow = await db.get(
    `SELECT COUNT(*) AS cnt FROM deposits d JOIN users u ON u.id = d.user_id ${where}`,
    params
  );
  const total = Number(countRow?.cnt || 0);
  const total_pages = Math.max(1, Math.ceil(total / limit));
  const rows = await db.all(
    `SELECT d.*, u.name AS user_name, u.phone AS user_phone
     FROM deposits d
     JOIN users u ON u.id = d.user_id
     ${where}
     ORDER BY d.id DESC LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );
  res.json({ ok: true, deposits: rows, page, limit, total, total_pages });
});

router.post('/deposits/:id/approve', requireAdminApi, (_req, res) => {
  res.status(403).json({
    ok: false,
    error: 'Manual deposit approval is disabled. Deposits are verified automatically by the payment gateway.',
  });
});

router.post('/deposits/:id/reject', requireAdminApi, (_req, res) => {
  res.status(403).json({
    ok: false,
    error: 'Manual deposit rejection is disabled. Deposits are verified automatically by the payment gateway.',
  });
});

// Withdrawals (20 per page + search/filter)
router.get('/withdrawals', requireAdminApi, async (req, res) => {
  const status = String(req.query.status || 'all');
  const q = String(req.query.q || '').trim();
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit || '20', 10) || 20));
  const page = Math.max(1, parseInt(req.query.page || '1', 10) || 1);
  const offset = (page - 1) * limit;

  const clauses = [];
  const params = [];
  if (status !== 'all') {
    clauses.push('w.status = ?');
    params.push(status);
  }
  if (q) {
    const like = `%${q}%`;
    clauses.push(
      '(u.phone LIKE ? OR u.name LIKE ? OR CAST(w.id AS CHAR) = ? OR CAST(w.user_id AS CHAR) = ? OR w.realname LIKE ? OR w.bank_account LIKE ? OR w.ifsc LIKE ?)'
    );
    params.push(like, like, q, q, like, like, like);
  }
  const where = clauses.length ? 'WHERE ' + clauses.join(' AND ') : '';

  const countRow = await db.get(
    `SELECT COUNT(*) AS cnt FROM withdrawals w JOIN users u ON u.id = w.user_id ${where}`,
    params
  );
  const total = Number(countRow?.cnt || 0);
  const total_pages = Math.max(1, Math.ceil(total / limit));
  const rows = await db.all(
    `SELECT w.*, u.name AS user_name, u.phone AS user_phone
     FROM withdrawals w
     JOIN users u ON u.id = w.user_id
     ${where}
     ORDER BY w.id DESC LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );
  res.json({ ok: true, withdrawals: rows, page, limit, total, total_pages });
});

router.post('/withdrawals/:id/approve', requireAdminApi, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const w = await db.get('SELECT * FROM withdrawals WHERE id = ?', [id]);
  if (!w) return res.status(404).json({ ok: false, error: 'Withdrawal not found.' });
  if (w.status !== 'pending') {
    return res.status(400).json({ ok: false, error: `Withdrawal already ${w.status}.` });
  }

  const note = String(req.body?.note || 'Paid via IMPS/NEFT').trim();
  try {
    await db.transaction(async (tx) => {
      await tx.run(
        "UPDATE withdrawals SET status = 'approved', admin_note = ?, processed_at = CURRENT_TIMESTAMP WHERE id = ?",
        [note, id]
      );
      await tx.run('UPDATE users SET total_withdraw = total_withdraw + ? WHERE id = ?', [w.amount, w.user_id]);
    });
  } catch (_err) {
    return res.status(500).json({ ok: false, error: 'Failed to approve withdrawal.' });
  }
  res.json({ ok: true, message: `Withdrawal #${id} marked approved.` });
});

router.post('/withdrawals/:id/reject', requireAdminApi, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const w = await db.get('SELECT * FROM withdrawals WHERE id = ?', [id]);
  if (!w) return res.status(404).json({ ok: false, error: 'Withdrawal not found.' });
  if (w.status !== 'pending') {
    return res.status(400).json({ ok: false, error: `Withdrawal already ${w.status}.` });
  }

  const note = String(req.body?.note || 'Rejected & refunded').trim();
  try {
    await db.transaction(async (tx) => {
      await tx.run(
        "UPDATE withdrawals SET status = 'rejected', admin_note = ?, processed_at = CURRENT_TIMESTAMP WHERE id = ?",
        [note, id]
      );
      await tx.run(
        'UPDATE users SET balance = balance + ?, commission_balance = commission_balance + ? WHERE id = ?',
        [w.amount, Number(w.from_commission || 0), w.user_id]
      );
      await recordTransaction(
        w.user_id,
        'withdraw',
        'all',
        w.amount,
        'credit',
        `Withdrawal #${id} Rejected (Refunded)`,
        tx
      );
    });
  } catch (_err) {
    return res.status(500).json({ ok: false, error: 'Failed to reject withdrawal.' });
  }
  res.json({ ok: true, message: `Withdrawal #${id} rejected and ₹${w.amount} refunded.` });
});

// Check-in Codes
router.get('/checkin-codes', requireAdminApi, async (_req, res) => {
  const codes = await db.all('SELECT * FROM checkin_codes ORDER BY id DESC');
  res.json({ ok: true, codes });
});

router.post('/checkin-codes', requireAdminApi, async (req, res) => {
  const code = String(req.body?.code || '').trim().toUpperCase();
  const minReward = parseFloat(req.body?.min_reward || '15');
  const maxReward = parseFloat(req.body?.max_reward || '500');
  const fixedReward = req.body?.fixed_reward ? parseFloat(req.body.fixed_reward) : null;
  if (!code) return res.status(400).json({ ok: false, error: 'Code is required.' });

  try {
    const info = await db.run(
      'INSERT INTO checkin_codes (code, min_reward, max_reward, fixed_reward, is_active) VALUES (?, ?, ?, ?, 1)',
      [code, minReward, maxReward, fixedReward]
    );
    res.json({ ok: true, code: await db.get('SELECT * FROM checkin_codes WHERE id = ?', [info.lastInsertRowid]) });
  } catch {
    res.status(409).json({ ok: false, error: 'Check-in code already exists.' });
  }
});

router.patch('/checkin-codes/:id', requireAdminApi, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const existing = await db.get('SELECT * FROM checkin_codes WHERE id = ?', [id]);
  if (!existing) return res.status(404).json({ ok: false, error: 'Code not found.' });
  const nextActive = existing.is_active ? 0 : 1;
  await db.run('UPDATE checkin_codes SET is_active = ? WHERE id = ?', [nextActive, id]);
  res.json({ ok: true, is_active: nextActive });
});

// Settings
router.get('/settings', requireAdminApi, async (_req, res) => {
  res.json({ ok: true, settings: await getAllSettings() });
});

router.put('/settings', requireAdminApi, async (req, res) => {
  const updates = req.body || {};
  for (const [k, v] of Object.entries(updates)) {
    await db.run('INSERT INTO settings (`key`, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)', [
      k,
      String(v),
    ]);
  }
  res.json({ ok: true, settings: await getAllSettings() });
});

router.post('/settings/qr', requireAdminApi, upload.single('qr_image'), async (req, res) => {
  if (req.body?.remove_qr === '1') {
    await db.run('INSERT INTO settings (`key`, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)', [
      'upi_qr_image',
      '',
    ]);
    return res.json({ ok: true, upi_qr_image: '' });
  }
  if (!req.file) {
    return res.status(400).json({ ok: false, error: 'Please select a QR image file.' });
  }
  const url = `/img/${req.file.filename}`;
  await db.run('INSERT INTO settings (`key`, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)', [
    'upi_qr_image',
    url,
  ]);
  res.json({ ok: true, upi_qr_image: url });
});

router.post('/credit-daily-income', requireAdminApi, async (_req, res) => {
  const credited = await creditDueDailyIncome(null, { mode: 'manual' });
  res.json({
    ok: true,
    credited_cycles: credited,
    message:
      credited > 0
        ? `Credited daily income for ${credited} active plan(s)!`
        : 'All active plans have already been credited for today.',
  });
});

// Reports
router.get('/reports/summary', requireAdminApi, async (req, res) => {
  const from = req.query.from || '2000-01-01';
  const to = req.query.to || '2099-12-31';

  const deposits = await db.get(
    `SELECT COUNT(*) AS cnt, COALESCE(SUM(amount), 0) AS total
     FROM deposits WHERE status = 'approved' AND DATE(created_at) BETWEEN ? AND ?`,
    [from, to]
  );

  const withdrawals = await db.get(
    `SELECT COUNT(*) AS cnt, COALESCE(SUM(amount), 0) AS total, COALESCE(SUM(fee), 0) AS total_fee
     FROM withdrawals WHERE status = 'approved' AND DATE(created_at) BETWEEN ? AND ?`,
    [from, to]
  );

  const planSales = await db.get(
    `SELECT COUNT(*) AS cnt, COALESCE(SUM(amount), 0) AS total
     FROM user_plans WHERE DATE(created_at) BETWEEN ? AND ?`,
    [from, to]
  );

  const txBreakdown = await db.all(
    `SELECT type, direction, COUNT(*) AS cnt, COALESCE(SUM(amount), 0) AS total
     FROM transactions WHERE DATE(created_at) BETWEEN ? AND ?
     GROUP BY type, direction`,
    [from, to]
  );

  const newUsers = (
    await db.get('SELECT COUNT(*) AS cnt FROM users WHERE DATE(created_at) BETWEEN ? AND ?', [from, to])
  ).cnt;

  res.json({
    ok: true,
    range: { from, to },
    summary: {
      new_users: newUsers,
      approved_deposits: deposits,
      approved_withdrawals: withdrawals,
      plan_sales: planSales,
      net_cashflow: deposits.total - withdrawals.total,
      transactions_by_type: txBreakdown,
    },
  });
});

function toCsv(rows) {
  if (!rows || rows.length === 0) return '';
  const headers = Object.keys(rows[0]);
  const escape = (val) => {
    const s = val === null || val === undefined ? '' : String(val);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [headers.join(','), ...rows.map((r) => headers.map((h) => escape(r[h])).join(','))].join('\n');
}

router.get('/reports/export', requireAdminApi, async (req, res) => {
  const type = String(req.query.type || 'deposits');
  let rows = [];
  if (type === 'users') {
    rows = await db.all(
      'SELECT id, name, phone, referral_code, vip_level, balance, total_recharge, total_withdraw, status, created_at FROM users ORDER BY id DESC'
    );
  } else if (type === 'withdrawals') {
    rows = await db.all(
      'SELECT w.id, w.user_id, u.phone, w.amount, w.fee, w.net_amount, w.realname, w.bank_account, w.ifsc, w.status, w.created_at FROM withdrawals w JOIN users u ON u.id = w.user_id ORDER BY w.id DESC'
    );
  } else if (type === 'transactions') {
    rows = await db.all('SELECT * FROM transactions ORDER BY id DESC LIMIT 2000');
  } else {
    rows = await db.all(
      'SELECT d.id, d.user_id, u.phone, d.amount, d.gateway, d.utr_ref, d.status, d.created_at FROM deposits d JOIN users u ON u.id = d.user_id ORDER BY d.id DESC'
    );
  }
  const csv = toCsv(rows);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="plix_${type}_report.csv"`);
  res.send(csv);
});

module.exports = router;
