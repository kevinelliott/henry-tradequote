'use strict';

const express = require('express');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = 3176;
const STORE_PATH = path.join(__dirname, 'data', 'store.json');
const VIEWS_PATH = path.join(__dirname, 'views');

app.use(express.json());

// ── Store helpers ────────────────────────────────────────────────────────────

function readStore() {
  return JSON.parse(fs.readFileSync(STORE_PATH, 'utf8'));
}

function writeStore(data) {
  fs.writeFileSync(STORE_PATH, JSON.stringify(data, null, 2));
}

function genId(prefix) {
  return prefix + '_' + Math.random().toString(36).slice(2, 9);
}

function genToken() {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let t = 'tkn_';
  for (let i = 0; i < 8; i++) t += chars[Math.floor(Math.random() * chars.length)];
  return t;
}

function calcTotals(estimate, taxRate) {
  const lineItems = (estimate.lineItems || []).map(li => ({
    ...li,
    lineTotal: parseFloat((li.qty * li.rate).toFixed(2))
  }));
  const subtotal = parseFloat(lineItems.reduce((s, li) => s + li.lineTotal, 0).toFixed(2));
  const rate = taxRate !== undefined ? taxRate : estimate.taxRate;
  const taxAmount = parseFloat((subtotal * rate / 100).toFixed(2));
  const total = parseFloat((subtotal + taxAmount).toFixed(2));
  return { lineItems, subtotal, taxRate: rate, taxAmount, total };
}

// ── Template helper ──────────────────────────────────────────────────────────

function renderTemplate(file, vars) {
  let html = fs.readFileSync(path.join(VIEWS_PATH, file), 'utf8');
  for (const [key, val] of Object.entries(vars)) {
    html = html.split(`{{${key}}}`).join(val == null ? '' : String(val));
  }
  return html;
}

