const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { hashPassword } = require('./auth');

const DEFAULT_DB_PATH = path.join(__dirname, '..', 'data', 'ewaste.db');

const SEED_ITEMS = [
  { id: 1, name: 'iPhone 12 Pro', category: 'Smartphone', base_price: 12500, weight_grams: 164, default_condition: 'Good', badge: 'Popular', image_url: 'https://www.dxomark.com/wp-content/uploads/medias/post-61183/iphone-12-pro-blue-hero.jpg', co2_impact_kg: 18.5 },
  { id: 2, name: 'MacBook Air M1', category: 'Laptop', base_price: 28000, weight_grams: 1290, default_condition: 'Excellent', badge: '', image_url: 'https://hanoicomputercdn.com/media/product/58386_macbook_air_m1__4_.png', co2_impact_kg: 68.0 },
  { id: 3, name: 'iPad Pro 11"', category: 'Tablet', base_price: 15750, weight_grams: 471, default_condition: 'Good', badge: 'Best Value', image_url: 'https://th.bing.com/th/id/OIP.YAS5-3Mvf0mqUQy9uPaNsAHaHa?rs=1&pid=ImgDetMain', co2_impact_kg: 29.0 },
  { id: 4, name: 'Samsung 55" QLED', category: 'Television', base_price: 8200, weight_grams: 18500, default_condition: 'Damaged', badge: '', image_url: 'https://images.samsung.com/is/image/samsung/p6pim/uk/qe55q75catxxu/gallery/uk-qled-q70c-qe55q75catxxu-536638584?$650_519_PNG$', co2_impact_kg: 95.0 },
  { id: 5, name: 'Canon EOS 5D', category: 'Camera', base_price: 22000, weight_grams: 810, default_condition: 'Excellent', badge: '', image_url: 'https://th.bing.com/th/id/OIP.hjvqrHi1L_w-nA2zdbij1gHaFy?rs=1&pid=ImgDetMain', co2_impact_kg: 24.0 },
  { id: 6, name: 'PlayStation 5', category: 'Gaming', base_price: 18500, weight_grams: 4500, default_condition: 'Good', badge: '', image_url: 'https://th.bing.com/th/id/OIP.hz7TASeeC2PEwiOcMFU3wQHaHa?rs=1&pid=ImgDetMain', co2_impact_kg: 46.0 },
  { id: 7, name: 'Apple Watch Series 6', category: 'Wearable', base_price: 7800, weight_grams: 47, default_condition: 'Excellent', badge: '', image_url: 'https://th.bing.com/th/id/OIP.4L-V9rTrtP5sLUYDuticqAHaHa?rs=1&pid=ImgDetMain', co2_impact_kg: 8.5 },
  { id: 8, name: 'AirPods Pro', category: 'Audio', base_price: 5200, weight_grams: 56, default_condition: 'Good', badge: 'New', image_url: 'https://i5.walmartimages.com/asr/7e8598be-0a04-4938-98be-765f1fe80447.2f2187eed7001354fb4911fe454dc0d2.jpeg', co2_impact_kg: 6.2 },
  { id: 9, name: 'HP LaserJet Pro', category: 'Office', base_price: 3500, weight_grams: 9300, default_condition: 'Damaged', badge: '', image_url: 'https://th.bing.com/th/id/OIP.isUheDSqM41iscyA8q2T1AHaHa?rs=1&pid=ImgDetMain', co2_impact_kg: 38.0 },
  { id: 10, name: 'TP-Link Archer C7', category: 'Networking', base_price: 1800, weight_grams: 680, default_condition: 'Good', badge: '', image_url: 'https://cdn.mos.cms.futurecdn.net/2e39e2136b94c92be82ea47c6d095723.jpg', co2_impact_kg: 9.4 },
  { id: 11, name: 'WD 2TB External HDD', category: 'Storage', base_price: 2300, weight_grams: 230, default_condition: 'Good', badge: '', image_url: 'https://th.bing.com/th/id/OIP.-hoLwRJSgthp_yR1hF2K2QHaHa?rs=1&pid=ImgDetMain', co2_impact_kg: 7.5 },
  { id: 12, name: 'Dell 27" 4K Monitor', category: 'Monitor', base_price: 6700, weight_grams: 6500, default_condition: 'Damaged', badge: '', image_url: 'https://th.bing.com/th/id/OIP.hjcrAaWVobDQ79Mc78_5jQHaEq?rs=1&pid=ImgDetMain', co2_impact_kg: 52.0 },
  { id: 13, name: 'Samsung Galaxy S21', category: 'Smartphone', base_price: 10500, weight_grams: 169, default_condition: 'Good', badge: '', image_url: 'https://th.bing.com/th/id/OIP.YknO_mCdceUfDPIcP5bEAQHaJF?rs=1&pid=ImgDetMain', co2_impact_kg: 17.8 },
  { id: 14, name: 'Xbox Series X', category: 'Gaming', base_price: 16500, weight_grams: 4500, default_condition: 'Good', badge: '', image_url: 'https://th.bing.com/th/id/OIP.ffc9A_ZPTJPNtDUJTmdJOAHaEs?rs=1&pid=ImgDetMain', co2_impact_kg: 44.0 },
  { id: 15, name: 'Bose QuietComfort 35', category: 'Audio', base_price: 6200, weight_grams: 240, default_condition: 'Excellent', badge: '', image_url: 'https://th.bing.com/th/id/OIP.7Cdx5TiWdqBkbfyY4vHqhAHaE8?rs=1&pid=ImgDetMain', co2_impact_kg: 10.2 },
  { id: 16, name: 'Dell XPS 13', category: 'Laptop', base_price: 24500, weight_grams: 1200, default_condition: 'Good', badge: '', image_url: 'https://microless.com/cdn/products/f026b0f0fb6302d095eda73e25215408-hi.jpg', co2_impact_kg: 62.5 },
  { id: 17, name: 'LG 65" OLED TV', category: 'Television', base_price: 11200, weight_grams: 24000, default_condition: 'Good', badge: '', image_url: 'https://th.bing.com/th/id/OIP.Wbk_oMQl_EuYk7obOE7_RwHaE6?rs=1&pid=ImgDetMain', co2_impact_kg: 112.0 },
  { id: 18, name: 'Nikon D850', category: 'Camera', base_price: 28500, weight_grams: 1005, default_condition: 'Excellent', badge: '', image_url: 'https://www.ephotozine.com/articles/nikon-d850-dslr-review-31357/images/highres-Nikon-D850-1_1504519588.jpg', co2_impact_kg: 27.0 },
  { id: 19, name: 'Samsung Tab S7', category: 'Tablet', base_price: 13200, weight_grams: 500, default_condition: 'Good', badge: '', image_url: 'https://th.bing.com/th/id/OIP.NVblbrr1NRLOf8uBfrFQFAHaHa?rs=1&pid=ImgDetMain', co2_impact_kg: 26.5 },
  { id: 20, name: 'Apple iMac 27"', category: 'Desktop', base_price: 32500, weight_grams: 8500, default_condition: 'Good', badge: 'Top Price', image_url: 'https://www.bhphotovideo.com/images/images2500x2500/apple_mf885ll_a_27_imac_with_retina_1151657.jpg', co2_impact_kg: 88.0 }
];

