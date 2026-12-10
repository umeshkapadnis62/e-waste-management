# E-Waste Management Platform (Full-Stack)

A full-stack E-Waste Management & Recycling web platform built with **Node.js (built-in HTTP, Crypto, SQLite `node:sqlite`)** and an interactive multi-page frontend.

## Key Full-Stack Features

1. **Authentication & User Profiles (`/api/auth/*`, `/api/profile`)**
   - Password hashing using `scryptSync` + per-user random salt and HMAC-SHA256 signed `HttpOnly` session cookies.
   - New users receive a **₹250 Welcome Bonus** & **50 Eco-Points**.
   - Full profile & payout bank/UPI/QR code image upload (`multipart/form-data`).

2. **Interactive Marketplace & Custom Device Valuation (`/api/catalog`, `/api/cart`, `/api/favorites`)**
   - 20 seeded devices with quality-based pricing (`Excellent`, `Good`, `Average`, `Damaged`), category pills, search, sorting, favorites toggle, and **Sell Custom Device** modal.
   - Server-persisted shopping cart with automatic free doorstep pickup above ₹5,000.

3. **Doorstep Pickup Scheduling & Live Tracking (`/api/pickups`)**
   - Standard & Express pickup booking with photo uploads stored in `/uploads/`.
   - Tracking ID lookup and 5-stage progress lifecycle (`Scheduled Successfully` → `Collector Assigned` → `Picked Up` → `Processing & Inspection` → `Completed & Paid`).
   - Completing a pickup automatically credits the seller's **E-Waste Wallet**, **Eco-Points**, and **CO₂ Saved**.

4. **EcoPay Payment Gateway & Seller Payout Center (`/api/payments/*`)**
   - **EcoPay Interactive Gateway Checkout**: Supports **UPI & Live Dynamic QR**, **Credit/Debit Cards** (with 3D-Secure OTP `123456`), **Net Banking**, and **E-Waste Wallet**.
   - Backend creates gateway orders (`POST /api/payments/gateway/create-order`) and verifies HMAC-SHA256 signatures (`POST /api/payments/gateway/verify`), generating printable receipts (`RCPT-...`).
   - **Seller Payouts**: Request payouts or withdraw from wallet via UPI, QR upload, or Bank Transfer.

5. **Return Requests, Smart Support & Admin Operations Portal**
   - 7-day return eligibility validation, proof uploads, timeline tracking, and cancellation (`return.html`).
   - Help Center support tickets + live account-aware **Eco Assistant** chatbot (`help.html`).
   - **Admin Operations Portal (`admin.html`)**: Manage pickups, payouts, returns/refunds, support tickets, and marketplace catalog.

## Quick Start

Requires **Node.js v22.5+** (verified on Node v26.13.0) with zero external npm dependencies required.

```bash
node server.js
```

Open **http://localhost:3000** in your browser.

### Demo Accounts
- **Demo User**: `demo@ewaste.com` / `Demo@123`
- **Demo Admin**: `admin@ewaste.com` / `Admin@123`

## Run Tests

```bash
node --test tests/api.test.js
```
