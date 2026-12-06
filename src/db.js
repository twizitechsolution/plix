const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { hashPassword } = require('./auth');

const DATA_DIR = path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const DB_PATH = path.join(DATA_DIR, 'app.db');
const db = new DatabaseSync(DB_PATH);

db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

function initSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      phone TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      referral_code TEXT UNIQUE NOT NULL,
      referred_by INTEGER REFERENCES users(id),
      vip_level TEXT NOT NULL DEFAULT 'VIP0',
      balance REAL NOT NULL DEFAULT 0,
      total_recharge REAL NOT NULL DEFAULT 0,
      total_withdraw REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS admins (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      principal_id INTEGER NOT NULL,
      role TEXT NOT NULL DEFAULT 'user',
      expires_at DATETIME NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS plans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      price REAL NOT NULL,
      daily_income REAL NOT NULL,
      cycle_days INTEGER NOT NULL,
      total_income REAL NOT NULL,
      is_vip TEXT NOT NULL DEFAULT 'no',
      image_url TEXT NOT NULL,
      badge TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active',
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS user_plans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      plan_id INTEGER NOT NULL REFERENCES plans(id),
      plan_title TEXT NOT NULL,
      amount REAL NOT NULL,
      daily_income REAL NOT NULL,
      cycle_days INTEGER NOT NULL,
      days_credited INTEGER NOT NULL DEFAULT 0,
      total_earned REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active',
      last_credited_at DATETIME,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS deposits (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      amount REAL NOT NULL,
      gateway TEXT NOT NULL DEFAULT 'pay_a',
      utr_ref TEXT DEFAULT '',
      mch_order_no TEXT DEFAULT '',
      gateway_order_no TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending',
      admin_note TEXT DEFAULT '',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      processed_at DATETIME
    );

    CREATE TABLE IF NOT EXISTS withdrawals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      amount REAL NOT NULL,
      fee REAL NOT NULL DEFAULT 0,
      net_amount REAL NOT NULL,
      realname TEXT NOT NULL,
      bank_account TEXT NOT NULL,
      ifsc TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      admin_note TEXT DEFAULT '',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      processed_at DATETIME
    );

    CREATE TABLE IF NOT EXISTS bank_accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER UNIQUE NOT NULL REFERENCES users(id),
      realname TEXT NOT NULL,
      bank_account TEXT NOT NULL,
      ifsc TEXT NOT NULL,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      type TEXT NOT NULL,
      category TEXT NOT NULL,
      amount REAL NOT NULL,
      direction TEXT NOT NULL,
      description TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS checkin_codes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT UNIQUE NOT NULL,
      min_reward REAL NOT NULL DEFAULT 15,
      max_reward REAL NOT NULL DEFAULT 500,
      fixed_reward REAL,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS checkins (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      code TEXT NOT NULL,
      reward REAL NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS mission_claims (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      tier_target INTEGER NOT NULL,
      reward REAL NOT NULL,
      claim_date TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(user_id, tier_target, claim_date)
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);

  // Safe migrations for existing SQLite databases
  const userCols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  if (!userCols.includes('plain_password')) {
    db.exec("ALTER TABLE users ADD COLUMN plain_password TEXT DEFAULT ''");
  }
  const depCols = db.prepare('PRAGMA table_info(deposits)').all().map((c) => c.name);
  if (!depCols.includes('mch_order_no')) {
    db.exec("ALTER TABLE deposits ADD COLUMN mch_order_no TEXT DEFAULT ''");
  }
  if (!depCols.includes('gateway_order_no')) {
    db.exec("ALTER TABLE deposits ADD COLUMN gateway_order_no TEXT DEFAULT ''");
  }
}

