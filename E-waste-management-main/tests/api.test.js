const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createAppServer } = require('../server');

function createTestClient(baseUrl) {
  let cookie = '';

  async function request(method, urlPath, body) {
    const headers = {};
    if (cookie) headers.Cookie = cookie;
    let payload;
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await fetch(`${baseUrl}${urlPath}`, { method, headers, body: payload });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) {
      const tokenPart = setCookie.split(';')[0];
      if (tokenPart.endsWith('=')) {
        cookie = '';
      } else {
        cookie = tokenPart;
      }
    }
    const ct = res.headers.get('content-type') || '';
    const data = ct.includes('application/json') ? await res.json() : await res.text();
    return { status: res.status, data };
  }

  return { request, clearCookie: () => { cookie = ''; } };
}

test('E-Waste Management Full-Stack API End-to-End Flow', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ewaste-test-'));
  const dbPath = path.join(tmpDir, 'test.db');
  const uploadsDir = path.join(tmpDir, 'uploads');

  const { server, db } = createAppServer({ dbPath, uploadsDir });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const userClient = createTestClient(baseUrl);
  const adminClient = createTestClient(baseUrl);

  await t.test('serves static HTML and public stats & catalog', async () => {
    const home = await userClient.request('GET', '/');
    assert.equal(home.status, 200);
    assert.match(home.data, /Sell Your E-Waste Responsibly/);

    const stats = await userClient.request('GET', '/api/stats');
    assert.equal(stats.status, 200);
    assert.equal(stats.data.catalogCount, 20);

    const catalog = await userClient.request('GET', '/api/catalog?category=Laptop&sort=price_desc');
    assert.equal(catalog.status, 200);
    assert.ok(catalog.data.items.length >= 2);
    assert.ok(catalog.data.items[0].base_price >= catalog.data.items[1].base_price);
  });

  await t.test('blocks protected routes when unauthenticated', async () => {
    const cartRes = await userClient.request('GET', '/api/cart');
    assert.equal(cartRes.status, 401);
  });

  await t.test('registers user, updates profile, and logs in', async () => {
    const reg = await userClient.request('POST', '/api/auth/register', {
      name: 'Priya Patel',
      email: 'priya@example.com',
      password: 'Password123',
      phone: '9876501234',
    });
    assert.equal(reg.status, 201);
    assert.equal(reg.data.user.wallet_balance, 250);
    assert.equal(reg.data.user.eco_points, 50);

    const dup = await userClient.request('POST', '/api/auth/register', {
      name: 'Priya Patel',
      email: 'priya@example.com',
      password: 'Password123',
    });
    assert.equal(dup.status, 409);

    const prof = await userClient.request('PUT', '/api/profile', {
      state: 'Gujarat',
      district: 'Ahmedabad',
      pincode: '380001',
      village: 'Ahmedabad',
      paymentMethod: 'UPI',
      upiId: 'priya@okicici',
    });
    assert.equal(prof.status, 200);
    assert.equal(prof.data.user.upi_id, 'priya@okicici');
  });

  await t.test('manages favorites, cart items, and custom device listing', async () => {
    const fav = await userClient.request('POST', '/api/favorites/1/toggle');
    assert.equal(fav.status, 200);
    assert.equal(fav.data.isFavorite, true);

    const add1 = await userClient.request('POST', '/api/cart', {
      itemId: 1,
      quality: 'good', // 12500 * 0.8 = 10000
      quantity: 1,
    });
    assert.equal(add1.status, 201);
    assert.equal(add1.data.summary.subtotal, 10000);
    assert.equal(add1.data.summary.pickupFee, 0); // free pickup >= 5000

    const addCustom = await userClient.request('POST', '/api/cart', {
      isCustom: true,
      name: 'Old Kindle Paperwhite',
      category: 'Tablet',
      weightGrams: 205,
      quality: 'good',
      unitPrice: 2000,
    });
    assert.equal(addCustom.status, 201);
    assert.equal(addCustom.data.summary.subtotal, 12000);
  });

  await t.test('schedules pickup, clears cart, and credits wallet upon completion', async () => {
    const pickupRes = await userClient.request('POST', '/api/pickups', {
      name: 'Priya Patel',
      phone: '9876501234',
      email: 'priya@example.com',
      address: '12 SG Highway, Ahmedabad',
      date: '2026-12-20',
      time: '9am-12pm',
      pickupType: 'standard',
    });
    assert.equal(pickupRes.status, 201);
    const pickupId = pickupRes.data.pickup.id;
    assert.equal(pickupRes.data.pickup.total_payout, 12000);

    const cartAfter = await userClient.request('GET', '/api/cart');
    assert.equal(cartAfter.data.items.length, 0);

    // Advance through all 4 remaining steps to Completed & Paid
    for (let i = 0; i < 4; i++) {
      const adv = await userClient.request('POST', `/api/pickups/${pickupId}/advance`);
      assert.equal(adv.status, 200);
    }

    const me = await userClient.request('GET', '/api/auth/me');
    // 250 welcome + 12000 pickup payout
    assert.equal(me.data.user.wallet_balance, 12250);
  });

  await t.test('processes EcoPay payment gateway order with HMAC verification & seller payout', async () => {
    const orderRes = await userClient.request('POST', '/api/payments/gateway/create-order', {
      amount: 500,
      purpose: 'wallet_topup',
      productName: 'Wallet Top-Up ₹500',
    });
    assert.equal(orderRes.status, 201);
    const orderId = orderRes.data.order.orderId;

    // Invalid Card OTP should fail
    const badVerify = await userClient.request('POST', '/api/payments/gateway/verify', {
      orderId,
      method: 'Card',
      otp: '999999',
    });
    assert.equal(badVerify.status, 400);

    // Valid Card OTP succeeds
    const goodVerify = await userClient.request('POST', '/api/payments/gateway/verify', {
      orderId,
      method: 'Card',
      otp: '123456',
      purpose: 'wallet_topup',
    });
    assert.equal(goodVerify.status, 200);
    assert.equal(goodVerify.data.verified, true);
    assert.equal(goodVerify.data.walletBalance, 12750);

    // Seller wallet withdrawal payout
    const payoutRes = await userClient.request('POST', '/api/payments/payout', {
      productName: 'Bank Withdrawal',
      amount: 1000,
      method: 'UPI',
      details: 'priya@okicici',
      withdrawFromWallet: true,
    });
    assert.equal(payoutRes.status, 201);
    assert.equal(payoutRes.data.walletBalance, 11750);
  });

  await t.test('validates 7-day return policy, cancels return, and handles chat & support tickets', async () => {
    const oldDate = new Date(Date.now() - 12 * 86400000).toISOString().split('T')[0];
    const expiredRes = await userClient.request('POST', '/api/returns', {
      productId: '1',
      productName: 'iPhone 12 Pro',
      purchaseDate: oldDate,
      reasons: ['Defective product'],
      condition: 'Used',
      refundMethod: 'Wallet',
    });
    assert.equal(expiredRes.status, 400);

    const recentDate = new Date(Date.now() - 2 * 86400000).toISOString().split('T')[0];
    const validReturn = await userClient.request('POST', '/api/returns', {
      productId: '1',
      productName: 'iPhone 12 Pro',
      purchaseDate: recentDate,
      reasons: ['Defective product'],
      condition: 'Used',
      refundMethod: 'Wallet',
    });
    assert.equal(validReturn.status, 201);

    const cancelRes = await userClient.request('PATCH', `/api/returns/${validReturn.data.returnRequest.id}/cancel`);
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.data.returnRequest.status, 'Cancelled');

    const ticket = await userClient.request('POST', '/api/support/tickets', {
      subject: 'Question about pickup',
      message: 'Can I reschedule?',
    });
    assert.equal(ticket.status, 201);

    const chat = await userClient.request('POST', '/api/chat', { message: 'Check my wallet balance' });
    assert.equal(chat.status, 200);
    assert.match(chat.data.reply, /11,750/);
  });

  await t.test('enforces admin RBAC and performs admin operations', async () => {
    const forbidden = await userClient.request('GET', '/api/admin/overview');
    assert.equal(forbidden.status, 403);

    const adminLogin = await adminClient.request('POST', '/api/auth/login', {
      email: 'admin@ewaste.com',
      password: 'Admin@123',
    });
    assert.equal(adminLogin.status, 200);
    assert.equal(adminLogin.data.user.role, 'admin');

    const overview = await adminClient.request('GET', '/api/admin/overview');
    assert.equal(overview.status, 200);
    assert.ok(overview.data.users.length >= 3);
    assert.ok(overview.data.pickups.length >= 2);
    assert.ok(overview.data.tickets.length >= 1);

    const ticketId = overview.data.tickets[0].id;
    const replyRes = await adminClient.request('PATCH', `/api/admin/tickets/${ticketId}`, {
      status: 'Resolved',
      adminReply: 'Yes, you can reschedule anytime before pickup.',
    });
    assert.equal(replyRes.status, 200);
  });

  await t.test('handles multipart image upload and serves all frontend pages', async () => {
    const boundary = '----EwasteTestBoundary123';
    const pngBytes = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
    const body = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="proof.png"\r\nContent-Type: image/png\r\n\r\n`),
      pngBytes,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);

    // Upload as logged-in user (priya@example.com)
    const loginRes = await userClient.request('POST', '/api/auth/login', {
      email: 'priya@example.com',
      password: 'Password123',
    });
    assert.equal(loginRes.status, 200);

    const uploadRes = await fetch(`${baseUrl}/api/upload`, {
      method: 'POST',
      headers: {
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
        Authorization: `Bearer ${loginRes.data.token}`,
      },
      body,
    });
    assert.equal(uploadRes.status, 201);
    const uploadJson = await uploadRes.json();
    assert.match(uploadJson.file.url, /^\/uploads\/.*\.png$/);

    const uploadedFileRes = await fetch(`${baseUrl}${uploadJson.file.url}`);
    assert.equal(uploadedFileRes.status, 200);

    const pages = [
      '/index.html', '/login.html', '/register.html', '/dashboard.html',
      '/sell.html', '/pickup.html', '/payment.html', '/return.html',
      '/help.html', '/admin.html', '/app.js', '/script.js', '/styles.css',
    ];
    for (const page of pages) {
      const r = await fetch(`${baseUrl}${page}`);
      assert.equal(r.status, 200, `Expected 200 for ${page}`);
    }
  });

  await t.test('checks pincode serviceability, ecoTier, and pickup reschedule/cancel', async () => {
    const badPin = await userClient.request('GET', '/api/serviceability?pincode=123');
    assert.equal(badPin.status, 400);

    const goodPin = await userClient.request('GET', '/api/serviceability?pincode=411001');
    assert.equal(goodPin.status, 200);
    assert.equal(goodPin.data.serviceable, true);
    assert.equal(goodPin.data.expressAvailable, true);

    const dash = await userClient.request('GET', '/api/dashboard');
    assert.equal(dash.status, 200);
    assert.ok(dash.data.ecoTier && dash.data.ecoTier.name);

    const p2 = await userClient.request('POST', '/api/pickups', {
      name: 'Priya Patel',
      phone: '9876501234',
      email: 'priya@example.com',
      address: '12 SG Highway',
      date: '2026-12-22',
      time: '9am-12pm',
    });
    assert.equal(p2.status, 201);

    const resched = await userClient.request('PATCH', `/api/pickups/${p2.data.pickup.id}`, {
      date: '2026-12-25',
      time: '3pm-6pm',
    });
    assert.equal(resched.status, 200);
    assert.equal(resched.data.pickup.pickup_date, '2026-12-25');

    const cancel = await userClient.request('PATCH', `/api/pickups/${p2.data.pickup.id}`, {
      action: 'cancel',
    });
    assert.equal(cancel.status, 200);
    assert.equal(cancel.data.pickup.status, 'Cancelled');
  });
});
