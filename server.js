'use strict';
/*
 * خادم غرف لعبة المضربين (بدون أي مكتبات خارجية)
 * - يعطي كود غرفة من 5 أرقام
 * - يربط لاعبين اثنين ويمرّر بينهما رسائل اللعب لحظيًا عبر WebSocket
 * التشغيل:  node server.js     (المنفذ من المتغير PORT أو 8080)
 */
const http = require('http');
const fs = require('fs');
const nodePath = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 8080;
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_ROOMS = 5000;          // أقصى عدد غرف نشطة
const WAIT_TTL = 15 * 60 * 1000; // غرفة بلا ضيف تُحذف بعد 15 دقيقة
const IDLE_TTL = 10 * 60 * 1000; // غرفة بلا حركة تُحذف بعد 10 دقائق
const MAX_MSG = 8 * 1024;        // أقصى حجم رسالة
const MAX_RATE = Number(process.env.MAX_RATE) || 200; // أقصى رسائل في الثانية لكل لاعب (اللعب الفعلي ~60)
const CREATE_PER_MIN = Number(process.env.CREATE_PER_MIN) || 12; // أقصى غرف جديدة في الدقيقة لكل عنوان IP

const rooms = new Map();         // code -> { host, guest, born, last }
const createLog = new Map();     // ip -> [timestamps]

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': '*',
};

const server = http.createServer((req, res) => {
  if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end(); }
  const path = (req.url || '/').split('?')[0];
  if (path === '/health') {
    res.writeHead(200, Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, CORS));
    return res.end(JSON.stringify({ ok: true, rooms: rooms.size }));
  }
  if (path === '/' || path === '/index.html') {
    const sendPage = (err, data) => {
      if (err) {
        res.writeHead(200, Object.assign({ 'Content-Type': 'text/plain; charset=utf-8' }, CORS));
        return res.end('Paddle game room server is running.');
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
      res.end(req.method === 'HEAD' ? undefined : data);
    };
    fs.readFile(nodePath.join(__dirname, 'index.html'), (err, data) => {
      if (err && err.code === 'ENOENT') {
        return fs.readFile(nodePath.join(__dirname, 'index_fixed.html'), sendPage);
      }
      sendPage(err, data);
    });
    return;
  }
  res.writeHead(404, Object.assign({ 'Content-Type': 'text/plain; charset=utf-8' }, CORS));
  res.end('Not found');
});
server.on('clientError', (err, sock) => { try { sock.destroy(); } catch (e) {} });

/* ---------- WebSocket (RFC 6455) بسيط ---------- */
function frame(opcode, payload) {
  const len = payload.length;
  let head;
  if (len < 126) head = Buffer.from([0x80 | opcode, len]);
  else if (len < 65536) { head = Buffer.alloc(4); head[0] = 0x80 | opcode; head[1] = 126; head.writeUInt16BE(len, 2); }
  else { head = Buffer.alloc(10); head[0] = 0x80 | opcode; head[1] = 127; head.writeBigUInt64BE(BigInt(len), 2); }
  return Buffer.concat([head, payload]);
}

class Client {
  constructor(sock) {
    this.sock = sock; this.buf = Buffer.alloc(0); this.room = null; this.role = '';
    this.alive = true; this.closed = false; this.winStart = Date.now(); this.winCount = 0; this.frag = null;
  }
  sendText(str) { if (!this.closed) { try { this.sock.write(frame(0x1, Buffer.from(str))); } catch (e) {} } }
  json(o) { this.sendText(JSON.stringify(o)); }
  close(code) {
    if (this.closed) return;
    try { const p = Buffer.alloc(2); p.writeUInt16BE(code || 1000, 0); this.sock.write(frame(0x8, p)); } catch (e) {}
    try { this.sock.end(); } catch (e) {}
    this.drop();
  }
  drop() {
    if (this.closed) return;
    this.closed = true;
    const r = this.room;
    if (r) {
      const peer = r.host === this ? r.guest : r.host;
      if (peer && !peer.closed) { peer.json({ t: 'bye' }); peer.room = null; }
      for (const [k, v] of rooms) if (v === r) rooms.delete(k);
      this.room = null;
    }
    try { this.sock.destroy(); } catch (e) {}
  }
}

function newCode() {
  for (let i = 0; i < 60; i++) {
    const c = String(10000 + crypto.randomInt(90000));
    if (!rooms.has(c)) return c;
  }
  return null;
}

function allowCreate(ip) {
  const now = Date.now();
  const arr = (createLog.get(ip) || []).filter(t => now - t < 60000);
  if (arr.length >= CREATE_PER_MIN) { createLog.set(ip, arr); return false; }
  arr.push(now); createLog.set(ip, arr); return true;
}

