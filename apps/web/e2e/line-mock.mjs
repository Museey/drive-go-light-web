/**
 * LINE Messaging API ปลอมสำหรับเทสต์เบราว์เซอร์ — จดทุกคำขอไว้ให้เทสต์อ่านที่ /_log
 *
 *   node e2e/line-mock.mjs            (พอร์ต 3199 หรือ LINE_MOCK_PORT)
 * แล้วรันเซิร์ฟเวอร์กับเทสต์ด้วย LINE_API_BASE=http://127.0.0.1:3199
 * LINE_CHANNEL_SECRET=e2e-secret LINE_CHANNEL_ID=e2e-channel
 * (ทางที่ใช้บนเครื่องจริง — เซิร์ฟเวอร์ขอโทเคนที่ /oauth2/v3/token ก่อนส่ง ได้ mock-stateless-token)
 * หรือ LINE_CHANNEL_ACCESS_TOKEN=e2e-token แทน LINE_CHANNEL_ID เพื่อตรวจทางโทเคน long-lived
 */
import { createServer } from 'node:http';

const log = [];
createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/_log') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(log));
    return;
  }
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    let body = null;
    try { body = JSON.parse(raw); } catch { /* จดเฉพาะที่อ่านได้ */ }
    /* คำขอโทเคนมาเป็นฟอร์ม — จดเฉพาะ client_id ไม่จด secret */
    const form = req.url === '/oauth2/v3/token' ? new URLSearchParams(raw) : null;
    log.push({ path: req.url, auth: req.headers.authorization ?? '', body, clientId: form?.get('client_id') ?? null });
    if (log.length > 500) log.shift();
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(form
      ? JSON.stringify({ token_type: 'Bearer', access_token: 'mock-stateless-token', expires_in: 900 })
      : '{}');
  });
}).listen(Number(process.env.LINE_MOCK_PORT ?? 3199), '127.0.0.1');
