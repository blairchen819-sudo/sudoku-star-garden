const [mod, port] = Deno.args;
const { publicGame } = await import(mod);
const { requireThat } = await import(new URL('events.js', mod).href);
const id = 'known-synthetic-profile';
const users = { 'parent.one.jwt': 'parent-1', 'parent.two.jwt': 'parent-2' };
const seen = [];
const sql = { get: async (q, ...a) => {
  if (q.includes('public_parent_accounts')) return { family_id: a[0] === 'parent-1' ? 'fam-1' : 'fam-2' };
  if (q.includes('parent_play_enabled')) return a[0] === 'fam-1' && a[1] === id ? { enabled: true, epoch: 0 } : undefined;
  if (q.includes('issue_parent_play')) return { epoch: 0, expires_at: '2026-12-06T10:00:00.000Z', consent: 0 };
  return { 1: 1 };
} };
const handle = publicGame({ allowedOrigin: 'http://127.0.0.1:' + (Number(port) + 1),
  identity: async t => { requireThat(users[t], 'unauthenticated', 401); return users[t]; },
  usingParentStore: (c, w) => w({ policy: { accountSync: true, collectionEnabled: false } }, sql),
  usingStore: (c, w) => w({ auth: async () => ({ account: true, token_hash: 'h', profile_id: id, family_id: 'fam-1', epoch: 0 }),
    attach: async () => ({ collect: false }) }, sql) });
Deno.serve({ port: Number(port), hostname: '127.0.0.1', onListen() { console.log('ready'); } }, async req => {
  if (req.method === 'POST') seen.push({ path: new URL(req.url).pathname, bodyStream: req.body !== null,
    contentType: req.headers.get('content-type'), contentLength: req.headers.get('content-length') });
  if (new URL(req.url).pathname === '/seen') return Response.json(seen, { headers: { 'Access-Control-Allow-Origin': '*' } });
  return handle(req);
});
