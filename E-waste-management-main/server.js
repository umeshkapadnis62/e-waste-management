const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { createDatabase } = require('./src/db');
const { createApiHandler } = require('./src/routes/api');

const PUBLIC_DIR = path.resolve(__dirname, 'E Waste Management System');
const UPLOADS_DIR = path.resolve(__dirname, 'uploads');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function serveFileSafe(res, rootDir, relPath) {
  const safeRel = relPath.replace(/^\/+/, '');
  const resolved = path.resolve(rootDir, safeRel);
  if (!resolved.startsWith(rootDir + path.sep) && resolved !== rootDir) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  let target = resolved;
  if (fs.existsSync(target) && fs.statSync(target).isDirectory()) {
    target = path.join(target, 'index.html');
  }

  if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }

  const ext = path.extname(target).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': contentType });
  fs.createReadStream(target).pipe(res);
}

function createAppServer(options = {}) {
  const db = createDatabase(options.dbPath);
  const uploadsDir = options.uploadsDir || UPLOADS_DIR;
  fs.mkdirSync(uploadsDir, { recursive: true });
  const handleApi = createApiHandler(db, uploadsDir);

  const server = http.createServer(async (req, res) => {
    const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = decodeURIComponent(urlObj.pathname);

    if (pathname.startsWith('/api/')) {
      return handleApi(req, res, urlObj);
    }

    if (pathname.startsWith('/uploads/')) {
      return serveFileSafe(res, uploadsDir, pathname.slice('/uploads/'.length));
    }

    const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
    return serveFileSafe(res, PUBLIC_DIR, rel);
  });

  return { server, db };
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  const { server } = createAppServer();
  server.listen(port, () => {
    console.log(`E-Waste Management Full-Stack Server running at http://localhost:${port}`);
  });
}

module.exports = { createAppServer };