function createDatabase(dbPath = process.env.DB_PATH || DEFAULT_DB_PATH) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      phone TEXT DEFAULT '',
      role TEXT NOT NULL DEFAULT 'user',
      wallet_balance REAL NOT NULL DEFAULT 0,
      eco_points INTEGER NOT NULL DEFAULT 0,
      co2_saved_kg REAL NOT NULL DEFAULT 0,
      country TEXT DEFAULT 'India',
      state TEXT DEFAULT '',
      district TEXT DEFAULT '',
      taluka TEXT DEFAULT '',
      pincode TEXT DEFAULT '',
      village TEXT DEFAULT '',
      gender TEXT DEFAULT '',
      age INTEGER,
      payment_method TEXT DEFAULT '',
      upi_id TEXT DEFAULT '',
      qr_image_url TEXT DEFAULT '',
      account_number TEXT DEFAULT '',
      ifsc TEXT DEFAULT '',
      bank_name TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS catalog_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      base_price INTEGER NOT NULL,
      weight_grams INTEGER NOT NULL DEFAULT 500,
      default_condition TEXT NOT NULL DEFAULT 'Good',
      badge TEXT DEFAULT '',
      image_url TEXT DEFAULT '',
      co2_impact_kg REAL NOT NULL DEFAULT 15.0,
      is_active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS cart_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      item_id INTEGER,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      image_url TEXT DEFAULT '',
      weight_grams INTEGER NOT NULL DEFAULT 0,
      quality TEXT NOT NULL,
      multiplier REAL NOT NULL,
      unit_price INTEGER NOT NULL,
      quantity INTEGER NOT NULL DEFAULT 1,
      is_custom INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS favorites (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      item_id INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(user_id, item_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (item_id) REFERENCES catalog_items(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS pickups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tracking_id TEXT NOT NULL UNIQUE,
      user_id INTEGER NOT NULL,
      contact_name TEXT NOT NULL,
      phone TEXT NOT NULL,
      email TEXT NOT NULL,
      address TEXT NOT NULL,
      pickup_date TEXT NOT NULL,
      time_slot TEXT NOT NULL,
      pickup_type TEXT NOT NULL DEFAULT 'standard',
      notes TEXT DEFAULT '',
      image_url TEXT DEFAULT '',
      items_json TEXT NOT NULL,
      subtotal REAL NOT NULL DEFAULT 0,
      pickup_fee REAL NOT NULL DEFAULT 200,
      total_payout REAL NOT NULL DEFAULT 0,
      co2_saved_kg REAL NOT NULL DEFAULT 0,
      fee_paid INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'Scheduled Successfully',
      collector_name TEXT DEFAULT 'GreenCycle Express',
      scheduled_at TEXT NOT NULL,
      picked_up_at TEXT,
      processed_at TEXT,
      paid_at TEXT,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      flow_type TEXT NOT NULL DEFAULT 'payout', -- 'payout' or 'gateway'
      gateway_order_id TEXT UNIQUE,
      gateway_payment_id TEXT,
      receipt_no TEXT NOT NULL,
      product_name TEXT NOT NULL,
      amount REAL NOT NULL,
      method TEXT NOT NULL,
      details TEXT DEFAULT '',
      qr_image_url TEXT DEFAULT '',
      pickup_tracking_id TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'Pending',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS returns (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      product_id TEXT NOT NULL,
      product_name TEXT NOT NULL,
      purchase_date TEXT NOT NULL,
      reasons_json TEXT NOT NULL,
      condition TEXT NOT NULL,
      refund_method TEXT NOT NULL,
      proof_image_url TEXT DEFAULT '',
      refund_amount REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'Submitted',
      timeline_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS support_tickets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      name TEXT NOT NULL,
      email TEXT NOT NULL,
      subject TEXT DEFAULT 'General Inquiry',
      message TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Open',
      admin_reply TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
    );
  `);

  seedInitialData(db);
  return db;
}

function seedInitialData(db) {
  const now = new Date().toISOString();

  const itemCount = db.prepare('SELECT COUNT(*) AS count FROM catalog_items').get().count;
  if (itemCount === 0) {
    const insertItem = db.prepare(`
      INSERT INTO catalog_items (id, name, category, base_price, weight_grams, default_condition, badge, image_url, co2_impact_kg, is_active)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
    `);
    for (const item of SEED_ITEMS) {
      insertItem.run(
        item.id,
        item.name,
        item.category,
        item.base_price,
        item.weight_grams,
        item.default_condition,
        item.badge,
        item.image_url,
        item.co2_impact_kg
      );
    }
  }

  const userCount = db.prepare('SELECT COUNT(*) AS count FROM users').get().count;
  if (userCount === 0) {
    const insertUser = db.prepare(`
      INSERT INTO users (
        name, email, password_hash, phone, role, wallet_balance, eco_points, co2_saved_kg,
        country, state, district, pincode, village, payment_method, upi_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    insertUser.run(
      'Aarav Sharma',
      'demo@ewaste.com',
      hashPassword('Demo@123'),
      '+91 9876543210',
      'user',
      2450,
      340,
      42.5,
      'India',
      'Maharashtra',
      'Pune',
      '411001',
      'Pune City',
      'UPI',
      'aarav@upi',
      now,
      now
    );

    insertUser.run(
      'EcoAdmin Ops',
      'admin@ewaste.com',
      hashPassword('Admin@123'),
      '+91 9988776655',
      'admin',
      0,
      0,
      0,
      'India',
      'Maharashtra',
      'Mumbai',
      '400001',
      'Mumbai',
      'UPI',
      'admin@ewasteupi',
      now,
      now
    );

    // Seed one completed sample pickup & transaction for the demo user
    const demoUser = db.prepare('SELECT id FROM users WHERE email = ?').get('demo@ewaste.com');
    if (demoUser) {
      db.prepare(`
        INSERT INTO pickups (
          tracking_id, user_id, contact_name, phone, email, address, pickup_date, time_slot,
          pickup_type, notes, items_json, subtotal, pickup_fee, total_payout, co2_saved_kg,
          fee_paid, status, collector_name, scheduled_at, picked_up_at, processed_at, paid_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        'EW2026DEMO01',
        demoUser.id,
        'Aarav Sharma',
        '+91 9876543210',
        'demo@ewaste.com',
        '42 Green Park Road, Shivajinagar, Pune 411005',
        new Date().toISOString().split('T')[0],
        '9am-12pm',
        'standard',
        'Ring doorbell twice',
        JSON.stringify([{ id: 1, name: 'iPhone 12 Pro', category: 'Smartphone', quality: 'good', multiplier: 0.8, price: 10000, quantity: 1, weight_grams: 164 }]),
        10000,
        0,
        10000,
        18.5,
        1,
        'Completed & Paid',
        'Rohan Verma (EcoRider #14)',
        now,
        now,
        now,
        now,
        now
      );

      db.prepare(`
        INSERT INTO payments (
          user_id, flow_type, gateway_order_id, gateway_payment_id, receipt_no, product_name,
          amount, method, details, pickup_tracking_id, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        demoUser.id,
        'payout',
        null,
        'PAYOUT_SEED_001',
        'RCPT-2026-0001',
        'iPhone 12 Pro (Eco Payout)',
        10000,
        'UPI',
        'UPI ID: aarav@upi, Name: Aarav Sharma',
        'EW2026DEMO01',
        'Completed',
        now,
        now
      );
    }
  }
}

module.exports = { createDatabase, SEED_ITEMS };
