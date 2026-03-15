const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const HOST = process.env.HOST || '0.0.0.0';
const PORT = Number(process.env.PORT || 3000);
const PUBLIC_DIR = path.resolve(process.env.PUBLIC_DIR || path.join(process.cwd(), 'public'));
const HTML_FILE = process.env.HTML_FILE || 'index.html';
const DATA_DIR = path.join(process.cwd(), 'data');
const DB_FILE = path.join(DATA_DIR, 'pos-shared-state.json');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon'
};

function ensureDataDir() { fs.mkdirSync(DATA_DIR, { recursive: true }); }
function nowIso() { return new Date().toISOString(); }
function getDefaultSharedState() {
  return {
    meta: { version: 1, updatedAt: nowIso(), createdAt: nowIso(), source: 'restaurant-pos-network-server' },
    state: {
      restaurantName: 'كباب الديرة', activeCategoryId: 'all', touchMode: false, invoiceNumber: 1, activeTableId: null,
      payment: { receivedAmount: '', discountType: 'amount', discountValue: '' }, cart: [], tables: [], categories: [], products: [], sales: [], archivedInvoices: [], expenses: [], whatsapp: { number: '07838468817' }, printers: [], printerSettings: {}, discoveredPrinters: [], cashierName: 'الكاشير 1'
    }
  };
}
function loadDatabase() {
  ensureDataDir();
  if (!fs.existsSync(DB_FILE)) {
    const initial = getDefaultSharedState();
    fs.writeFileSync(DB_FILE, JSON.stringify(initial, null, 2), 'utf8');
    return initial;
  }
  try {
    const raw = fs.readFileSync(DB_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || !parsed.state) throw new Error('Invalid DB shape');
    return parsed;
  } catch (error) {
    const recovery = getDefaultSharedState();
    recovery.meta.recoveredAt = nowIso();
    recovery.meta.recoveryReason = error.message;
    fs.writeFileSync(DB_FILE, JSON.stringify(recovery, null, 2), 'utf8');
    return recovery;
  }
}
function saveDatabase(nextState) {
  ensureDataDir();
  const current = loadDatabase();
  const payload = {
    meta: { ...current.meta, version: Number(current.meta?.version || 0) + 1, updatedAt: nowIso(), createdAt: current.meta?.createdAt || nowIso(), source: 'restaurant-pos-network-server' },
    state: nextState
  };
  fs.writeFileSync(DB_FILE, JSON.stringify(payload, null, 2), 'utf8');
  return payload;
}
function getLocalIPv4Addresses() {
  const interfaces = os.networkInterfaces();
  const addresses = [];
  Object.keys(interfaces).forEach((name) => {
    for (const net of interfaces[name] || []) {
      if (net.family === 'IPv4' && !net.internal) addresses.push({ name, address: net.address });
    }
  });
  return addresses;
}
function safeResolve(requestPath) {
  const normalized = decodeURIComponent(requestPath.split('?')[0]);
  const cleanPath = normalized === '/' ? `/${HTML_FILE}` : normalized;
  const filePath = path.join(PUBLIC_DIR, cleanPath);
  const resolved = path.resolve(filePath);
  if (!resolved.startsWith(PUBLIC_DIR)) return null;
  return resolved;
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
function sendJson(res, statusCode, data) {
  const body = JSON.stringify(data, null, 2);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,PUT,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type'
  });
  res.end(body);
}
function sendText(res, statusCode, text) {
  res.writeHead(statusCode, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(text);
}
function sendFile(res, filePath) {
  fs.stat(filePath, (statErr, stats) => {
    if (statErr || !stats.isFile()) return sendText(res, 404, '404 - الملف غير موجود');
    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': contentType, 'Content-Length': stats.size, 'Cache-Control': 'no-store' });
    const stream = fs.createReadStream(filePath);
    stream.on('error', () => sendText(res, 500, '500 - خطأ أثناء قراءة الملف'));
    stream.pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  if (!req.url) return sendText(res, 400, '400 - طلب غير صالح');
  if (req.method === 'OPTIONS') return sendJson(res, 200, { ok: true });
  if (req.url === '/health') {
    const db = loadDatabase();
    return sendJson(res, 200, { ok: true, app: 'Kabab Aldeera POS Shared Server', host: HOST, port: PORT, htmlFile: HTML_FILE, publicDir: PUBLIC_DIR, dbFile: DB_FILE, version: db.meta.version, updatedAt: db.meta.updatedAt, time: nowIso() });
  }
  if (req.url === '/api/server-info') return sendJson(res, 200, { host: HOST, port: PORT, htmlFile: HTML_FILE, publicDir: PUBLIC_DIR, dbFile: DB_FILE, addresses: getLocalIPv4Addresses(), time: nowIso() });
  if (req.url === '/api/state' && req.method === 'GET') return sendJson(res, 200, loadDatabase());
  if (req.url === '/api/state' && req.method === 'PUT') {
    try {
      const raw = await readBody(req);
      const parsed = JSON.parse(raw || '{}');
      if (!parsed || typeof parsed !== 'object' || !parsed.state || typeof parsed.state !== 'object') return sendJson(res, 400, { ok: false, message: 'payload غير صالح. يجب إرسال { state: {...} }' });
      const saved = saveDatabase(parsed.state);
      return sendJson(res, 200, { ok: true, meta: saved.meta });
    } catch (error) {
      return sendJson(res, 500, { ok: false, message: 'فشل حفظ البيانات', error: error.message });
    }
  }
  if (req.url === '/api/backup' && req.method === 'GET') return sendJson(res, 200, loadDatabase());
  if (req.url === '/api/reset' && req.method === 'POST') {
    const reset = getDefaultSharedState();
    const saved = saveDatabase(reset.state);
    return sendJson(res, 200, { ok: true, meta: saved.meta, message: 'تمت إعادة ضبط قاعدة البيانات المشتركة' });
  }
  const resolvedPath = safeResolve(req.url);
  if (!resolvedPath) return sendText(res, 403, '403 - الوصول مرفوض');
  sendFile(res, resolvedPath);
});

server.listen(PORT, HOST, () => {
  console.log('====================================');
  console.log('تم تشغيل سيرفر نظام الكاشير المشترك بنجاح');
  console.log('الملف الرئيسي:', HTML_FILE);
  console.log('المجلد:', PUBLIC_DIR);
  console.log('قاعدة البيانات:', DB_FILE);
  console.log(`http://localhost:${PORT}`);
  const addresses = getLocalIPv4Addresses();
  if (!addresses.length) console.log(`http://127.0.0.1:${PORT}`);
  else addresses.forEach((item) => console.log(`http://${item.address}:${PORT}  ←  ${item.name}`));
  console.log('====================================');
});
server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') return console.error(`المنفذ ${PORT} مستخدم بالفعل.`);
  console.error('فشل تشغيل السيرفر:', error);
});