function fmtMoney(n) {
  return '$' + parseFloat(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtDate(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function statusBadge(status) {
  const map = {
    draft:    'bg-gray-100 text-gray-700',
    sent:     'bg-blue-100 text-blue-700',
    approved: 'bg-green-100 text-green-700',
    declined: 'bg-red-100 text-red-700'
  };
  const cls = map[status] || 'bg-gray-100 text-gray-600';
  return `<span class="px-2 py-0.5 rounded-full text-xs font-semibold ${cls}">${status.charAt(0).toUpperCase() + status.slice(1)}</span>`;
}

// ── Page routes ──────────────────────────────────────────────────────────────

app.get('/', (req, res) => {
  res.send(fs.readFileSync(path.join(VIEWS_PATH, 'landing.html'), 'utf8'));
});

app.get('/app', (req, res) => {
  const store = readStore();
  const ests = store.estimates;

  const total    = ests.length;
  const approved = ests.filter(e => e.status === 'approved').length;
  const pending  = ests.filter(e => e.status === 'sent').length;
  const draft    = ests.filter(e => e.status === 'draft').length;

  const rows = ests.map(e => `
    <tr class="border-b border-gray-100 hover:bg-gray-50 estimate-row" data-status="${e.status}">
      <td class="py-3 px-4">
        <div class="font-medium text-gray-900">${esc(e.customerName)}</div>
        <div class="text-xs text-gray-500">${esc(e.customerPhone || '')}</div>
      </td>
      <td class="py-3 px-4 text-gray-700">${esc(e.jobType)}</td>
      <td class="py-3 px-4 font-semibold text-gray-900">${fmtMoney(e.total)}</td>
      <td class="py-3 px-4">${statusBadge(e.status)}</td>
      <td class="py-3 px-4 text-gray-500 text-sm">${fmtDate(e.createdAt)}</td>
      <td class="py-3 px-4">
        <div class="flex gap-2">
          <a href="/app/estimate/${e.id}" class="text-orange-600 hover:text-orange-800 text-sm font-medium">View</a>
          <button onclick="copyLink('${e.token}')" class="text-blue-600 hover:text-blue-800 text-sm font-medium">Copy Link</button>
          <button onclick="deleteEst('${e.id}')" class="text-red-500 hover:text-red-700 text-sm font-medium">Delete</button>
        </div>
      </td>
    </tr>`).join('');

  const html = renderTemplate('dashboard.html', {
    TOTAL: total, APPROVED: approved, PENDING: pending, DRAFT: draft,
    ROWS: rows
  });
  res.send(html);
});

app.get('/app/new', (req, res) => {
  const store = readStore();
  const html = renderTemplate('new-estimate.html', {
    TAX_RATE: store.business.taxRate,
    DEFAULT_TERMS: '50% deposit required before work begins. Balance due on completion.'
  });
  res.send(html);
});

app.get('/app/estimate/:id', (req, res) => {
  const store = readStore();
  const est = store.estimates.find(e => e.id === req.params.id);
  if (!est) return res.status(404).send('<h1>Estimate not found</h1>');

  const lineItemRows = est.lineItems.map(li => `
    <tr class="border-b border-gray-100">
      <td class="py-2 px-3 text-gray-800">${esc(li.description)}</td>
      <td class="py-2 px-3 text-center">
        <span class="text-xs px-1.5 py-0.5 rounded ${li.type === 'labor' ? 'bg-blue-100 text-blue-700' : li.type === 'material' ? 'bg-orange-100 text-orange-700' : 'bg-gray-100 text-gray-600'}">${li.type}</span>
      </td>
      <td class="py-2 px-3 text-center text-gray-700">${li.qty} ${esc(li.unit)}</td>
      <td class="py-2 px-3 text-right text-gray-700">${fmtMoney(li.rate)}</td>
      <td class="py-2 px-3 text-right font-semibold text-gray-900">${fmtMoney(li.qty * li.rate)}</td>
    </tr>`).join('');

  const approvalUrl = `http://localhost:${PORT}/approve/${est.token}`;

  let actionBar = '';
  if (est.status === 'draft') {
    actionBar = `
      <a href="/app/estimate/${est.id}/edit" class="btn-secondary">Edit</a>
      <button onclick="sendEst('${est.id}','${est.token}')" class="btn-primary">Send to Customer</button>`;
  } else if (est.status === 'sent') {
    actionBar = `
      <button onclick="copyToClipboard('${approvalUrl}')" class="btn-secondary">Copy Approval Link</button>
      <button onclick="markApproved('${est.id}')" class="btn-primary bg-green-600 hover:bg-green-700">Mark Approved</button>`;
  } else if (est.status === 'approved') {
    actionBar = `<button onclick="window.print()" class="btn-secondary">Print / PDF</button>`;
  } else if (est.status === 'declined') {
    actionBar = `<button onclick="revise('${est.id}')" class="btn-primary">Revise Estimate</button>`;
  }

  let statusBanner = '';
  if (est.status === 'approved') {
    statusBanner = `<div class="bg-green-50 border border-green-200 rounded-lg p-4 mb-6 text-green-800 font-medium">✅ Approved by ${esc(est.approvedBy)} on ${fmtDate(est.approvedAt)}</div>`;
  } else if (est.status === 'sent') {
    statusBanner = `<div class="bg-blue-50 border border-blue-200 rounded-lg p-4 mb-6">
      <div class="text-blue-800 font-medium mb-1">📤 Sent to customer</div>
      <div class="text-sm text-blue-700">Approval link: <a href="${approvalUrl}" target="_blank" class="underline font-mono">${approvalUrl}</a></div>
    </div>`;
  }

  const html = renderTemplate('estimate-detail.html', {
    EST_ID:        est.id,
    STATUS_BADGE:  statusBadge(est.status),
    STATUS_BANNER: statusBanner,
    ACTION_BAR:    actionBar,
    CUSTOMER_NAME: esc(est.customerName),
    CUSTOMER_EMAIL: esc(est.customerEmail || ''),
    CUSTOMER_PHONE: esc(est.customerPhone || ''),
    SERVICE_ADDRESS: esc(est.serviceAddress || ''),
    JOB_TYPE:      esc(est.jobType),
    NOTES:         esc(est.notes || ''),
    CREATED_DATE:  fmtDate(est.createdAt),
    VALID_DAYS:    est.validDays,
    LINE_ITEM_ROWS: lineItemRows,
    SUBTOTAL:      fmtMoney(est.subtotal),
    TAX_RATE:      est.taxRate,
    TAX_AMOUNT:    fmtMoney(est.taxAmount),
    TOTAL:         fmtMoney(est.total),
    TERMS:         esc(est.terms || ''),
    APPROVAL_URL:  approvalUrl
  });
  res.send(html);
});

app.get('/app/catalog', (req, res) => {
  const store = readStore();

  const grouped = { labor: [], material: [], other: [] };
  store.catalog.forEach(c => {
    (grouped[c.type] || grouped.other).push(c);
  });

  function catRows(items) {
    return items.map(c => `
      <tr class="border-b border-gray-100 hover:bg-gray-50">
        <td class="py-2 px-4 text-gray-800">${esc(c.description)}</td>
        <td class="py-2 px-4 text-gray-600">${esc(c.unit)}</td>
        <td class="py-2 px-4 font-semibold text-gray-900">${fmtMoney(c.rate)}</td>
        <td class="py-2 px-4">
          <button onclick="deleteCatalog('${c.id}')" class="text-red-500 hover:text-red-700 text-sm">Delete</button>
        </td>
      </tr>`).join('');
  }

  const html = renderTemplate('catalog.html', {
    LABOR_ROWS:    catRows(grouped.labor),
    MATERIAL_ROWS: catRows(grouped.material),
    OTHER_ROWS:    catRows(grouped.other)
  });
  res.send(html);
});

app.get('/approve/:token', (req, res) => {
  const store = readStore();
  const est = store.estimates.find(e => e.token === req.params.token);
  if (!est) return res.status(404).send('<h1>Estimate not found</h1>');

  const lineItemRows = est.lineItems.map(li => `
    <tr class="border-b border-gray-100">
      <td class="py-2 px-3 text-gray-800">${esc(li.description)}</td>
      <td class="py-2 px-3 text-center text-gray-600">${li.qty} ${esc(li.unit)}</td>
      <td class="py-2 px-3 text-right text-gray-700">${fmtMoney(li.rate)}</td>
      <td class="py-2 px-3 text-right font-semibold text-gray-900">${fmtMoney(li.qty * li.rate)}</td>
    </tr>`).join('');

  let approvalSection = '';
  if (est.status === 'sent') {
    approvalSection = `
      <div id="approveForm" class="mt-8 bg-white border-2 border-green-400 rounded-xl p-6">
        <h3 class="text-lg font-bold text-gray-900 mb-4">Approve This Estimate</h3>
        <label class="block text-sm font-medium text-gray-700 mb-1">Your full name</label>
        <input id="approverName" type="text" placeholder="e.g. John Smith"
          class="w-full border border-gray-300 rounded-lg px-3 py-2 mb-4 text-base focus:outline-none focus:ring-2 focus:ring-green-400">
        <label class="flex items-start gap-2 mb-4 cursor-pointer">
          <input id="confirmCheck" type="checkbox" class="mt-1 accent-green-600">
          <span class="text-sm text-gray-600">I confirm I approve this estimate and authorize ${esc(store.business.name)} to proceed.</span>
        </label>
        <button onclick="submitApproval('${est.token}')"
          class="w-full bg-green-600 hover:bg-green-700 text-white font-bold py-3 rounded-xl text-lg transition">
          ✓ Approve This Estimate
        </button>
      </div>
      <div id="approveSuccess" class="hidden mt-8 bg-green-50 border-2 border-green-400 rounded-xl p-6 text-center">
        <div class="text-4xl mb-3">✅</div>
        <h3 class="text-xl font-bold text-green-800 mb-2">Estimate Approved!</h3>
        <p class="text-green-700">${esc(store.business.name)} will contact you shortly to schedule.</p>
      </div>`;
  } else if (est.status === 'approved') {
    approvalSection = `
      <div class="mt-8 bg-green-50 border-2 border-green-300 rounded-xl p-6 text-center">
        <div class="text-3xl mb-2">✅</div>
        <p class="text-green-800 font-semibold">Approved by ${esc(est.approvedBy)} on ${fmtDate(est.approvedAt)}</p>
      </div>`;
  } else if (est.status === 'declined') {
    approvalSection = `
      <div class="mt-8 bg-gray-100 border border-gray-300 rounded-xl p-6 text-center">
        <p class="text-gray-600 font-medium">This estimate was declined.</p>
      </div>`;
  }

  const html = renderTemplate('approve.html', {
    BUSINESS_NAME:   esc(store.business.name),
    BUSINESS_PHONE:  esc(store.business.phone),
    BUSINESS_EMAIL:  esc(store.business.email),
    CUSTOMER_NAME:   esc(est.customerName),
    EST_ID:          est.id,
    CREATED_DATE:    fmtDate(est.createdAt),
    SERVICE_ADDRESS: esc(est.serviceAddress || ''),
    JOB_TYPE:        esc(est.jobType),
    LINE_ITEM_ROWS:  lineItemRows,
    SUBTOTAL:        fmtMoney(est.subtotal),
    TAX_RATE:        est.taxRate,
    TAX_AMOUNT:      fmtMoney(est.taxAmount),
    TOTAL:           fmtMoney(est.total),
    NOTES:           esc(est.notes || ''),
    TERMS:           esc(est.terms || ''),
    APPROVAL_SECTION: approvalSection
  });
  res.send(html);
});

// ── API routes ───────────────────────────────────────────────────────────────

app.get('/api/state', (req, res) => {
  res.json(readStore());
});

app.post('/api/estimates', (req, res) => {
  const store = readStore();
  const body = req.body;
  const id = genId('est');
  const token = genToken();

  const base = {
    id, token,
    status:          body.status || 'draft',
    customerName:    body.customerName || '',
    customerEmail:   body.customerEmail || '',
    customerPhone:   body.customerPhone || '',
    serviceAddress:  body.serviceAddress || '',
    jobType:         body.jobType || '',
    notes:           body.notes || '',
    lineItems:       (body.lineItems || []).map(li => ({
      id: genId('li'),
      description: li.description || '',
      type: li.type || 'labor',
      qty: parseFloat(li.qty) || 0,
      unit: li.unit || 'ea',
      rate: parseFloat(li.rate) || 0
    })),
    validDays: parseInt(body.validDays) || 30,
    createdAt: new Date().toISOString(),
    sentAt: body.status === 'sent' ? new Date().toISOString() : null,
    approvedAt: null,
    approvedBy: null,
    terms: body.terms || ''
  };

  const totals = calcTotals(base, store.business.taxRate);
  const est = { ...base, ...totals };

  store.estimates.push(est);
  writeStore(store);

  const approvalUrl = `http://localhost:${PORT}/approve/${token}`;
  res.json({ id, token, approvalUrl });
});

app.patch('/api/estimates/:id', (req, res) => {
  const store = readStore();
  const idx = store.estimates.findIndex(e => e.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Not found' });

  const est = store.estimates[idx];
  const body = req.body;

  // Merge fields
  const updated = { ...est, ...body };

  // If setting to sent and sentAt not set yet
  if (body.status === 'sent' && !est.sentAt) {
    updated.sentAt = new Date().toISOString();
  }

  // Recalculate if lineItems changed
  if (body.lineItems) {
    updated.lineItems = body.lineItems.map(li => ({
      id: li.id || genId('li'),
      description: li.description || '',
      type: li.type || 'labor',
      qty: parseFloat(li.qty) || 0,
      unit: li.unit || 'ea',
      rate: parseFloat(li.rate) || 0
    }));
    const totals = calcTotals(updated, updated.taxRate);
    Object.assign(updated, totals);
  }

  store.estimates[idx] = updated;
  writeStore(store);
  res.json(updated);
});

app.delete('/api/estimates/:id', (req, res) => {
  const store = readStore();
  const before = store.estimates.length;
  store.estimates = store.estimates.filter(e => e.id !== req.params.id);
  if (store.estimates.length === before) return res.status(404).json({ error: 'Not found' });
  writeStore(store);
  res.json({ ok: true });
});

app.post('/api/approve/:token', (req, res) => {
  const store = readStore();
  const est = store.estimates.find(e => e.token === req.params.token);
  if (!est) return res.status(404).json({ error: 'Not found' });
  if (est.status !== 'sent') return res.status(400).json({ error: 'Estimate is not in sent status' });

  est.status = 'approved';
  est.approvedAt = new Date().toISOString();
  est.approvedBy = req.body.approvedBy || 'Customer';
  writeStore(store);
  res.json({ ok: true });
});

app.post('/api/catalog', (req, res) => {
  const store = readStore();
  const item = {
    id: genId('cat'),
    description: req.body.description || '',
    type: req.body.type || 'labor',
    unit: req.body.unit || 'ea',
    rate: parseFloat(req.body.rate) || 0
  };
  store.catalog.push(item);
  writeStore(store);
  res.json(item);
});

app.delete('/api/catalog/:id', (req, res) => {
  const store = readStore();
  const before = store.catalog.length;
  store.catalog = store.catalog.filter(c => c.id !== req.params.id);
  if (store.catalog.length === before) return res.status(404).json({ error: 'Not found' });
  writeStore(store);
  res.json({ ok: true });
});

// ── Helpers ──────────────────────────────────────────────────────────────────

function esc(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ── Start ────────────────────────────────────────────────────────────────────

app.listen(PORT, () => {
  console.log(`TradeQuote running at http://localhost:${PORT}`);
});
