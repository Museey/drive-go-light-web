/**
 * LINE Messaging API ปลอมสำหรับเทสต์เบราว์เซอร์ — จดทุกคำขอไว้ให้เทสต์อ่านที่ /_log
 *
 *   node e2e/line-mock.mjs            (พอร์ต 3199 หรือ LINE_MOCK_PORT)
 * แล้วรันเซิร์ฟเวอร์กับเทสต์ด้วย LINE_API_BASE=http://127.0.0.1:3199
 * LINE_CHANNEL_SECRET=e2e-secret LINE_CHANNEL_ID=e2e-channel
 * (ทางที่ใช้บนเครื่องจริง — เซิร์ฟเวอร์ขอโทเคนที่ /oauth2/v3/token ก่อนส่ง ได้ mock-stateless-token)
 * หรือ LINE_CHANNEL_ACCESS_TOKEN=e2e-token แทน LINE_CHANNEL_ID เพื่อตรวจทางโทเคน long-lived
 *
 * Claude จำลองสำหรับน้องไลท์ (046) อยู่ที่ POST /v1/messages — ตั้ง ANTHROPIC_BASE_URL=http://127.0.0.1:3199
 * ตอบตามคำในข้อความลูกค้าล่าสุด: [mock:handoff] [mock:same] [mock:ask] [mock:error] [mock:refusal] [mock:slow]
 * ไม่มีคำเหล่านี้ = ตอบปกติว่า "คำตอบจำลองจาก <รุ่น>" · จดเฉพาะสรุปของคำขอ ไม่จดคู่มือทั้งเล่มหรือ x-api-key
 */
import { createServer } from 'node:http';

const log = [];
/** PNG 1×1 — หัวไฟล์จริง น้องไลท์ตรวจชนิดจากไบต์ */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

/** ข้อความลูกค้าล่าสุดในคำขอของ Claude (ก้อน text ของ user ตัวท้าย) */
function lastUserText(body) {
  const m = Array.isArray(body?.messages) ? body.messages[body.messages.length - 1] : null;
  if (!m) return '';
  return typeof m.content === 'string' ? m.content
    : (m.content ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
}

function claude(body, res) {
  const text = lastUserText(body);
  const hasImage = (body?.messages?.at(-1)?.content ?? []).some?.((b) => b.type === 'image') ?? false;
  const system = Array.isArray(body?.system) ? body.system : [];
  log.push({
    path: '/v1/messages', model: body?.model ?? null, effort: body?.output_config?.effort ?? null,
    format: body?.output_config?.format?.type ?? null, hasImage, lastText: text,
    turns: Array.isArray(body?.messages) ? body.messages.length : 0,
    systemBlocks: system.length, cached: system.map((b) => !!b.cache_control),
    systemChars: system.reduce((n, b) => n + String(b.text ?? '').length, 0),
    systemHead: String(system[0]?.text ?? '').slice(0, 60),
    faq: system.length > 2 ? String(system[2].text).slice(0, 300) : '',
  });
  if (log.length > 500) log.shift();
  if (text.includes('[mock:error]')) {
    res.writeHead(500, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'mock error' } }));
    return;
  }
  const out = {
    action: 'answer', same_topic: false, reply: `คำตอบจำลองจาก ${body?.model}${hasImage ? ' (เห็นรูป)' : ''}`,
    handoff_reason: 'none', team_note: '', image_note: hasImage ? 'หน้าจอจำลอง' : '',
  };
  if (text.includes('[mock:handoff]')) Object.assign(out, { action: 'handoff', reply: '', handoff_reason: 'not_in_manual', team_note: 'ลูกค้าถามเรื่องที่คู่มือไม่มี (จำลอง)' });
  if (text.includes('[mock:same]')) out.same_topic = true;
  if (text.includes('[mock:ask]')) Object.assign(out, { action: 'ask', reply: 'ถามกลับจำลอง: ใช้มือถือหรือคอมครับ' });
  const refusal = text.includes('[mock:refusal]');
  const reply = () => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      id: `msg_mock_${log.length}`, type: 'message', role: 'assistant', model: body?.model,
      content: refusal ? [] : [{ type: 'text', text: JSON.stringify(out) }],
      stop_reason: refusal ? 'refusal' : 'end_turn', stop_sequence: null,
      usage: { input_tokens: 120, output_tokens: 80, cache_read_input_tokens: 50000, cache_creation_input_tokens: 0 },
    }));
  };
  if (text.includes('[mock:slow]')) setTimeout(reply, 1500); else reply();
}

createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/_log') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(log));
    return;
  }
  /* รูปที่ลูกค้าส่ง (api-data.line.me) — เลข 999 = LINE หาไม่เจอ */
  const content = req.method === 'GET' ? /^\/v2\/bot\/message\/(\d+)\/content$/.exec(req.url ?? '') : null;
  if (content) {
    log.push({ path: req.url, auth: req.headers.authorization ?? '' });
    if (content[1] === '999') { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': 'image/png', 'content-length': String(PNG.length) });
    res.end(PNG);
    return;
  }
  if (req.method === 'GET' && /^\/v2\/bot\/profile\/U[0-9a-f]{32}$/.test(req.url ?? '')) {
    log.push({ path: req.url, auth: req.headers.authorization ?? '' });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ displayName: 'ลูกค้าทดสอบ' }));
    return;
  }
  if (req.method === 'POST' && req.url === '/v1/messages') {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      let body = null;
      try { body = JSON.parse(raw); } catch { /* ว่าง */ }
      claude(body, res);
    });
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
