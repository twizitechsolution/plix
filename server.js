const express = require('express');
const path = require('node:path');
const cookieParser = require('cookie-parser');

// Initialize DB & seed data on boot
const { db, getSetting } = require('./src/db');
const { creditDueDailyIncome, getISTDateStr } = require('./src/services/finance');

const apiRoutes = require('./src/routes/api');
const adminRoutes = require('./src/routes/admin');
const pageRoutes = require('./src/routes/pages');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

// Static assets (mirrored images, icons, CSS, JS)
app.use(express.static(path.join(__dirname, 'public')));

// API routes
app.use('/api', apiRoutes);
app.use('/api/admin', adminRoutes);

// HTML Page routes
app.use('/', pageRoutes);

// Automatic 12:00 AM IST Daily Income Scheduler
function runMidnightDailyIncomeJob() {
  const todayIST = getISTDateStr(new Date());
  const lastRun = getSetting('last_auto_daily_credit_date', '');
  if (lastRun !== todayIST) {
    const credited = creditDueDailyIncome(null, { mode: 'auto' });
    db.prepare(
      "INSERT INTO settings (key, value) VALUES ('last_auto_daily_credit_date', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
    ).run(todayIST);
    if (credited > 0) {
      console.log(`[Midnight Job ${todayIST}] Credited daily income for ${credited} active plan(s).`);
    }
  }
}

runMidnightDailyIncomeJob();
setInterval(runMidnightDailyIncomeJob, 60 * 1000);

app.listen(PORT, () => {
  console.log(`PLIX server running at http://localhost:${PORT}`);
  console.log(`User App Login: http://localhost:${PORT}/h5/pages/reset/login`);
  console.log(`Admin Panel Login: http://localhost:${PORT}/admin/login`);
});
