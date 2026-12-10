const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ALLOWED_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB

function parseMultipart(bodyBuffer, contentType, uploadsDir) {
  const match = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType || '');
  if (!match) {
    throw new Error('Missing multipart boundary');
  }
  const boundary = match[1] || match[2];
  const boundaryBuf = Buffer.from(`--${boundary}`);
  const fields = {};
  const files = {};

  let offset = bodyBuffer.indexOf(boundaryBuf);
  while (offset !== -1) {
    const nextOffset = bodyBuffer.indexOf(boundaryBuf, offset + boundaryBuf.length);
    if (nextOffset === -1) break;

    let part = bodyBuffer.subarray(offset + boundaryBuf.length, nextOffset);
    // Strip leading CRLF and trailing CRLF
    if (part.subarray(0, 2).equals(Buffer.from('\r\n'))) {
      part = part.subarray(2);
    }
    if (part.subarray(part.length - 2).equals(Buffer.from('\r\n'))) {
      part = part.subarray(0, part.length - 2);
    }

    const headerEnd = part.indexOf('\r\n\r\n');
    if (headerEnd === -1) {
      offset = nextOffset;
      continue;
    }

    const headersStr = part.subarray(0, headerEnd).toString('utf8');
    const content = part.subarray(headerEnd + 4);

    const nameMatch = /name="([^"]+)"/i.exec(headersStr);
    const filenameMatch = /filename="([^"]*)"/i.exec(headersStr);
    const typeMatch = /Content-Type:\s*([^\r\n]+)/i.exec(headersStr);

    if (nameMatch) {
      const fieldName = nameMatch[1];
      if (filenameMatch && filenameMatch[1]) {
        const originalName = path.basename(filenameMatch[1]);
        const ext = path.extname(originalName).toLowerCase();
        if (!ALLOWED_EXTENSIONS.has(ext)) {
          throw new Error(`Unsupported file type "${ext}". Allowed: png, jpg, jpeg, webp, gif.`);
        }
        if (content.length > MAX_UPLOAD_BYTES) {
          throw new Error('Uploaded file exceeds 5 MB limit.');
        }
        fs.mkdirSync(uploadsDir, { recursive: true });
        const savedName = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}${ext}`;
        const savedPath = path.join(uploadsDir, savedName);
        fs.writeFileSync(savedPath, content);
        files[fieldName] = {
          originalName,
          savedName,
          mimeType: typeMatch ? typeMatch[1].trim() : 'application/octet-stream',
          size: content.length,
          url: `/uploads/${savedName}`,
        };
      } else {
        fields[fieldName] = content.toString('utf8');
      }
    }

    offset = nextOffset;
  }

  return { fields, files };
}

module.exports = { parseMultipart, MAX_UPLOAD_BYTES };
