// 결과 모음 동기화 API (Cloudflare Pages Functions + KV)
//   GET /api/history/<코드>  → 저장된 기록
//   PUT /api/history/<코드>  → 보낸 기록과 서버 기록을 합쳐 저장하고, 합친 결과를 돌려줌
// KV 바인딩 이름: ICHING_KV

const CODE_RE = /^[a-z0-9가-힣]{2,20}$/;
const MAX_ITEMS = 2000;
const MAX_BODY = 400000;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

function readCode(params) {
  let c = String(params.code || '');
  try { c = decodeURIComponent(c); } catch (e) {}
  c = c.toLowerCase();
  return CODE_RE.test(c) ? c : null;
}

// 형식이 맞는 기록만 남김
function clean(doc) {
  const clearedAt = Number(doc && doc.clearedAt) || 0;
  const items = Array.isArray(doc && doc.items) ? doc.items : [];
  const out = [];
  for (const r of items) {
    if (!r || typeof r !== 'object') continue;
    const id = Number(r.id), t = Number(r.t);
    if (!Number.isFinite(id) || !Number.isFinite(t)) continue;
    if (!Array.isArray(r.lines) || r.lines.length !== 6) continue;
    if (!Array.isArray(r.chg) || r.chg.length !== 6) continue;
    out.push({
      id, t,
      q: String(r.q || '').slice(0, 100),
      lines: r.lines.map(v => (v ? 1 : 0)),
      chg: r.chg.map(Boolean),
    });
  }
  return { clearedAt, items: out };
}

// 두 기록을 합침: 같은 id는 하나로, '전체 지우기' 시각 이전 것은 버림
function merge(a, b) {
  const clearedAt = Math.max(a.clearedAt, b.clearedAt);
  const byId = new Map();
  for (const r of [...a.items, ...b.items]) if (r.t > clearedAt) byId.set(r.id, r);
  const items = [...byId.values()].sort((x, y) => x.t - y.t).slice(-MAX_ITEMS);
  return { clearedAt, items };
}

export async function onRequestGet({ params, env }) {
  const code = readCode(params);
  if (!code) return json({ error: 'bad code' }, 400);
  const stored = await env.ICHING_KV.get('h:' + code, 'json');
  return json(clean(stored || {}));
}

export async function onRequestPut({ params, env, request }) {
  const code = readCode(params);
  if (!code) return json({ error: 'bad code' }, 400);
  const text = await request.text();
  if (text.length > MAX_BODY) return json({ error: 'too large' }, 413);
  let incoming;
  try { incoming = clean(JSON.parse(text)); } catch (e) { return json({ error: 'bad json' }, 400); }

  const key = 'h:' + code;
  const before = clean((await env.ICHING_KV.get(key, 'json')) || {});
  const merged = merge(before, incoming);
  // 바뀐 게 있을 때만 쓰기 (KV 무료 쓰기 한도 아끼기)
  if (JSON.stringify(merged) !== JSON.stringify(before)) {
    await env.ICHING_KV.put(key, JSON.stringify(merged));
  }
  return json(merged);
}
