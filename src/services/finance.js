const { db, getSetting } = require('../db');

const MISSION_TIERS = [
  { target: 3, reward: 50 },
  { target: 5, reward: 120 },
  { target: 10, reward: 300 },
  { target: 20, reward: 700 },
  { target: 35, reward: 1500 },
  { target: 50, reward: 3000 },
  { target: 100, reward: 7000 },
];

function recordTransaction(userId, type, category, amount, direction, description) {
  db.prepare(
    `INSERT INTO transactions (user_id, type, category, amount, direction, description)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(userId, type, category, amount, direction, description);
}

function distributeCommissions(sourceUserId, baseAmount, reasonLabel = 'Plan Purchase') {
  const pcts = [
    parseFloat(getSetting('comm_l1_pct', '10')) || 0,
    parseFloat(getSetting('comm_l2_pct', '2')) || 0,
    parseFloat(getSetting('comm_l3_pct', '1')) || 0,
  ];

  let currentUser = db.prepare('SELECT id, referred_by, phone FROM users WHERE id = ?').get(sourceUserId);
  if (!currentUser) return;

  for (let level = 1; level <= 3; level++) {
    if (!currentUser.referred_by) break;
    const upline = db
      .prepare('SELECT id, referred_by, status FROM users WHERE id = ?')
      .get(currentUser.referred_by);
    if (!upline) break;

    const pct = pcts[level - 1];
    if (pct > 0 && upline.status === 'active') {
      const commission = Math.round(baseAmount * (pct / 100) * 100) / 100;
      if (commission > 0) {
        db.prepare('UPDATE users SET balance = balance + ? WHERE id = ?').run(commission, upline.id);
        recordTransaction(
          upline.id,
          'commission',
          'all',
          commission,
          'credit',
          `Level ${level} Commission (${pct}%) from ${reasonLabel}`
        );
      }
    }
    currentUser = upline;
  }
}

function getISTDateStr(dateInput = new Date()) {
  const d = typeof dateInput === 'string'
    ? new Date(dateInput.includes('T') ? dateInput : dateInput.replace(' ', 'T') + 'Z')
    : dateInput;
  if (Number.isNaN(d.getTime())) return null;
  const istMs = d.getTime() + 330 * 60 * 1000;
  return new Date(istMs).toISOString().slice(0, 10);
}

function creditDueDailyIncome(userId = null, options = {}) {
  const mode = typeof userId === 'object' && userId !== null ? (userId.mode || 'auto') : (options.mode || 'auto');
  const targetUserId = typeof userId === 'object' ? null : userId;

  const whereClause = targetUserId ? "WHERE status = 'active' AND user_id = ?" : "WHERE status = 'active'";
  const activePlans = targetUserId
    ? db.prepare(`SELECT * FROM user_plans ${whereClause}`).all(targetUserId)
    : db.prepare(`SELECT * FROM user_plans ${whereClause}`).all();

  const todayIST = getISTDateStr(new Date());
  const nowSql = new Date().toISOString().slice(0, 19).replace('T', ' ');
  let totalCreditedCount = 0;

  for (const up of activePlans) {
    if (up.days_credited >= up.cycle_days) {
      db.prepare("UPDATE user_plans SET status = 'completed' WHERE id = ?").run(up.id);
      continue;
    }

    const lastCreditedIST = up.last_credited_at ? getISTDateStr(up.last_credited_at) : null;
    if (lastCreditedIST === todayIST) {
      continue;
    }

    if (mode === 'auto') {
      const createdIST = getISTDateStr(up.created_at);
      if (createdIST === todayIST) {
        continue;
      }
    }

    const creditAmount = Math.round(up.daily_income * 100) / 100;
    const newDaysCredited = up.days_credited + 1;
    const newStatus = newDaysCredited >= up.cycle_days ? 'completed' : 'active';

    db.exec('BEGIN');
    try {
      db.prepare(
        `UPDATE user_plans
         SET days_credited = ?, total_earned = total_earned + ?, status = ?, last_credited_at = ?
         WHERE id = ?`
      ).run(newDaysCredited, creditAmount, newStatus, nowSql, up.id);

      db.prepare('UPDATE users SET balance = balance + ? WHERE id = ?').run(creditAmount, up.user_id);
      recordTransaction(
        up.user_id,
        'daily_income',
        'all',
        creditAmount,
        'credit',
        `Daily Income (Day ${newDaysCredited}/${up.cycle_days}) - ${up.plan_title}`
      );
      db.exec('COMMIT');
      totalCreditedCount += 1;
    } catch (err) {
      db.exec('ROLLBACK');
    }
  }

  return totalCreditedCount;
}

function getTeamData(userId) {
  const l1 = db
    .prepare(
      'SELECT id, name, phone, vip_level, total_recharge, created_at FROM users WHERE referred_by = ? ORDER BY id DESC'
    )
    .all(userId);

  const l1Ids = l1.map((u) => u.id);
  let l2 = [];
  if (l1Ids.length > 0) {
    const placeholders = l1Ids.map(() => '?').join(',');
    l2 = db
      .prepare(
        `SELECT id, name, phone, vip_level, total_recharge, created_at FROM users WHERE referred_by IN (${placeholders}) ORDER BY id DESC`
      )
      .all(...l1Ids);
  }

  const l2Ids = l2.map((u) => u.id);
  let l3 = [];
  if (l2Ids.length > 0) {
    const placeholders = l2Ids.map(() => '?').join(',');
    l3 = db
      .prepare(
        `SELECT id, name, phone, vip_level, total_recharge, created_at FROM users WHERE referred_by IN (${placeholders}) ORDER BY id DESC`
      )
      .all(...l2Ids);
  }

  const allMembers = [
    ...l1.map((m) => ({ ...m, level: 1 })),
    ...l2.map((m) => ({ ...m, level: 2 })),
    ...l3.map((m) => ({ ...m, level: 3 })),
  ];

  const teamRecharge = allMembers.reduce((sum, m) => sum + (m.total_recharge || 0), 0);
  const commissionRow = db
    .prepare("SELECT COALESCE(SUM(amount), 0) AS total FROM transactions WHERE user_id = ? AND type = 'commission'")
    .get(userId);

  return {
    commission: commissionRow ? commissionRow.total : 0,
    team_recharge: teamRecharge,
    total_members: allMembers.length,
    members: allMembers,
  };
}

function getTodayDateStr() {
  return new Date().toISOString().slice(0, 10);
}

function getTodayNewActiveMembersCount(userId) {
  const today = getTodayDateStr();
  // Active members = direct (Level 1) referrals who registered today and have at least 1 plan purchase or recharge > 0
  const row = db
    .prepare(
      `SELECT COUNT(DISTINCT u.id) AS cnt
       FROM users u
       WHERE u.referred_by = ?
         AND date(u.created_at) = ?
         AND (u.total_recharge > 0 OR EXISTS (SELECT 1 FROM user_plans up WHERE up.user_id = u.id))`
    )
    .get(userId, today);
  return row ? row.cnt : 0;
}

function getMissionStatus(userId) {
  const today = getTodayDateStr();
  const activeToday = getTodayNewActiveMembersCount(userId);
  const claims = db
    .prepare('SELECT tier_target FROM mission_claims WHERE user_id = ? AND claim_date = ?')
    .all(userId, today);
  const claimedSet = new Set(claims.map((c) => c.tier_target));

  const tiers = MISSION_TIERS.map((t) => {
    const isClaimed = claimedSet.has(t.target);
    const isUnlocked = activeToday >= t.target;
    return {
      target: t.target,
      reward: t.reward,
      status: isClaimed ? 'claimed' : isUnlocked ? 'claimable' : 'locked',
      remaining: Math.max(0, t.target - activeToday),
    };
  });

  const nextLocked = tiers.find((t) => t.status === 'locked') || tiers[tiers.length - 1];
  const progressPct = Math.min(100, Math.round((activeToday / nextLocked.target) * 100));

  return {
    active_today: activeToday,
    progress_pct: progressPct,
    next_target: nextLocked.target,
    next_reward: nextLocked.reward,
    next_remaining: Math.max(0, nextLocked.target - activeToday),
    tiers,
  };
}

module.exports = {
  MISSION_TIERS,
  recordTransaction,
  distributeCommissions,
  creditDueDailyIncome,
  getISTDateStr,
  getTeamData,
  getTodayDateStr,
  getMissionStatus,
};
