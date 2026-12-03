const express = require('express');
const path = require('node:path');
const cookieParser = require('cookie-parser');

// Initialize DB & seed data on boot
require('./src/db');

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

app.listen(PORT, () => {
  console.log(`Gritzo mirror server running at http://localhost:${PORT}`);
  console.log(`User App Login: http://localhost:${PORT}/h5/pages/reset/login`);
  console.log(`Admin Panel Login: http://localhost:${PORT}/admin/login`);
});
