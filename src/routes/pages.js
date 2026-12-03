const express = require('express');
const path = require('node:path');
const { db } = require('../db');
const { getSessionUser, requireUserPage, getSessionAdmin, requireAdminPage } = require('../middleware');

const router = express.Router();
const VIEWS_DIR = path.join(__dirname, '..', '..', 'views');
const ADMIN_DIR = path.join(__dirname, '..', '..', 'public', 'admin');

function sendView(res, filename) {
  res.sendFile(path.join(VIEWS_DIR, filename));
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
router.get('/app/home', requireUserPage, (_req, res) => sendView(res, 'home.html'));
router.get('/app/recharge', requireUserPage, (_req, res) => sendView(res, 'recharge.html'));
router.get('/app/pay', requireUserPage, (_req, res) => sendView(res, 'pay.html'));
router.get('/app/withdrawal', requireUserPage, (_req, res) => sendView(res, 'withdrawal.html'));
router.get('/app/add', requireUserPage, (_req, res) => sendView(res, 'add.html'));
router.get('/app/check', requireUserPage, (_req, res) => sendView(res, 'check.html'));
router.get('/app/tass', requireUserPage, (_req, res) => sendView(res, 'tass.html'));
router.get('/app/invite', requireUserPage, (_req, res) => sendView(res, 'invite.html'));
router.get('/app/team', requireUserPage, (_req, res) => sendView(res, 'team.html'));
router.get('/app/mine', requireUserPage, (_req, res) => sendView(res, 'mine.html'));
router.get('/app/purchase', requireUserPage, (_req, res) => sendView(res, 'purchase.html'));
router.get('/app/profit', requireUserPage, (_req, res) => sendView(res, 'profit.html'));
router.get('/app/about', requireUserPage, (_req, res) => sendView(res, 'about.html'));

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
