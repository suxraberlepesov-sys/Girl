// AI VTuber: комментарии из TikTok LIVE -> ИИ -> озвучка персонажем в браузере
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const { TikTokLiveConnection } = require('tiktok-live-connector');
const E = process.env;

const PERSONA = E.PERSONA || 'Ты весёлая AI-стримерша, общаешься со зрителями в прямом эфире TikTok.';
const SYSTEM = PERSONA + ' Отвечай по-русски, 1-2 короткими предложениями, без эмодзи и markdown. ' +
  'В самом начале ответа поставь один тег эмоции: [joy], [fun], [sorrow], [angry] или [neutral].';
const COOLDOWN = (Number(E.COOLDOWN_SEC) || 8) * 1000; // пауза между ответами, чтобы не тратить деньги

const server = http.createServer((req, res) => {
  if (req.url.startsWith('/model.vrm')) {
    const f = path.join(__dirname, 'model.vrm');
    if (!fs.existsSync(f)) { res.writeHead(404); return res.end('нет model.vrm'); }
    res.writeHead(200, { 'Content-Type': 'model/gltf-binary' });
    return fs.createReadStream(f).pipe(res);
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(fs.readFileSync(path.join(__dirname, 'index.html')));
});
const wss = new WebSocketServer({ server });
const send = (o) => wss.clients.forEach((c) => c.readyState === 1 && c.send(JSON.stringify(o)));

// ---- Вызов ИИ (ключ только здесь, в переменных Render) ----
const history = [];
async function askAI(user, text) {
  history.push({ role: 'user', content: user + ': ' + text });
  while (history.length > 8 || (history[0] && history[0].role !== 'user')) history.shift();
  try {
    let out;
    if ((E.AI_PROVIDER || 'anthropic') === 'openai') {
      const r = await fetch((E.AI_BASE_URL || 'https://api.openai.com/v1') + '/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + E.AI_API_KEY },
        body: JSON.stringify({ model: E.AI_MODEL || 'gpt-4o-mini', max_tokens: 200,
          messages: [{ role: 'system', content: SYSTEM }, ...history] }),
      });
      const j = await r.json();
      out = j.choices[0].message.content;
    } else {
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': E.AI_API_KEY, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model: E.AI_MODEL || 'claude-haiku-5-5', max_tokens: 200,
          system: SYSTEM, messages: history }),
      });
      const j = await r.json();
      out = j.content[0].text;
    }
    history.push({ role: 'assistant', content: out });
    return out;
  } catch (e) {
    history.pop();
    console.log('Ошибка ИИ:', e.message);
    return '[sorrow] Что-то у меня с головой, проверьте ключ API.';
  }
}

// ---- Очередь: отвечаем не чаще, чем раз в COOLDOWN ----
const queue = []; let busy = false, last = 0;
async function pump() {
  if (busy || !queue.length) return;
  busy = true;
  await new Promise((r) => setTimeout(r, Math.max(0, last + COOLDOWN - Date.now())));
  const it = queue.shift();
  let raw = it.say || (await askAI(it.user, it.text));
  const m = /^\s*\[(joy|fun|sorrow|angry|neutral)\]\s*/i.exec(raw);
  send({ type: 'say', emotion: m ? m[1].toLowerCase() : (it.emotion || 'neutral'),
         text: raw.replace(/^\s*\[\w+\]\s*/, ''), user: it.user, q: it.text || '' });
  last = Date.now(); busy = false;
  pump();
}
function enqueue(it) { if (queue.length >= 4) queue.shift(); queue.push(it); pump(); }

// ---- TikTok LIVE ----
let live = null;
function start(username) {
  if (live) { try { live.disconnect(); } catch (e) {} }
  live = new TikTokLiveConnection(username);
  const who = (d) => { const u = d.user || d; return u.nickname || u.uniqueId || 'друг'; };
  live.on('chat', (d) => { if ((d.comment || '').length > 1) enqueue({ user: who(d), text: d.comment.slice(0, 200) }); });
  live.on('gift', (d) => {
    if (d.giftType === 1 && !d.repeatEnd) return;
    enqueue({ user: who(d), say: '[joy] Ого, ' + who(d) + ', спасибо за подарок ' + d.giftName + '!', emotion: 'joy' });
  });
  live.on('follow', (d) => enqueue({ user: who(d), say: '[fun] ' + who(d) + ', добро пожаловать, спасибо за подписку!' }));
  live.connect()
    .then(() => send({ type: 'status', text: 'Подключено к @' + username }))
    .catch(() => send({ type: 'status', text: 'Не удалось подключиться. Эфир идёт?' }));
}
wss.on('connection', (ws) => ws.on('message', (m) => {
  try { const d = JSON.parse(m);
    if (d.type === 'connect' && /^[\w.]{1,40}$/.test(d.username)) start(d.username);
    if (d.type === 'test') enqueue({ user: 'Тест', text: d.text || 'Привет!' });
  } catch (e) {}
}));
server.listen(E.PORT || 3000);
