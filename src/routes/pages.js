const express = require('express');
const path = require('node:path');
const fs = require('node:fs');
const { db, getAllSettings } = require('../db');
const { getSessionUser, requireUserPage, getSessionAdmin, requireAdminPage } = require('../middleware');

const router = express.Router();
const VIEWS_DIR = path.join(__dirname, '..', '..', 'views');
const ADMIN_DIR = path.join(__dirname, '..', '..', 'public', 'admin');

function maskPhone(phone) {
  const s = String(phone || '');
  if (s.length < 7) return s;
  return s.slice(0, 3) + '***' + s.slice(-4);
}

function format12Hour(val, fallback = '07:00 AM') {
  const s = String(val ?? '').trim().toUpperCase();
  let mins = null;
  const ampmMatch = s.match(/^(\d{1,2}):([0-5]\d)\s*(AM|PM)$/);
  if (ampmMatch) {
    let h = parseInt(ampmMatch[1], 10);
    const m = parseInt(ampmMatch[2], 10);
    if (h >= 1 && h <= 12) {
      if (ampmMatch[3] === 'AM' && h === 12) h = 0;
      else if (ampmMatch[3] === 'PM' && h !== 12) h += 12;
      mins = h * 60 + m;
    }
  } else if (/^\d{1,2}:[0-5]\d$/.test(s)) {
    const [h, m] = s.split(':').map(Number);
    if (h >= 0 && h <= 23) mins = h * 60 + m;
  } else if (/^\d{1,2}$/.test(s)) {
    mins = Math.min(23, Math.max(0, parseInt(s, 10))) * 60;
  }
  if (mins === null) return fallback;
  const h24 = Math.floor(mins / 60) % 24;
  const m = mins % 60;
  const mer = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${String(h12).padStart(2, '0')}:${String(m).padStart(2, '0')} ${mer}`;
}

function buildMePayload(user) {
  const bank = db.prepare('SELECT realname, bank_account, ifsc, updated_at FROM bank_accounts WHERE user_id = ?').get(user.id);
  const settings = getAllSettings();
  return {
    user: {
      id: user.id,
      name: user.name,
      phone: user.phone,
      masked_phone: maskPhone(user.phone),
      referral_code: user.referral_code,
      vip_level: user.vip_level,
      balance: user.balance,
      total_recharge: user.total_recharge,
      total_withdraw: user.total_withdraw,
    },
    bank: bank || null,
    settings: {
      min_withdrawal: parseFloat(settings.min_withdrawal || '250'),
      max_withdrawal: parseFloat(settings.max_withdrawal || '50000'),
      withdrawal_fee_pct: parseFloat(settings.withdrawal_fee_pct || '10'),
      withdrawal_start_hour: format12Hour(settings.withdrawal_start_hour, '07:00 AM'),
      withdrawal_end_hour: format12Hour(settings.withdrawal_end_hour, '06:00 PM'),
      min_investment: parseFloat(settings.min_investment || '300'),
      comm_l1_pct: parseFloat(settings.comm_l1_pct || '50'),
      comm_l2_pct: parseFloat(settings.comm_l2_pct || '3'),
      comm_l3_pct: parseFloat(settings.comm_l3_pct || '2'),
      telegram_channel: settings.telegram_channel,
      telegram_support: settings.telegram_support,
      announcement_text: settings.announcement_text,
    },
  };
}

function sendView(res, filename, req = null) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  const filePath = path.join(VIEWS_DIR, filename);
  if (req && req.user) {
    let html = fs.readFileSync(filePath, 'utf8');
    const payload = JSON.stringify(buildMePayload(req.user)).replace(/</g, '\\u003c');
    html = html.replace('</head>', `<script>window.__USER_ME__=${payload};</script></head>`);
    return res.type('html').send(html);
  }
  res.sendFile(filePath);
}

// Root & /app/ entry
router.get(['/', '/app', '/app/'], (req, res) => {
  const user = getSessionUser(req);
  if (user) return res.redirect('/app/home');
  return res.redirect('/h5/pages/reset/login');
});

// Auth pages
router.get('/h5/pages/reset/login', (req, res) => {
  if (getSessionUser(req)) return res.redirect('/app/home');
  sendView(res, 'login.html');
});

router.get('/h5/pages/reset/register', (req, res) => {
  if (getSessionUser(req)) return res.redirect('/app/home');
  sendView(res, 'register.html');
});

// Protected App pages
router.get('/app/home', requireUserPage, (req, res) => sendView(res, 'home.html', req));
router.get('/app/recharge', requireUserPage, (req, res) => sendView(res, 'recharge.html', req));
router.get('/app/pay', requireUserPage, (req, res) => sendView(res, 'pay.html', req));
router.get('/app/withdrawal', requireUserPage, (req, res) => sendView(res, 'withdrawal.html', req));
router.get('/app/add', requireUserPage, (req, res) => sendView(res, 'add.html', req));
router.get('/app/check', requireUserPage, (req, res) => sendView(res, 'check.html', req));
router.get('/app/tass', requireUserPage, (req, res) => sendView(res, 'tass.html', req));
router.get('/app/invite', requireUserPage, (req, res) => sendView(res, 'invite.html', req));
router.get('/app/team', requireUserPage, (req, res) => sendView(res, 'team.html', req));
router.get('/app/mine', requireUserPage, (req, res) => sendView(res, 'mine.html', req));
router.get('/app/purchase', requireUserPage, (req, res) => sendView(res, 'purchase.html', req));
router.get('/app/profit', requireUserPage, (req, res) => sendView(res, 'profit.html', req));
router.get('/app/about', requireUserPage, (req, res) => sendView(res, 'about.html', req));

router.get('/app/logout', (req, res) => {
  const token = req.cookies?.gritzo_session;
  if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  res.clearCookie('gritzo_session', { path: '/' });
  res.redirect('/h5/pages/reset/login');
});

// Admin Panel pages (separate login URL)
router.get('/admin/login', (req, res) => {
  if (getSessionAdmin(req)) return res.redirect('/admin');
  res.sendFile(path.join(ADMIN_DIR, 'login.html'));
});

router.get(['/admin', '/admin/'], requireAdminPage, (_req, res) => {
  res.sendFile(path.join(ADMIN_DIR, 'index.html'));
});

module.exports = router;