function onText(c, txt) {
  const now = Date.now();
  if (now - c.winStart > 1000) { c.winStart = now; c.winCount = 0; }
  if (++c.winCount > MAX_RATE) return c.close(1008);
  let m; try { m = JSON.parse(txt); } catch (e) { return; }
  if (!m || typeof m !== 'object') return;

  if (m.t === 'd') {                       // رسالة لعب: تُمرَّر للطرف الآخر
    const r = c.room; if (!r || !r.host || !r.guest) return;
    const peer = r.host === c ? r.guest : r.host;
    r.last = now;
    peer.json({ t: 'd', p: m.p });
  } else if (m.t === 'create' && !c.room) {
    if (rooms.size >= MAX_ROOMS || !allowCreate(c.ip)) return c.json({ t: 'err', e: 'busy' });
    const code = newCode(); if (!code) return c.json({ t: 'err', e: 'busy' });
    const r = { host: c, guest: null, born: now, last: now };
    rooms.set(code, r); c.room = r; c.role = 'h';
    c.json({ t: 'created', code });
  } else if (m.t === 'join' && !c.room) {
    const code = String(m.code || '').replace(/\D/g, '');
    const r = rooms.get(code);
    if (!r || r.host.closed) return c.json({ t: 'err', e: 'none' });
    if (r.guest) return c.json({ t: 'err', e: 'full' });
    r.guest = c; c.room = r; c.role = 'g'; r.last = now;
    c.json({ t: 'joined' });
    r.host.json({ t: 'peer' });
  }
}

function parse(c) {
  while (c.buf.length >= 2) {
    const b0 = c.buf[0], b1 = c.buf[1];
    const fin = (b0 & 0x80) !== 0, op = b0 & 0x0f, masked = (b1 & 0x80) !== 0;
    let len = b1 & 0x7f, off = 2;
    if (len === 126) { if (c.buf.length < 4) return; len = c.buf.readUInt16BE(2); off = 4; }
    else if (len === 127) { if (c.buf.length < 10) return; len = Number(c.buf.readBigUInt64BE(2)); off = 10; }
    if (len > MAX_MSG) return c.close(1009);
    if (!masked) return c.close(1002);
    if (c.buf.length < off + 4 + len) return;
    const mask = c.buf.slice(off, off + 4);
    const data = Buffer.from(c.buf.slice(off + 4, off + 4 + len));
    for (let i = 0; i < data.length; i++) data[i] ^= mask[i & 3];
    c.buf = c.buf.slice(off + 4 + len);

    if (op === 0x8) return c.close(1000);
    if (op === 0x9) { try { c.sock.write(frame(0xA, data)); } catch (e) {} continue; }
    if (op === 0xA) { c.alive = true; continue; }
    if (op === 0x1 || op === 0x0) {
      c.frag = op === 0x1 ? [data] : (c.frag ? c.frag.concat([data]) : null);
      if (c.frag && c.frag.reduce((a, b) => a + b.length, 0) > MAX_MSG) return c.close(1009);
      if (fin && c.frag) { const t = Buffer.concat(c.frag).toString('utf8'); c.frag = null; onText(c, t); }
    }
  }
}

server.on('upgrade', (req, sock) => {
  const path = (req.url || '').split('?')[0];
  const key = req.headers['sec-websocket-key'];
  if (path !== '/ws' || !key || String(req.headers.upgrade).toLowerCase() !== 'websocket') {
    sock.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n'); return sock.destroy();
  }
  const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
  try { sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n'); } catch (e) { return sock.destroy(); }
  sock.setNoDelay(true);
  const c = new Client(sock);
  c.ip = String(req.headers['x-forwarded-for'] || sock.remoteAddress || '').split(',')[0].trim();
  sock.on('data', d => { c.buf = Buffer.concat([c.buf, d]); try { parse(c); } catch (e) { c.close(1011); } });
  sock.on('close', () => c.drop());
  sock.on('error', () => c.drop());
  c.timer = setInterval(() => {            // نبضة كل 25 ثانية، ومن لا يرد يُقطع
    if (c.closed) return clearInterval(c.timer);
    if (!c.alive) { clearInterval(c.timer); return c.close(1001); }
    c.alive = false; try { sock.write(frame(0x9, Buffer.alloc(0))); } catch (e) {}
  }, 25000);
  sock.on('close', () => clearInterval(c.timer));
});

/* تنظيف دوري للغرف القديمة */
setInterval(() => {
  const now = Date.now();
  for (const [code, r] of rooms) {
    if ((!r.guest && now - r.born > WAIT_TTL) || now - r.last > IDLE_TTL) { r.host.close(1000); if (r.guest) r.guest.close(1000); rooms.delete(code); }
  }
  for (const [ip, arr] of createLog) { const f = arr.filter(t => now - t < 60000); if (f.length) createLog.set(ip, f); else createLog.delete(ip); }
}, 30000).unref();

process.on('uncaughtException', e => { try { console.error('uncaught:', e && e.stack || e); } catch (x) {} });
process.on('unhandledRejection', e => { try { console.error('unhandled:', e); } catch (x) {} });

if (require.main === module) {
  server.listen(PORT, () => console.log('Room server listening on port ' + PORT));
}
module.exports = { server, rooms };