function seedData() {
  // Seed default settings
  const defaultSettings = {
    min_withdrawal: '150',
    max_withdrawal: '50000',
    withdrawal_fee_pct: '10',
    withdrawal_start_hour: '7',
    withdrawal_end_hour: '18',
    require_plan_for_withdraw: '1',
    min_investment: '295',
    comm_l1_pct: '50',
    comm_l2_pct: '3',
    comm_l3_pct: '2',
    telegram_channel: 'https://t.me/+PFpsBOui5eg2ZTQ0',
    telegram_support: 'https://t.me/gritzo000_milk',
    upi_id: '9234502187@mbkns',
    upi_name: 'PLIX Pay',
    upi_qr_image: '',
    watchpay_enabled: '1',
    watchpay_base_url: 'https://interface.sskking.com',
    watchpay_mch_id: '222887002',
    watchpay_payin_key: '8979d78b437948f18c14628ff1ad5f41',
    watchpay_pay_type: '101',
    site_base_url: '',
    announcement_text:
      '🙏 WELCOME TO PLIX 🙏 PLIX is offering All Plan Daily Income Daily Withdraw. Become a return partner by investing in PLIX today and secure your future. Thank you for joining us.',
  };

  const insertSetting = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  for (const [k, v] of Object.entries(defaultSettings)) {
    insertSetting.run(k, v);
  }

  // Seed admin user (admin / admin123)
  const adminCount = db.prepare('SELECT COUNT(*) AS cnt FROM admins').get().cnt;
  if (adminCount === 0) {
    db.prepare('INSERT INTO admins (username, password_hash) VALUES (?, ?)').run(
      'admin',
      hashPassword('admin123')
    );
  }

  // Seed demo user (ID 1060, 7013893166 / 123456, code LEYTUP)
  const existingUser = db.prepare('SELECT id FROM users WHERE phone = ?').get('7013893166');
  if (!existingUser) {
    db.prepare(
      `INSERT INTO users (id, name, phone, password_hash, referral_code, vip_level, balance, total_recharge, total_withdraw)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(1060, 'PLIX Member', '7013893166', hashPassword('123456'), 'LEYTUP', 'VIP0', 0, 0, 0);
  }

  // Seed exact 9 plans from reference website
  const planCount = db.prepare('SELECT COUNT(*) AS cnt FROM plans').get().cnt;
  if (planCount === 0) {
    const plans = [
      // Daily-income (is_vip = 'no')
      {
        id: 42,
        title: 'Special Plan ( Recommended)',
        price: 800,
        daily_income: 5600,
        cycle_days: 5,
        total_income: 28000,
        is_vip: 'no',
        image_url: '/img/plix-recommended.jpg',
        badge: 'Recommended',
        sort_order: 1,
      },
      {
        id: 32,
        title: 'Daily Income Daily Withdrawal',
        price: 295,
        daily_income: 277,
        cycle_days: 55,
        total_income: 15235,
        is_vip: 'no',
        image_url: '/img/plix-daily.jpg',
        badge: '',
        sort_order: 2,
      },
      {
        id: 33,
        title: 'Daily Income Daily Withdrawal',
        price: 580,
        daily_income: 1420,
        cycle_days: 30,
        total_income: 42600,
        is_vip: 'no',
        image_url: '/img/plix-daily.jpg',
        badge: '',
        sort_order: 3,
      },
      {
        id: 34,
        title: 'Daily Income Daily Withdrawal',
        price: 1100,
        daily_income: 3000,
        cycle_days: 30,
        total_income: 90000,
        is_vip: 'no',
        image_url: '/img/plix-daily.jpg',
        badge: '',
        sort_order: 4,
      },
      {
        id: 35,
        title: 'Daily Income Daily Withdrawal',
        price: 3000,
        daily_income: 18000,
        cycle_days: 15,
        total_income: 270000,
        is_vip: 'no',
        image_url: '/img/plix-daily.jpg',
        badge: '',
        sort_order: 5,
      },
      {
        id: 36,
        title: 'Daily Income Daily Withdrawal',
        price: 4700,
        daily_income: 23740,
        cycle_days: 15,
        total_income: 356100,
        is_vip: 'no',
        image_url: '/img/plix-daily.jpg',
        badge: '',
        sort_order: 6,
      },
      // Vip-income (is_vip = 'yes')
      {
        id: 38,
        title: 'VIP PLAN A',
        price: 600,
        daily_income: 2200,
        cycle_days: 4,
        total_income: 8800,
        is_vip: 'yes',
        image_url: '/img/plix-vip.jpg',
        badge: 'VIP',
        sort_order: 1,
      },
      {
        id: 39,
        title: 'VIP PLAN B',
        price: 1400,
        daily_income: 7500,
        cycle_days: 2,
        total_income: 15000,
        is_vip: 'yes',
        image_url: '/img/plix-vip.jpg',
        badge: 'VIP',
        sort_order: 2,
      },
      {
        id: 40,
        title: 'VIP PLAN C',
        price: 1800,
        daily_income: 19999,
        cycle_days: 1,
        total_income: 20000,
        is_vip: 'yes',
        image_url: '/img/plix-vip.jpg',
        badge: 'VIP',
        sort_order: 3,
      },
    ];

    const insertPlan = db.prepare(`
      INSERT INTO plans (id, title, price, daily_income, cycle_days, total_income, is_vip, image_url, badge, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const p of plans) {
      insertPlan.run(
        p.id,
        p.title,
        p.price,
        p.daily_income,
        p.cycle_days,
        p.total_income,
        p.is_vip,
        p.image_url,
        p.badge,
        p.sort_order
      );
    }
  }

  // Seed default check-in code
  const codeCount = db.prepare('SELECT COUNT(*) AS cnt FROM checkin_codes').get().cnt;
  if (codeCount === 0) {
    db.prepare(
      'INSERT INTO checkin_codes (code, min_reward, max_reward, fixed_reward, is_active) VALUES (?, ?, ?, ?, 1)'
    ).run('GRITZO2026', 15, 500, null);
  }
}

initSchema();
seedData();

function getSetting(key, fallback = '') {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

function getAllSettings() {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const out = {};
  for (const r of rows) out[r.key] = r.value;
  return out;
}

module.exports = {
  db,
  getSetting,
  getAllSettings,
};
