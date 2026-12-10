const crypto = require('node:crypto');
const {
  hashPassword,
  verifyPassword,
  signToken,
  verifyToken,
  parseCookies,
  createGatewaySignature,
  verifyGatewaySignature,
} = require('../auth');
const { parseMultipart } = require('../multipart');

const PICKUP_STATUSES = [
  'Scheduled Successfully',
  'Collector Assigned',
  'Picked Up',
  'Processing & Inspection',
  'Completed & Paid',
];

const RETURN_STATUSES = ['Submitted', 'Under Review', 'Approved', 'Refund Processed'];

const QUALITY_MULTIPLIERS = {
  excellent: 1.0,
  good: 0.8,
  average: 0.6,
  damaged: 0.4,
};

function sanitizeUser(user) {
  if (!user) return null;
  const { password_hash, ...safe } = user;
  return safe;
}

function sendJson(res, statusCode, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

async function readRawBody(req, maxBytes = 8 * 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      throw new Error('Request payload too large');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJsonBody(req) {
  const buf = await readRawBody(req, 1024 * 1024);
  if (buf.length === 0) return {};
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    throw new Error('Invalid JSON payload');
  }
}

function getAuthUser(req, db) {
  const authHeader = req.headers.authorization || '';
  let token = '';
  if (authHeader.startsWith('Bearer ')) {
    token = authHeader.slice(7).trim();
  } else {
    const cookies = parseCookies(req.headers.cookie);
    token = cookies.ewaste_token || '';
  }
  const payload = verifyToken(token);
  if (!payload || !payload.userId) return null;
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(payload.userId);
  return user || null;
}

function computeCartTotals(items) {
  let subtotal = 0;
  let totalWeightGrams = 0;
  let totalCo2SavedKg = 0;
  let itemCount = 0;

  for (const item of items) {
    const qty = Number(item.quantity) || 1;
    subtotal += Number(item.unit_price) * qty;
    totalWeightGrams += (Number(item.weight_grams) || 0) * qty;
    totalCo2SavedKg += (Number(item.co2_impact_kg) || 12) * qty;
    itemCount += qty;
  }

  // Free pickup on orders >= ₹5,000, otherwise ₹200 (0 if cart is empty)
  const pickupFee = items.length === 0 ? 0 : subtotal >= 5000 ? 0 : 200;
  const totalPayout = Math.max(0, subtotal - pickupFee);
  return {
    subtotal,
    pickupFee,
    totalPayout,
    totalWeightGrams,
    totalCo2SavedKg: Number(totalCo2SavedKg.toFixed(1)),
    itemCount,
  };
}

function buildCookieHeader(token, maxAgeSeconds) {
  const encoded = encodeURIComponent(token);
  return `ewaste_token=${encoded}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${maxAgeSeconds}`;
}

function createApiHandler(db, uploadsDir) {
  return async function handleApi(req, res, urlObj) {
    const pathname = urlObj.pathname;
    const method = req.method.toUpperCase();
    const currentUser = getAuthUser(req, db);

    try {
      // ─── HEALTH CHECK ──────────────────────────────────────────────
      if (pathname === '/api/health' && method === 'GET') {
        return sendJson(res, 200, { ok: true, timestamp: new Date().toISOString() });
      }

      // ─── PUBLIC PLATFORM STATS ─────────────────────────────────────
      if (pathname === '/api/stats' && method === 'GET') {
        const usersCount = db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
        const pickupsCount = db.prepare('SELECT COUNT(*) AS c FROM pickups').get().c;
        const completedPickups = db.prepare("SELECT COUNT(*) AS c FROM pickups WHERE status = 'Completed & Paid'").get().c;
        const sums = db.prepare('SELECT COALESCE(SUM(total_payout), 0) AS payouts, COALESCE(SUM(co2_saved_kg), 0) AS co2 FROM pickups').get();
        const catalogCount = db.prepare('SELECT COUNT(*) AS c FROM catalog_items WHERE is_active = 1').get().c;

        return sendJson(res, 200, {
          usersCount: usersCount + 1240,
          devicesRecycled: pickupsCount * 3 + 4820,
          completedPickups,
          totalPayoutsInr: Math.round(sums.payouts + 1485000),
          co2SavedKg: Number((sums.co2 + 8640).toFixed(1)),
          catalogCount,
        });
      }

      // ─── PINCODE SERVICEABILITY CHECKER ────────────────────────────
      if (pathname === '/api/serviceability' && method === 'GET') {
        const pincode = (urlObj.searchParams.get('pincode') || '').trim();
        if (!/^\d{6}$/.test(pincode)) {
          return sendJson(res, 400, { error: 'Please enter a valid 6-digit pincode.' });
        }
        const prefix = Number(pincode[0]);
        const regions = {
          1: { zone: 'North Hub (Delhi NCR / Chandigarh)', express: true, etaHours: 4 },
          2: { zone: 'North-Central Hub (Lucknow / Jaipur)', express: true, etaHours: 6 },
          3: { zone: 'West Hub (Ahmedabad / Udaipur)', express: true, etaHours: 5 },
          4: { zone: 'Maharashtra & Goa Hub (Mumbai / Pune)', express: true, etaHours: 3 },
          5: { zone: 'South-Central Hub (Hyderabad / Bengaluru)', express: true, etaHours: 4 },
          6: { zone: 'South Hub (Chennai / Kochi)', express: true, etaHours: 5 },
          7: { zone: 'East Hub (Kolkata / Bhubaneswar)', express: false, etaHours: 24 },
          8: { zone: 'East-Central Hub (Patna / Ranchi)', express: false, etaHours: 24 },
        };
        const info = regions[prefix] || { zone: 'National Eco-Partner Network', express: false, etaHours: 24 };
        return sendJson(res, 200, {
          serviceable: true,
          pincode,
          hub: info.zone,
          expressAvailable: info.express,
          estimatedArrivalHours: info.etaHours,
          nextSlot: 'Tomorrow, 9:00 AM - 12:00 PM',
          freePickupAbove: 5000,
        });
      }

      // ─── AUTH: REGISTER ────────────────────────────────────────────
      if (pathname === '/api/auth/register' && method === 'POST') {
        const body = await readJsonBody(req);
        const name = String(body.name || '').trim();
        const email = String(body.email || '').trim().toLowerCase();
        const password = String(body.password || '');
        const phone = String(body.phone || '').trim();

        if (!name || !email || !password) {
          return sendJson(res, 400, { error: 'Name, email, and password are required.' });
        }
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          return sendJson(res, 400, { error: 'Please enter a valid email address.' });
        }
        if (password.length < 6) {
          return sendJson(res, 400, { error: 'Password must be at least 6 characters.' });
        }

        const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
        if (existing) {
          return sendJson(res, 409, { error: 'An account with this email already exists.' });
        }

        const now = new Date().toISOString();
        const result = db.prepare(`
          INSERT INTO users (name, email, password_hash, phone, role, wallet_balance, eco_points, co2_saved_kg, created_at, updated_at)
          VALUES (?, ?, ?, ?, 'user', 250, 50, 0, ?, ?)
        `).run(name, email, hashPassword(password), phone, now, now);

        const newUser = db.prepare('SELECT * FROM users WHERE id = ?').get(result.lastInsertRowid);
        const token = signToken({ userId: newUser.id, role: newUser.role });

        return sendJson(
          res,
          201,
          { message: 'Registration successful! Welcome bonus ₹250 & 50 Eco-Points credited.', user: sanitizeUser(newUser), token },
          { 'Set-Cookie': buildCookieHeader(token, 60 * 60 * 24 * 7) }
        );
      }

      // ─── AUTH: LOGIN ───────────────────────────────────────────────
      if (pathname === '/api/auth/login' && method === 'POST') {
        const body = await readJsonBody(req);
        const email = String(body.email || '').trim().toLowerCase();
        const password = String(body.password || '');

        if (!email || !password) {
          return sendJson(res, 400, { error: 'Email and password are required.' });
        }

        const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
        if (!user || !verifyPassword(password, user.password_hash)) {
          return sendJson(res, 401, { error: 'Invalid email or password.' });
        }

        const token = signToken({ userId: user.id, role: user.role });
        return sendJson(
          res,
          200,
          { message: 'Login successful.', user: sanitizeUser(user), token },
          { 'Set-Cookie': buildCookieHeader(token, 60 * 60 * 24 * 7) }
        );
      }

      // ─── AUTH: LOGOUT ──────────────────────────────────────────────
      if (pathname === '/api/auth/logout' && method === 'POST') {
        return sendJson(
          res,
          200,
          { message: 'Logged out successfully.' },
          { 'Set-Cookie': buildCookieHeader('', 0) }
        );
      }

      // ─── AUTH: CURRENT USER ────────────────────────────────────────
      if (pathname === '/api/auth/me' && method === 'GET') {
        if (!currentUser) {
          return sendJson(res, 200, { authenticated: false, user: null });
        }
        return sendJson(res, 200, { authenticated: true, user: sanitizeUser(currentUser) });
      }

      // ─── CATALOG LIST ──────────────────────────────────────────────
      if (pathname === '/api/catalog' && method === 'GET') {
        const search = (urlObj.searchParams.get('search') || '').trim().toLowerCase();
        const category = (urlObj.searchParams.get('category') || '').trim();
        const condition = (urlObj.searchParams.get('condition') || '').trim();
        const sort = (urlObj.searchParams.get('sort') || '').trim();

        let sql = 'SELECT * FROM catalog_items WHERE is_active = 1';
        const params = [];

        if (category && category !== 'All') {
          sql += ' AND LOWER(category) = LOWER(?)';
          params.push(category);
        }
        if (condition && condition !== 'All') {
          sql += ' AND LOWER(default_condition) = LOWER(?)';
          params.push(condition);
        }
        if (search) {
          sql += ' AND (LOWER(name) LIKE ? OR LOWER(category) LIKE ?)';
          params.push(`%${search}%`, `%${search}%`);
        }

        switch (sort) {
          case 'price_asc':
            sql += ' ORDER BY base_price ASC';
            break;
          case 'price_desc':
            sql += ' ORDER BY base_price DESC';
            break;
          case 'weight_desc':
            sql += ' ORDER BY weight_grams DESC';
            break;
          case 'co2_desc':
            sql += ' ORDER BY co2_impact_kg DESC';
            break;
          default:
            sql += ' ORDER BY id ASC';
        }

        const items = db.prepare(sql).all(...params);
        let favIds = new Set();
        if (currentUser) {
          const favRows = db.prepare('SELECT item_id FROM favorites WHERE user_id = ?').all(currentUser.id);
          favIds = new Set(favRows.map((r) => r.item_id));
        }

        const categories = db
          .prepare('SELECT DISTINCT category FROM catalog_items WHERE is_active = 1 ORDER BY category ASC')
          .all()
          .map((r) => r.category);

        return sendJson(res, 200, {
          items: items.map((item) => ({ ...item, isFavorite: favIds.has(item.id) })),
          categories,
        });
      }

      // ─── FILE UPLOAD ───────────────────────────────────────────────
      if (pathname === '/api/upload' && method === 'POST') {
        if (!currentUser) {
          return sendJson(res, 401, { error: 'Authentication required to upload files.' });
        }
        const ct = req.headers['content-type'] || '';
        if (!ct.includes('multipart/form-data')) {
          return sendJson(res, 400, { error: 'Expected multipart/form-data.' });
        }
        const raw = await readRawBody(req, 6 * 1024 * 1024);
        const { files } = parseMultipart(raw, ct, uploadsDir);
        const file = files.file || Object.values(files)[0];
        if (!file) {
          return sendJson(res, 400, { error: 'No image file provided.' });
        }
        return sendJson(res, 201, { file });
      }

      // ─── PUBLIC SUPPORT TICKET SUBMISSION ──────────────────────────
      if (pathname === '/api/support/tickets' && method === 'POST') {
        const body = await readJsonBody(req);
        const name = String(body.name || currentUser?.name || '').trim();
        const email = String(body.email || currentUser?.email || '').trim();
        const subject = String(body.subject || 'General Inquiry').trim();
        const message = String(body.message || '').trim();

        if (!name || !email || !message) {
          return sendJson(res, 400, { error: 'Name, email, and message are required.' });
        }

        const now = new Date().toISOString();
        const resInsert = db.prepare(`
          INSERT INTO support_tickets (user_id, name, email, subject, message, status, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, 'Open', ?, ?)
        `).run(currentUser ? currentUser.id : null, name, email, subject, message, now, now);

        const ticket = db.prepare('SELECT * FROM support_tickets WHERE id = ?').get(resInsert.lastInsertRowid);
        return sendJson(res, 201, { message: 'Support ticket submitted successfully.', ticket });
      }

      // ─── SMART CHATBOT ASSISTANT ───────────────────────────────────
      if (pathname === '/api/chat' && method === 'POST') {
        const body = await readJsonBody(req);
        const msg = String(body.message || '').trim().toLowerCase();
        if (!msg) {
          return sendJson(res, 400, { error: 'Message cannot be empty.' });
        }

        let reply = '';
        if (msg.includes('track') || msg.includes('status') || msg.includes('pickup')) {
          if (currentUser) {
            const latest = db
              .prepare('SELECT tracking_id, status, pickup_date, time_slot FROM pickups WHERE user_id = ? ORDER BY id DESC LIMIT 1')
              .get(currentUser.id);
            if (latest) {
              reply = `Your latest pickup (${latest.tracking_id}) is currently "${latest.status}", scheduled for ${latest.pickup_date} (${latest.time_slot}). You can track all pickups on the Schedule Pickup page.`;
            } else {
              reply = 'You do not have any scheduled pickups yet. Add e-waste items from the Marketplace and click "Schedule Pickup" to book a free or express collection!';
            }
          } else {
            reply = 'Schedule a pickup from your Dashboard or Marketplace cart. Orders of ₹5,000+ get free doorstep pickup!';
          }
        } else if (msg.includes('wallet') || msg.includes('balance') || msg.includes('points') || msg.includes('co2')) {
          if (currentUser) {
            reply = `Hi ${currentUser.name}! Your current E-Waste Wallet balance is ₹${Number(currentUser.wallet_balance).toLocaleString()}, you have ${currentUser.eco_points} Eco-Points, and you've saved ${currentUser.co2_saved_kg} kg of CO₂!`;
          } else {
            reply = 'Log in to view your live E-Waste Wallet balance, Eco-Points, and CO₂ impact.';
          }
        } else if (msg.includes('pay') || msg.includes('gateway') || msg.includes('upi') || msg.includes('card')) {
          reply = 'We support EcoPay Gateway Checkout (UPI & Dynamic QR, Credit/Debit Cards with 3D-Secure, NetBanking, and Wallets) as well as instant Seller Payouts via UPI, Bank Transfer (IMPS/NEFT), QR Code, or Wallet.';
        } else if (msg.includes('return') || msg.includes('refund')) {
          reply = 'Refurbished or purchased items can be returned within 7 days of purchase via the Return Request page, with instant refund tracking to your Original Payment Method or E-Waste Wallet.';
        } else if (msg.includes('sell') || msg.includes('price') || msg.includes('custom')) {
          reply = 'Visit the Marketplace (Sell E-Waste) to select from 20+ device models and adjust quality (Excellent to Damaged) for instant pricing—or click "Sell Custom Device" to get a quote on any unlisted gadget!';
        } else if (msg.includes('help') || msg.includes('support') || msg.includes('contact')) {
          reply = 'You can email support@ewaste.com, call +91 9988776655, or submit a ticket right below in the Help Center.';
        } else {
          reply = 'I can check your latest pickup status, wallet balance & Eco-Points, explain payment gateway & payout options, or help with returns and selling e-waste. Try asking "What is my pickup status?" or "Check my wallet balance".';
        }

        return sendJson(res, 200, { reply });
      }

      // ─── PROTECTED ROUTES REQUIRE AUTHENTICATION ───────────────────
      if (!currentUser) {
        return sendJson(res, 401, { error: 'Please log in to continue.' });
      }

      // ─── PROFILE UPDATE ────────────────────────────────────────────
      if (pathname === '/api/profile' && method === 'PUT') {
        let fields = {};
        let qrUrl = currentUser.qr_image_url || '';
        const ct = req.headers['content-type'] || '';

        if (ct.includes('multipart/form-data')) {
          const raw = await readRawBody(req, 6 * 1024 * 1024);
          const parsed = parseMultipart(raw, ct, uploadsDir);
          fields = parsed.fields;
          if (parsed.files.qrImage) {
            qrUrl = parsed.files.qrImage.url;
          }
        } else {
          fields = await readJsonBody(req);
          if (fields.qrImageUrl) qrUrl = String(fields.qrImageUrl);
        }

        const now = new Date().toISOString();
        const ageVal = fields.age !== undefined && fields.age !== '' ? Number(fields.age) : currentUser.age;

        db.prepare(`
          UPDATE users SET
            name = ?, phone = ?, country = ?, state = ?, district = ?, taluka = ?,
            pincode = ?, village = ?, gender = ?, age = ?, payment_method = ?,
            upi_id = ?, qr_image_url = ?, account_number = ?, ifsc = ?, bank_name = ?,
            updated_at = ?
          WHERE id = ?
        `).run(
          fields.name ?? currentUser.name,
          fields.mobile ?? fields.phone ?? currentUser.phone,
          fields.country ?? currentUser.country,
          fields.state ?? currentUser.state,
          fields.district ?? currentUser.district,
          fields.taluka ?? currentUser.taluka,
          fields.pincode ?? currentUser.pincode,
          fields.village ?? currentUser.village,
          fields.gender ?? currentUser.gender,
          Number.isFinite(ageVal) ? ageVal : null,
          fields.paymentMethod ?? fields.payment_method ?? currentUser.payment_method,
          fields.upiId ?? fields.upi_id ?? currentUser.upi_id,
          qrUrl,
          fields.accountNumber ?? fields.account_number ?? currentUser.account_number,
          fields.ifsc ?? currentUser.ifsc,
          fields.bankName ?? fields.bank_name ?? currentUser.bank_name,
          now,
          currentUser.id
        );

        const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(currentUser.id);
        return sendJson(res, 200, { message: 'Profile saved successfully!', user: sanitizeUser(updated) });
      }

      // ─── DASHBOARD SUMMARY ─────────────────────────────────────────
      if (pathname === '/api/dashboard' && method === 'GET') {
        const pickups = db
          .prepare('SELECT * FROM pickups WHERE user_id = ? ORDER BY id DESC LIMIT 10')
          .all(currentUser.id)
          .map((p) => ({ ...p, items: JSON.parse(p.items_json || '[]') }));
        const payments = db
          .prepare('SELECT * FROM payments WHERE user_id = ? ORDER BY id DESC LIMIT 10')
          .all(currentUser.id);
        const returnsCount = db.prepare('SELECT COUNT(*) AS c FROM returns WHERE user_id = ?').get(currentUser.id).c;
        const cartRows = db.prepare('SELECT COALESCE(SUM(quantity), 0) AS c FROM cart_items WHERE user_id = ?').get(currentUser.id);
        const openTickets = db.prepare("SELECT COUNT(*) AS c FROM support_tickets WHERE user_id = ? AND status != 'Resolved'").get(currentUser.id).c;

        const pts = Number(currentUser.eco_points) || 0;
        let tier = { name: 'Seedling', nextName: 'Eco-Saver', nextThreshold: 200, perk: 'Standard doorstep recycling' };
        if (pts >= 1000) {
          tier = { name: 'Planet Guardian', nextName: 'Max Tier', nextThreshold: 1000, perk: 'Zero pickup fees & VIP priority payout' };
        } else if (pts >= 500) {
          tier = { name: 'Green Champion', nextName: 'Planet Guardian', nextThreshold: 1000, perk: 'Priority collector dispatch & +10% Eco bonus' };
        } else if (pts >= 200) {
          tier = { name: 'Eco-Saver', nextName: 'Green Champion', nextThreshold: 500, perk: 'Priority slot booking' };
        }

        return sendJson(res, 200, {
          user: sanitizeUser(currentUser),
          ecoTier: tier,
          cartCount: cartRows.c,
          returnsCount,
          openTickets,
          pickups,
          payments,
        });
      }

      // ─── FAVORITES ─────────────────────────────────────────────────
      if (pathname === '/api/favorites' && method === 'GET') {
        const rows = db.prepare('SELECT item_id FROM favorites WHERE user_id = ?').all(currentUser.id);
        return sendJson(res, 200, { itemIds: rows.map((r) => r.item_id) });
      }

      const favMatch = /^\/api\/favorites\/(\d+)\/toggle$/.exec(pathname);
      if (favMatch && method === 'POST') {
        const itemId = Number(favMatch[1]);
        const item = db.prepare('SELECT id FROM catalog_items WHERE id = ?').get(itemId);
        if (!item) return sendJson(res, 404, { error: 'Item not found.' });

        const existing = db.prepare('SELECT id FROM favorites WHERE user_id = ? AND item_id = ?').get(currentUser.id, itemId);
        if (existing) {
          db.prepare('DELETE FROM favorites WHERE id = ?').run(existing.id);
          return sendJson(res, 200, { isFavorite: false });
        }
        db.prepare('INSERT INTO favorites (user_id, item_id, created_at) VALUES (?, ?, ?)').run(
          currentUser.id,
          itemId,
          new Date().toISOString()
        );
        return sendJson(res, 200, { isFavorite: true });
      }

      // ─── CART ENDPOINTS ────────────────────────────────────────────
      if (pathname === '/api/cart' && method === 'GET') {
        const rows = db.prepare(`
          SELECT c.*, COALESCE(ci.co2_impact_kg, 15.0) AS co2_impact_kg
          FROM cart_items c
          LEFT JOIN catalog_items ci ON c.item_id = ci.id
          WHERE c.user_id = ?
          ORDER BY c.id DESC
        `).all(currentUser.id);

        return sendJson(res, 200, { items: rows, summary: computeCartTotals(rows) });
      }

      if (pathname === '/api/cart' && method === 'POST') {
        const body = await readJsonBody(req);
        const quality = String(body.quality || 'good').toLowerCase();
        const multiplier = QUALITY_MULTIPLIERS[quality] || 0.8;
        const quantity = Math.max(1, Math.min(50, Number(body.quantity) || 1));
        const now = new Date().toISOString();

        if (body.isCustom) {
          const name = String(body.name || '').trim();
          const category = String(body.category || 'Electronics').trim();
          const weightGrams = Math.max(50, Number(body.weightGrams) || 500);
          const estimatedValue = Math.max(100, Math.round(Number(body.unitPrice) || weightGrams * 0.8 * multiplier));
          const imageUrl = String(body.imageUrl || '/assets/images/ewaste-hero.png');

          if (!name) return sendJson(res, 400, { error: 'Device name is required.' });

          db.prepare(`
            INSERT INTO cart_items (user_id, item_id, name, category, image_url, weight_grams, quality, multiplier, unit_price, quantity, is_custom, created_at)
            VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
          `).run(currentUser.id, name, category, imageUrl, weightGrams, quality, multiplier, estimatedValue, quantity, now);
        } else {
          const itemId = Number(body.itemId);
          const catalogItem = db.prepare('SELECT * FROM catalog_items WHERE id = ? AND is_active = 1').get(itemId);
          if (!catalogItem) {
            return sendJson(res, 404, { error: 'Catalog item not found.' });
          }

          const unitPrice = Math.round(catalogItem.base_price * multiplier);
          const existing = db
            .prepare('SELECT * FROM cart_items WHERE user_id = ? AND item_id = ? AND quality = ?')
            .get(currentUser.id, itemId, quality);

          if (existing) {
            db.prepare('UPDATE cart_items SET quantity = quantity + ? WHERE id = ?').run(quantity, existing.id);
          } else {
            db.prepare(`
              INSERT INTO cart_items (user_id, item_id, name, category, image_url, weight_grams, quality, multiplier, unit_price, quantity, is_custom, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
            `).run(
              currentUser.id,
              catalogItem.id,
              catalogItem.name,
              catalogItem.category,
              catalogItem.image_url,
              catalogItem.weight_grams,
              quality,
              multiplier,
              unitPrice,
              quantity,
              now
            );
          }
        }

        const rows = db.prepare(`
          SELECT c.*, COALESCE(ci.co2_impact_kg, 15.0) AS co2_impact_kg
          FROM cart_items c
          LEFT JOIN catalog_items ci ON c.item_id = ci.id
          WHERE c.user_id = ?
          ORDER BY c.id DESC
        `).all(currentUser.id);
        return sendJson(res, 201, { message: 'Item added to cart.', items: rows, summary: computeCartTotals(rows) });
      }

      const cartItemMatch = /^\/api\/cart\/(\d+)$/.exec(pathname);
      if (cartItemMatch && method === 'PATCH') {
        const id = Number(cartItemMatch[1]);
        const body = await readJsonBody(req);
        const qty = Number(body.quantity);
        if (!Number.isFinite(qty) || qty < 1 || qty > 100) {
          return sendJson(res, 400, { error: 'Quantity must be between 1 and 100.' });
        }
        const resUpdate = db.prepare('UPDATE cart_items SET quantity = ? WHERE id = ? AND user_id = ?').run(qty, id, currentUser.id);
        if (resUpdate.changes === 0) return sendJson(res, 404, { error: 'Cart item not found.' });
        const rows = db.prepare(`
          SELECT c.*, COALESCE(ci.co2_impact_kg, 15.0) AS co2_impact_kg
          FROM cart_items c LEFT JOIN catalog_items ci ON c.item_id = ci.id
          WHERE c.user_id = ? ORDER BY c.id DESC
        `).all(currentUser.id);
        return sendJson(res, 200, { items: rows, summary: computeCartTotals(rows) });
      }

      if (cartItemMatch && method === 'DELETE') {
        const id = Number(cartItemMatch[1]);
        db.prepare('DELETE FROM cart_items WHERE id = ? AND user_id = ?').run(id, currentUser.id);
        const rows = db.prepare(`
          SELECT c.*, COALESCE(ci.co2_impact_kg, 15.0) AS co2_impact_kg
          FROM cart_items c LEFT JOIN catalog_items ci ON c.item_id = ci.id
          WHERE c.user_id = ? ORDER BY c.id DESC
        `).all(currentUser.id);
        return sendJson(res, 200, { items: rows, summary: computeCartTotals(rows) });
      }

      if (pathname === '/api/cart' && method === 'DELETE') {
        db.prepare('DELETE FROM cart_items WHERE user_id = ?').run(currentUser.id);
        return sendJson(res, 200, { items: [], summary: computeCartTotals([]) });
      }

      // ─── PICKUPS ───────────────────────────────────────────────────
      if (pathname === '/api/pickups' && method === 'GET') {
        const trackingId = (urlObj.searchParams.get('trackingId') || '').trim();
        let rows;
        if (trackingId) {
          rows = db
            .prepare('SELECT * FROM pickups WHERE user_id = ? AND UPPER(tracking_id) = UPPER(?) ORDER BY id DESC')
            .all(currentUser.id, trackingId);
        } else {
          rows = db.prepare('SELECT * FROM pickups WHERE user_id = ? ORDER BY id DESC').all(currentUser.id);
        }
        return sendJson(res, 200, {
          pickups: rows.map((p) => ({ ...p, items: JSON.parse(p.items_json || '[]') })),
          statuses: PICKUP_STATUSES,
        });
      }

      if (pathname === '/api/pickups' && method === 'POST') {
        let fields = {};
        let imageUrl = '';
        const ct = req.headers['content-type'] || '';

        if (ct.includes('multipart/form-data')) {
          const raw = await readRawBody(req, 6 * 1024 * 1024);
          const parsed = parseMultipart(raw, ct, uploadsDir);
          fields = parsed.fields;
          if (parsed.files.productImage) imageUrl = parsed.files.productImage.url;
        } else {
          fields = await readJsonBody(req);
          imageUrl = String(fields.imageUrl || '');
        }

        const contactName = String(fields.name || currentUser.name || '').trim();
        const phone = String(fields.phone || currentUser.phone || '').trim();
        const email = String(fields.email || currentUser.email || '').trim();
        const address = String(fields.address || '').trim();
        const pickupDate = String(fields.date || '').trim();
        const timeSlot = String(fields.time || '').trim();
        const pickupType = fields.pickupType === 'express' ? 'express' : 'standard';
        const notes = String(fields.notes || '').trim();

        if (!contactName || !phone || !email || !address || !pickupDate || !timeSlot) {
          return sendJson(res, 400, { error: 'All required pickup fields must be filled.' });
        }

        const cartRows = db.prepare(`
          SELECT c.*, COALESCE(ci.co2_impact_kg, 15.0) AS co2_impact_kg
          FROM cart_items c LEFT JOIN catalog_items ci ON c.item_id = ci.id
          WHERE c.user_id = ?
        `).all(currentUser.id);

        const items = cartRows.length > 0
          ? cartRows.map((c) => ({
              id: c.item_id || c.id,
              name: c.name,
              category: c.category,
              quality: c.quality,
              multiplier: c.multiplier,
              price: c.unit_price,
              quantity: c.quantity,
              weight_grams: c.weight_grams,
              image: c.image_url,
            }))
          : Array.isArray(fields.items) && fields.items.length > 0
            ? fields.items
            : [{ id: 0, name: 'General E-Waste Bundle', category: 'Mixed', quality: 'good', multiplier: 0.8, price: 1500, quantity: 1, weight_grams: 2000 }];

        const summary = cartRows.length > 0
          ? computeCartTotals(cartRows)
          : {
              subtotal: items.reduce((s, it) => s + Number(it.price || 0) * Number(it.quantity || 1), 0),
              pickupFee: pickupType === 'express' ? 199 : 200,
              totalCo2SavedKg: 15.0,
            };

        const pickupFee = pickupType === 'express' ? 199 : summary.subtotal >= 5000 ? 0 : 200;
        const totalPayout = Math.max(0, summary.subtotal - pickupFee);
        const trackingId = `EW${Date.now().toString().slice(-6)}${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
        const now = new Date().toISOString();

        const resInsert = db.prepare(`
          INSERT INTO pickups (
            tracking_id, user_id, contact_name, phone, email, address, pickup_date, time_slot,
            pickup_type, notes, image_url, items_json, subtotal, pickup_fee, total_payout,
            co2_saved_kg, fee_paid, status, collector_name, scheduled_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Scheduled Successfully', 'GreenCycle Express', ?, ?)
        `).run(
          trackingId,
          currentUser.id,
          contactName,
          phone,
          email,
          address,
          pickupDate,
          timeSlot,
          pickupType,
          notes,
          imageUrl,
          JSON.stringify(items),
          summary.subtotal,
          pickupFee,
          totalPayout,
          summary.totalCo2SavedKg,
          pickupFee === 0 ? 1 : 0,
          now,
          now
        );

        // Clear user's cart once pickup is scheduled
        if (cartRows.length > 0) {
          db.prepare('DELETE FROM cart_items WHERE user_id = ?').run(currentUser.id);
        }

        const pickup = db.prepare('SELECT * FROM pickups WHERE id = ?').get(resInsert.lastInsertRowid);
        return sendJson(res, 201, {
          message: `Pickup scheduled! Tracking ID: ${trackingId}`,
          pickup: { ...pickup, items },
        });
      }

      const pickupAdvanceMatch = /^\/api\/pickups\/(\d+)\/advance$/.exec(pathname);
      if (pickupAdvanceMatch && method === 'POST') {
        const pickupId = Number(pickupAdvanceMatch[1]);
        const pickup = db.prepare('SELECT * FROM pickups WHERE id = ?').get(pickupId);
        if (!pickup) return sendJson(res, 404, { error: 'Pickup not found.' });
        if (pickup.user_id !== currentUser.id && currentUser.role !== 'admin') {
          return sendJson(res, 403, { error: 'Forbidden.' });
        }

        const currentIdx = PICKUP_STATUSES.indexOf(pickup.status);
        if (currentIdx >= PICKUP_STATUSES.length - 1) {
          return sendJson(res, 200, {
            message: 'Pickup is already Completed & Paid.',
            pickup: { ...pickup, items: JSON.parse(pickup.items_json || '[]') },
          });
        }

        const nextStatus = PICKUP_STATUSES[currentIdx + 1];
        const now = new Date().toISOString();
        const pickedUpAt = nextStatus === 'Picked Up' ? now : pickup.picked_up_at;
        const processedAt = nextStatus === 'Processing & Inspection' ? now : pickup.processed_at;
        const paidAt = nextStatus === 'Completed & Paid' ? now : pickup.paid_at;

        db.prepare(`
          UPDATE pickups SET status = ?, picked_up_at = ?, processed_at = ?, paid_at = ?, updated_at = ?
          WHERE id = ?
        `).run(nextStatus, pickedUpAt, processedAt, paidAt, now, pickupId);

        if (nextStatus === 'Completed & Paid' && pickup.status !== 'Completed & Paid') {
          const earnedPoints = Math.max(25, Math.round(pickup.total_payout / 50));
          db.prepare(`
            UPDATE users SET
              wallet_balance = wallet_balance + ?,
              eco_points = eco_points + ?,
              co2_saved_kg = co2_saved_kg + ?,
              updated_at = ?
            WHERE id = ?
          `).run(pickup.total_payout, earnedPoints, pickup.co2_saved_kg, now, pickup.user_id);

          const receiptNo = `RCPT-${Date.now().toString().slice(-6)}`;
          db.prepare(`
            INSERT INTO payments (
              user_id, flow_type, gateway_order_id, gateway_payment_id, receipt_no, product_name,
              amount, method, details, pickup_tracking_id, status, created_at, updated_at
            ) VALUES (?, 'payout', NULL, ?, ?, ?, ?, 'E-Waste Wallet', ?, ?, 'Completed', ?, ?)
          `).run(
            pickup.user_id,
            `AUTO_${pickup.tracking_id}`,
            receiptNo,
            `Pickup Payout (${pickup.tracking_id})`,
            pickup.total_payout,
            'Credited directly to E-Waste Wallet upon completion',
            pickup.tracking_id,
            now,
            now
          );
        }

        const updated = db.prepare('SELECT * FROM pickups WHERE id = ?').get(pickupId);
        return sendJson(res, 200, {
          message: `Status updated to "${nextStatus}".`,
          pickup: { ...updated, items: JSON.parse(updated.items_json || '[]') },
        });
      }

      const pickupEditMatch = /^\/api\/pickups\/(\d+)$/.exec(pathname);
      if (pickupEditMatch && method === 'PATCH') {
        const pickupId = Number(pickupEditMatch[1]);
        const body = await readJsonBody(req);
        const pickup = db.prepare('SELECT * FROM pickups WHERE id = ?').get(pickupId);
        if (!pickup) return sendJson(res, 404, { error: 'Pickup not found.' });
        if (pickup.user_id !== currentUser.id && currentUser.role !== 'admin') {
          return sendJson(res, 403, { error: 'Forbidden.' });
        }
        if (pickup.status !== 'Scheduled Successfully') {
          return sendJson(res, 400, { error: 'Only pickups in "Scheduled Successfully" state can be rescheduled or cancelled.' });
        }

        const now = new Date().toISOString();
        if (body.action === 'cancel') {
          db.prepare("UPDATE pickups SET status = 'Cancelled', updated_at = ? WHERE id = ?").run(now, pickupId);
          const updated = db.prepare('SELECT * FROM pickups WHERE id = ?').get(pickupId);
          return sendJson(res, 200, { message: 'Pickup cancelled.', pickup: { ...updated, items: JSON.parse(updated.items_json || '[]') } });
        }

        const nextDate = String(body.date || pickup.pickup_date).trim();
        const nextSlot = String(body.time || pickup.time_slot).trim();
        db.prepare('UPDATE pickups SET pickup_date = ?, time_slot = ?, updated_at = ? WHERE id = ?').run(
          nextDate,
          nextSlot,
          now,
          pickupId
        );
        const updated = db.prepare('SELECT * FROM pickups WHERE id = ?').get(pickupId);
        return sendJson(res, 200, { message: `Pickup rescheduled to ${nextDate} (${nextSlot}).`, pickup: { ...updated, items: JSON.parse(updated.items_json || '[]') } });
      }

      // ─── PAYMENT GATEWAY & SELLER PAYOUTS ──────────────────────────
      if (pathname === '/api/payments' && method === 'GET') {
        const payments = db
          .prepare('SELECT * FROM payments WHERE user_id = ? ORDER BY id DESC')
          .all(currentUser.id);
        return sendJson(res, 200, {
          payments,
          walletBalance: currentUser.wallet_balance,
        });
      }

      // Gateway Step 1: Create Payment Order
      if (pathname === '/api/payments/gateway/create-order' && method === 'POST') {
        const body = await readJsonBody(req);
        const amount = Number(body.amount);
        const purpose = String(body.purpose || 'wallet_topup');
        const productName = String(body.productName || 'E-Waste Wallet Top-Up').trim();
        const pickupTrackingId = String(body.pickupTrackingId || '').trim();
        const methodName = String(body.method || 'UPI').trim();

        if (!Number.isFinite(amount) || amount < 10 || amount > 500000) {
          return sendJson(res, 400, { error: 'Amount must be between ₹10 and ₹5,00,000.' });
        }

        const orderId = `order_eco_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
        const receiptNo = `RCPT-${Date.now().toString().slice(-6)}`;
        const now = new Date().toISOString();

        db.prepare(`
          INSERT INTO payments (
            user_id, flow_type, gateway_order_id, receipt_no, product_name, amount, method,
            details, pickup_tracking_id, status, created_at, updated_at
          ) VALUES (?, 'gateway', ?, ?, ?, ?, ?, ?, ?, 'Initiated', ?, ?)
        `).run(
          currentUser.id,
          orderId,
          receiptNo,
          productName,
          amount,
          methodName,
          `Purpose: ${purpose}`,
          pickupTrackingId,
          now,
          now
        );

        const upiQrPayload = `upi://pay?pa=ecopay@ewastebank&pn=E-Waste%20Management&am=${amount.toFixed(2)}&cu=INR&tr=${orderId}`;

        return sendJson(res, 201, {
          order: {
            orderId,
            receiptNo,
            amount,
            currency: 'INR',
            purpose,
            productName,
            pickupTrackingId,
            merchantName: 'EcoPay | E-Waste Management',
            upiQrPayload,
            customer: {
              name: currentUser.name,
              email: currentUser.email,
              phone: currentUser.phone,
            },
          },
        });
      }

      // Gateway Step 2: Process & Verify Payment Signature
      if (pathname === '/api/payments/gateway/verify' && method === 'POST') {
        const body = await readJsonBody(req);
        const orderId = String(body.orderId || '').trim();
        const gatewayMethod = String(body.method || 'UPI').trim();
        const paymentDetails = String(body.details || '').trim();
        const purpose = String(body.purpose || 'wallet_topup');
        const otp = String(body.otp || '').trim();

        const order = db
          .prepare('SELECT * FROM payments WHERE gateway_order_id = ? AND user_id = ?')
          .get(orderId, currentUser.id);
        if (!order) {
          return sendJson(res, 404, { error: 'Gateway order not found.' });
        }
        if (order.status === 'Completed') {
          return sendJson(res, 200, { message: 'Payment already verified.', payment: order, walletBalance: currentUser.wallet_balance });
        }

        if (gatewayMethod === 'Card' && otp && otp !== '123456') {
          return sendJson(res, 400, { error: 'Invalid 3D-Secure OTP. Use demo OTP 123456.' });
        }

        if (gatewayMethod === 'E-Waste Wallet') {
          if (currentUser.wallet_balance < order.amount) {
            return sendJson(res, 400, { error: 'Insufficient E-Waste Wallet balance.' });
          }
          db.prepare('UPDATE users SET wallet_balance = wallet_balance - ?, updated_at = ? WHERE id = ?').run(
            order.amount,
            new Date().toISOString(),
            currentUser.id
          );
        }

        const paymentId = `pay_eco_${crypto.randomBytes(5).toString('hex')}`;
        const signature = createGatewaySignature(orderId, paymentId);
        const isValid = verifyGatewaySignature(orderId, paymentId, signature);
        if (!isValid) {
          return sendJson(res, 400, { error: 'Payment signature verification failed.' });
        }

        const now = new Date().toISOString();
        db.prepare(`
          UPDATE payments SET
            gateway_payment_id = ?, method = ?, details = ?, status = 'Completed', updated_at = ?
          WHERE id = ?
        `).run(
          paymentId,
          gatewayMethod,
          paymentDetails || `${gatewayMethod} verified (${signature.slice(0, 12)}...)`,
          now,
          order.id
        );

        if (purpose === 'wallet_topup') {
          db.prepare('UPDATE users SET wallet_balance = wallet_balance + ?, eco_points = eco_points + 15, updated_at = ? WHERE id = ?').run(
            order.amount,
            now,
            currentUser.id
          );
        } else if (order.pickup_tracking_id) {
          db.prepare('UPDATE pickups SET fee_paid = 1, updated_at = ? WHERE tracking_id = ? AND user_id = ?').run(
            now,
            order.pickup_tracking_id,
            currentUser.id
          );
        }

        const updatedUser = db.prepare('SELECT wallet_balance, eco_points FROM users WHERE id = ?').get(currentUser.id);
        const updatedPayment = db.prepare('SELECT * FROM payments WHERE id = ?').get(order.id);

        return sendJson(res, 200, {
          verified: true,
          signature,
          message: 'Payment verified and completed!',
          payment: updatedPayment,
          walletBalance: updatedUser.wallet_balance,
          ecoPoints: updatedUser.eco_points,
        });
      }

      // Seller Payout Request (Receive Money for Sold E-Waste / Withdraw Wallet)
      if (pathname === '/api/payments/payout' && method === 'POST') {
        let fields = {};
        let qrImageUrl = '';
        const ct = req.headers['content-type'] || '';

        if (ct.includes('multipart/form-data')) {
          const raw = await readRawBody(req, 6 * 1024 * 1024);
          const parsed = parseMultipart(raw, ct, uploadsDir);
          fields = parsed.fields;
          if (parsed.files.qrImage) qrImageUrl = parsed.files.qrImage.url;
        } else {
          fields = await readJsonBody(req);
        }

        const productName = String(fields.productName || '').trim();
        const amount = Number(fields.price ?? fields.amount);
        const methodName = String(fields.method || 'UPI').trim();
        const details = String(fields.details || '').trim();
        const withdrawFromWallet = fields.withdrawFromWallet === true || fields.withdrawFromWallet === 'true';

        if (!productName || !Number.isFinite(amount) || amount <= 0) {
          return sendJson(res, 400, { error: 'Valid product/payout title and positive amount are required.' });
        }

        if (withdrawFromWallet && currentUser.wallet_balance < amount) {
          return sendJson(res, 400, { error: `Insufficient wallet balance (Available: ₹${currentUser.wallet_balance}).` });
        }

        const now = new Date().toISOString();
        const receiptNo = `PAYOUT-${Date.now().toString().slice(-6)}`;
        const status = withdrawFromWallet ? 'Processing' : 'Pending';

        if (withdrawFromWallet) {
          db.prepare('UPDATE users SET wallet_balance = wallet_balance - ?, updated_at = ? WHERE id = ?').run(
            amount,
            now,
            currentUser.id
          );
        }

        const resInsert = db.prepare(`
          INSERT INTO payments (
            user_id, flow_type, gateway_order_id, gateway_payment_id, receipt_no, product_name,
            amount, method, details, qr_image_url, status, created_at, updated_at
          ) VALUES (?, 'payout', NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          currentUser.id,
          `REQ_${crypto.randomBytes(4).toString('hex')}`,
          receiptNo,
          productName,
          amount,
          methodName,
          details || `${methodName} payout`,
          qrImageUrl,
          status,
          now,
          now
        );

        const payment = db.prepare('SELECT * FROM payments WHERE id = ?').get(resInsert.lastInsertRowid);
        const updatedUser = db.prepare('SELECT wallet_balance FROM users WHERE id = ?').get(currentUser.id);

        return sendJson(res, 201, {
          message: 'Payout request submitted! Funds are processed within 3 hours.',
          payment,
          walletBalance: updatedUser.wallet_balance,
        });
      }

      const paymentDeleteMatch = /^\/api\/payments\/(\d+)$/.exec(pathname);
      if (paymentDeleteMatch && method === 'DELETE') {
        const id = Number(paymentDeleteMatch[1]);
        const tx = db.prepare('SELECT * FROM payments WHERE id = ? AND user_id = ?').get(id, currentUser.id);
        if (!tx) return sendJson(res, 404, { error: 'Transaction not found.' });
        db.prepare('DELETE FROM payments WHERE id = ?').run(id);
        return sendJson(res, 200, { message: 'Transaction deleted.' });
      }

      // ─── RETURN REQUESTS ───────────────────────────────────────────
      if (pathname === '/api/returns' && method === 'GET') {
        const rows = db.prepare('SELECT * FROM returns WHERE user_id = ? ORDER BY id DESC').all(currentUser.id);
        return sendJson(res, 200, {
          returns: rows.map((r) => ({
            ...r,
            reasons: JSON.parse(r.reasons_json || '[]'),
            timeline: JSON.parse(r.timeline_json || '{}'),
          })),
          statuses: RETURN_STATUSES,
        });
      }

      if (pathname === '/api/returns' && method === 'POST') {
        let fields = {};
        let proofImageUrl = '';
        const ct = req.headers['content-type'] || '';

        if (ct.includes('multipart/form-data')) {
          const raw = await readRawBody(req, 6 * 1024 * 1024);
          const parsed = parseMultipart(raw, ct, uploadsDir);
          fields = parsed.fields;
          if (parsed.files.proofImage) proofImageUrl = parsed.files.proofImage.url;
        } else {
          fields = await readJsonBody(req);
        }

        const productId = String(fields.productId || '').trim();
        const productName = String(fields.productName || '').trim();
        const purchaseDate = String(fields.purchaseDate || '').trim();
        let reasons = [];
        if (Array.isArray(fields.reasons)) {
          reasons = fields.reasons;
        } else if (typeof fields.reasons === 'string') {
          try {
            reasons = JSON.parse(fields.reasons);
          } catch {
            reasons = fields.reasons.split(',').map((s) => s.trim()).filter(Boolean);
          }
        }
        const condition = String(fields.condition || '').trim();
        const refundMethod = String(fields.refundMethod || '').trim();

        if (!productId || !productName || !purchaseDate || reasons.length === 0 || !condition || !refundMethod) {
          return sendJson(res, 400, { error: 'Please fill in all required return request fields.' });
        }

        const purchaseMs = new Date(purchaseDate).getTime();
        const diffDays = (Date.now() - purchaseMs) / (1000 * 60 * 60 * 24);
        if (Number.isNaN(purchaseMs) || diffDays < -1) {
          return sendJson(res, 400, { error: 'Purchase date cannot be in the future.' });
        }
        if (diffDays > 7) {
          return sendJson(res, 400, { error: 'Return period has expired. Returns are allowed only within 7 days of purchase.' });
        }

        const catalogItem = db.prepare('SELECT base_price FROM catalog_items WHERE id = ?').get(Number(productId));
        const refundAmount = catalogItem ? catalogItem.base_price : 5000;
        const now = new Date().toISOString();
        const timeline = { Submitted: new Date().toLocaleDateString() };

        const resInsert = db.prepare(`
          INSERT INTO returns (
            user_id, product_id, product_name, purchase_date, reasons_json, condition,
            refund_method, proof_image_url, refund_amount, status, timeline_json, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Submitted', ?, ?, ?)
        `).run(
          currentUser.id,
          productId,
          productName,
          purchaseDate,
          JSON.stringify(reasons),
          condition,
          refundMethod,
          proofImageUrl,
          refundAmount,
          JSON.stringify(timeline),
          now,
          now
        );

        const created = db.prepare('SELECT * FROM returns WHERE id = ?').get(resInsert.lastInsertRowid);
        return sendJson(res, 201, {
          message: 'Return request submitted successfully!',
          returnRequest: {
            ...created,
            reasons,
            timeline,
          },
        });
      }

      const returnCancelMatch = /^\/api\/returns\/(\d+)\/cancel$/.exec(pathname);
      if (returnCancelMatch && method === 'PATCH') {
        const id = Number(returnCancelMatch[1]);
        const ret = db.prepare('SELECT * FROM returns WHERE id = ? AND user_id = ?').get(id, currentUser.id);
        if (!ret) return sendJson(res, 404, { error: 'Return request not found.' });
        if (ret.status === 'Refund Processed') {
          return sendJson(res, 400, { error: 'Refund already processed; cannot cancel.' });
        }
        const timeline = JSON.parse(ret.timeline_json || '{}');
        timeline.Cancelled = new Date().toLocaleDateString();
        const now = new Date().toISOString();

        db.prepare('UPDATE returns SET status = ?, timeline_json = ?, updated_at = ? WHERE id = ?').run(
          'Cancelled',
          JSON.stringify(timeline),
          now,
          id
        );

        const updated = db.prepare('SELECT * FROM returns WHERE id = ?').get(id);
        return sendJson(res, 200, {
          message: 'Return request cancelled.',
          returnRequest: {
            ...updated,
            reasons: JSON.parse(updated.reasons_json || '[]'),
            timeline,
          },
        });
      }

      // ─── USER SUPPORT TICKETS ──────────────────────────────────────
      if (pathname === '/api/support/tickets' && method === 'GET') {
        const tickets = db
          .prepare('SELECT * FROM support_tickets WHERE user_id = ? OR LOWER(email) = LOWER(?) ORDER BY id DESC')
          .all(currentUser.id, currentUser.email);
        return sendJson(res, 200, { tickets });
      }

      // ─── ADMIN PORTAL ENDPOINTS ────────────────────────────────────
      if (pathname.startsWith('/api/admin')) {
        if (currentUser.role !== 'admin') {
          return sendJson(res, 403, { error: 'Admin privileges required.' });
        }

        if (pathname === '/api/admin/overview' && method === 'GET') {
          const pickups = db.prepare('SELECT * FROM pickups ORDER BY id DESC').all().map((p) => ({
            ...p,
            items: JSON.parse(p.items_json || '[]'),
          }));
          const payments = db.prepare(`
            SELECT p.*, u.name AS user_name, u.email AS user_email
            FROM payments p JOIN users u ON p.user_id = u.id
            ORDER BY p.id DESC
          `).all();
          const returns = db.prepare(`
            SELECT r.*, u.name AS user_name, u.email AS user_email
            FROM returns r JOIN users u ON r.user_id = u.id
            ORDER BY r.id DESC
          `).all().map((r) => ({
            ...r,
            reasons: JSON.parse(r.reasons_json || '[]'),
            timeline: JSON.parse(r.timeline_json || '{}'),
          }));
          const tickets = db.prepare('SELECT * FROM support_tickets ORDER BY id DESC').all();
          const users = db
            .prepare('SELECT id, name, email, phone, role, wallet_balance, eco_points, co2_saved_kg, created_at FROM users ORDER BY id DESC')
            .all();
          const catalog = db.prepare('SELECT * FROM catalog_items ORDER BY id DESC').all();

          return sendJson(res, 200, { pickups, payments, returns, tickets, users, catalog });
        }

        const adminPickupMatch = /^\/api\/admin\/pickups\/(\d+)$/.exec(pathname);
        if (adminPickupMatch && method === 'PATCH') {
          const id = Number(adminPickupMatch[1]);
          const body = await readJsonBody(req);
          const pickup = db.prepare('SELECT * FROM pickups WHERE id = ?').get(id);
          if (!pickup) return sendJson(res, 404, { error: 'Pickup not found.' });

          const nextStatus = body.status || pickup.status;
          if (!PICKUP_STATUSES.includes(nextStatus)) {
            return sendJson(res, 400, { error: 'Invalid pickup status.' });
          }
          const collectorName = body.collectorName ?? pickup.collector_name;
          const now = new Date().toISOString();

          const pickedUpAt = nextStatus === 'Picked Up' && !pickup.picked_up_at ? now : pickup.picked_up_at;
          const processedAt = nextStatus === 'Processing & Inspection' && !pickup.processed_at ? now : pickup.processed_at;
          const paidAt = nextStatus === 'Completed & Paid' && !pickup.paid_at ? now : pickup.paid_at;

          db.prepare(`
            UPDATE pickups SET status = ?, collector_name = ?, picked_up_at = ?, processed_at = ?, paid_at = ?, updated_at = ?
            WHERE id = ?
          `).run(nextStatus, collectorName, pickedUpAt, processedAt, paidAt, now, id);

          if (nextStatus === 'Completed & Paid' && pickup.status !== 'Completed & Paid') {
            const earnedPoints = Math.max(25, Math.round(pickup.total_payout / 50));
            db.prepare(`
              UPDATE users SET wallet_balance = wallet_balance + ?, eco_points = eco_points + ?, co2_saved_kg = co2_saved_kg + ?, updated_at = ?
              WHERE id = ?
            `).run(pickup.total_payout, earnedPoints, pickup.co2_saved_kg, now, pickup.user_id);

            db.prepare(`
              INSERT INTO payments (
                user_id, flow_type, gateway_payment_id, receipt_no, product_name, amount, method,
                details, pickup_tracking_id, status, created_at, updated_at
              ) VALUES (?, 'payout', ?, ?, ?, ?, 'E-Waste Wallet', ?, ?, 'Completed', ?, ?)
            `).run(
              pickup.user_id,
              `ADMIN_${pickup.tracking_id}`,
              `RCPT-${Date.now().toString().slice(-6)}`,
              `Pickup Payout (${pickup.tracking_id})`,
              pickup.total_payout,
              `Approved by ${currentUser.name}`,
              pickup.tracking_id,
              now,
              now
            );
          }

          const updated = db.prepare('SELECT * FROM pickups WHERE id = ?').get(id);
          return sendJson(res, 200, { message: 'Pickup updated.', pickup: updated });
        }

        const adminPayMatch = /^\/api\/admin\/payments\/(\d+)$/.exec(pathname);
        if (adminPayMatch && method === 'PATCH') {
          const id = Number(adminPayMatch[1]);
          const body = await readJsonBody(req);
          const status = String(body.status || 'Completed');
          const tx = db.prepare('SELECT * FROM payments WHERE id = ?').get(id);
          if (!tx) return sendJson(res, 404, { error: 'Payment not found.' });

          db.prepare('UPDATE payments SET status = ?, updated_at = ? WHERE id = ?').run(
            status,
            new Date().toISOString(),
            id
          );
          return sendJson(res, 200, { message: `Payment marked ${status}.` });
        }

        const adminReturnMatch = /^\/api\/admin\/returns\/(\d+)$/.exec(pathname);
        if (adminReturnMatch && method === 'PATCH') {
          const id = Number(adminReturnMatch[1]);
          const body = await readJsonBody(req);
          const status = String(body.status || '');
          const ret = db.prepare('SELECT * FROM returns WHERE id = ?').get(id);
          if (!ret) return sendJson(res, 404, { error: 'Return request not found.' });

          const timeline = JSON.parse(ret.timeline_json || '{}');
          timeline[status] = new Date().toLocaleDateString();
          const now = new Date().toISOString();

          db.prepare('UPDATE returns SET status = ?, timeline_json = ?, updated_at = ? WHERE id = ?').run(
            status,
            JSON.stringify(timeline),
            now,
            id
          );

          if (status === 'Refund Processed' && ret.status !== 'Refund Processed') {
            db.prepare('UPDATE users SET wallet_balance = wallet_balance + ?, updated_at = ? WHERE id = ?').run(
              ret.refund_amount,
              now,
              ret.user_id
            );
          }

          return sendJson(res, 200, { message: `Return status updated to ${status}.` });
        }

        const adminTicketMatch = /^\/api\/admin\/tickets\/(\d+)$/.exec(pathname);
        if (adminTicketMatch && method === 'PATCH') {
          const id = Number(adminTicketMatch[1]);
          const body = await readJsonBody(req);
          const status = String(body.status || 'Resolved');
          const adminReply = String(body.adminReply || '').trim();
          const resUp = db.prepare('UPDATE support_tickets SET status = ?, admin_reply = ?, updated_at = ? WHERE id = ?').run(
            status,
            adminReply,
            new Date().toISOString(),
            id
          );
          if (resUp.changes === 0) return sendJson(res, 404, { error: 'Ticket not found.' });
          return sendJson(res, 200, { message: 'Ticket updated.' });
        }

        if (pathname === '/api/admin/catalog' && method === 'POST') {
          const body = await readJsonBody(req);
          const name = String(body.name || '').trim();
          const category = String(body.category || '').trim();
          const basePrice = Number(body.basePrice);
          const weightGrams = Number(body.weightGrams) || 500;
          const condition = String(body.defaultCondition || 'Good');
          const badge = String(body.badge || '');
          const imageUrl = String(body.imageUrl || '/assets/images/ewaste-hero.png');
          const co2 = Number(body.co2ImpactKg) || 20;

          if (!name || !category || !Number.isFinite(basePrice) || basePrice <= 0) {
            return sendJson(res, 400, { error: 'Name, category, and positive basePrice are required.' });
          }

          const resIns = db.prepare(`
            INSERT INTO catalog_items (name, category, base_price, weight_grams, default_condition, badge, image_url, co2_impact_kg, is_active)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)
          `).run(name, category, basePrice, weightGrams, condition, badge, imageUrl, co2);
          const item = db.prepare('SELECT * FROM catalog_items WHERE id = ?').get(resIns.lastInsertRowid);
          return sendJson(res, 201, { message: 'Catalog item created.', item });
        }

        const adminCatalogDel = /^\/api\/admin\/catalog\/(\d+)$/.exec(pathname);
        if (adminCatalogDel && method === 'DELETE') {
          const id = Number(adminCatalogDel[1]);
          db.prepare('UPDATE catalog_items SET is_active = 0 WHERE id = ?').run(id);
          return sendJson(res, 200, { message: 'Catalog item archived.' });
        }
      }

      return sendJson(res, 404, { error: 'API endpoint not found.' });
    } catch (err) {
      const status = err.message === 'Invalid JSON payload' ? 400 : 500;
      return sendJson(res, status, { error: err.message || 'Internal server error.' });
    }
  };
}

module.exports = { createApiHandler, PICKUP_STATUSES, RETURN_STATUSES, QUALITY_MULTIPLIERS };
