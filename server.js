// server.js
const multer = require('multer');
const upload = multer(); // memory storage for simple fields (no files saved to disk)
require('dotenv').config();

const express = require('express');
const mysql = require('mysql2/promise');
const path = require('path');
const bodyParser = require('body-parser');

const app = express();
app.use(bodyParser.json());
app.use(bodyParser.urlencoded({ extended: true }));

// Serve static site from ./public (create this folder and put index.html there)
app.use(express.static(path.join(__dirname, 'public')));

// MySQL pool
const pool = mysql.createPool({
  host: process.env.DB_HOST || '127.0.0.1',
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASS || '',
  database: process.env.DB_NAME || 'elliotelectronics',
  waitForConnections: true,
  connectionLimit: 10
});

// helper
async function query(sql, params) {
  const [rows] = await pool.execute(sql, params);
  return rows;
}

// Contact endpoint
app.post('/api/contact', upload.none(), async (req, res) => {
  try {
    // req.body will now be populated for multipart/form-data
    const { name, phone, message } = req.body;
    if (!name || !phone) return res.status(400).json({ error: 'name & phone required' });

    const result = await pool.query(
      'INSERT INTO contacts (name, phone, message) VALUES (?, ?, ?)',
      [name, phone, message || null]
    );
    res.json({ success: true, id: result[0].insertId });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'server error' });
  }
});


// Purchase endpoint
app.post('/api/purchase', async (req, res) => {
  try {
    const { productId = 'ML-100', name, phone, plan, monthly, address } = req.body;
    if (!name || !phone || !plan) return res.status(400).json({ error: 'missing fields' });

    const [result] = await pool.query(
      `INSERT INTO orders (product_id, customer_name, phone, plan_months, monthly_amount, address, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', NOW())`,
      [productId, name, phone, parseInt(plan, 10), parseFloat(monthly || 0), address || null]
    );
// inside your /api/purchase route, after inserting order:
const orderId = result.insertId;

// local test mandate URL (points to the local static page you created)
const localMandateUrl = `http://localhost:${process.env.PORT || 3000}/mandate/approve.html?order=${orderId}`;

await query('UPDATE orders SET provider_mandate_url = ?, status = ? WHERE id = ?', [localMandateUrl, 'mandate_created', orderId]);

res.json({ success: true, orderId, mandateUrl: localMandateUrl });

  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'server error' });
  }
});

// Get order (for testing)
app.get('/api/order/:id', async (req, res) => {
  try {
    const rows = await query('SELECT * FROM orders WHERE id = ?', [req.params.id]);
    if (!rows.length) return res.status(404).json({ error: 'not found' });
    res.json(rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'server error' });
  }
});

app.post('/api/mandate/confirm', async (req, res) => {
  try {
    const { orderId } = req.body;
    if (!orderId) return res.status(400).json({ error: 'orderId required' });

    await pool.query('UPDATE orders SET status = ?, updated_at = NOW() WHERE id = ?', ['active', orderId]);

    // Optionally insert a payments record for the first payment (demo)
    await pool.query('INSERT INTO payments (order_id, provider_payment_id, amount, status) VALUES (?, ?, ?, ?)', [orderId, 'SIMULATED_PAY_1', 0.00, 'pending']);

    res.json({ success: true, orderId });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'server error' });
  }
});
// ---------- Admin routes (paste below your other routes, BEFORE app.listen) ----------


// Serve the admin UI (make sure public/admin/index.html exists)
app.get('/admin', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'admin', 'index.html'), (err) => {
    if (err) {
      console.error('Error serving admin page:', err);
      res.status(500).send('Cannot load admin UI');
    }
  });
});

// Return all orders (admin)
app.get('/api/admin/orders', async (req, res) => {
  try {
    // Adjust the SELECT to include the fields you want visible in admin
    const rows = await pool.query(
      `SELECT id, product_id, customer_name, phone, plan_months, monthly_amount, address, status, provider_mandate_url, created_at, updated_at
       FROM orders
       ORDER BY created_at DESC`
    );
    // pool.query returns [rows, fields] so ensure rows is correct
    const orders = Array.isArray(rows) && rows[0] ? rows[0] : rows;
    res.json(orders);
  } catch (err) {
    console.error('GET /api/admin/orders error:', err);
    res.status(500).json({ error: 'server error' });
  }
});

// Return recent contacts (admin)
app.get('/api/admin/contacts', async (req, res) => {
  try {
    const rows = await pool.query(
      `SELECT id, name, phone, message, created_at FROM contacts ORDER BY created_at DESC LIMIT 100`
    );
    const contacts = Array.isArray(rows) && rows[0] ? rows[0] : rows;
    res.json(contacts);
  } catch (err) {
    console.error('GET /api/admin/contacts error:', err);
    res.status(500).json({ error: 'server error' });
  }
});

// Update order status (e.g. set to 'active' when mandate approved)
app.post('/api/admin/order/:id/status', async (req, res) => {
  try {
    const orderId = parseInt(req.params.id, 10);
    const { status } = req.body;
    if (!orderId || !status) return res.status(400).json({ error: 'order id and status required' });

    await pool.query('UPDATE orders SET status = ?, updated_at = NOW() WHERE id = ?', [status, orderId]);
    res.json({ success: true, orderId, status });
  } catch (err) {
    console.error('POST /api/admin/order/:id/status error:', err);
    res.status(500).json({ error: 'server error' });
  }
});

// Delete (soft) an order
app.post('/api/admin/order/:id/delete', async (req, res) => {
  try {
    const orderId = parseInt(req.params.id, 10);
    if (!orderId) return res.status(400).json({ error: 'order id required' });

    // Soft-delete by setting status to 'deleted' (change if you want a hard delete)
    await pool.query('UPDATE orders SET status = ?, updated_at = NOW() WHERE id = ?', ['deleted', orderId]);
    res.json({ success: true, orderId });
  } catch (err) {
    console.error('POST /api/admin/order/:id/delete error:', err);
    res.status(500).json({ error: 'server error' });
  }
});

const port = process.env.PORT || 3000;
app.listen(port, () => console.log(`Server running on http://localhost:${port}`));
