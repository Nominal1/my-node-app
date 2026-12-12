require('dotenv').config();
const crypto = require('crypto');
const Koa = require('koa'), Router = require('@koa/router'), body = require('koa-bodyparser');
const cors = require('@koa/cors'), helmet = require('helmet'), Joi = require('joi');
const jwt = require('jsonwebtoken'), bcrypt = require('bcryptjs');
const { MongoClient, ObjectId } = require('mongodb');
const { koaSwagger } = require('koa2-swagger-ui');
const { WebSocketServer } = require('ws');
const bus = new (require('events'))();

const G = 'ББМО-01-23';
let db, client, mem;
const users = () => db.collection('users');
const oid = id => (ObjectId.isValid(id) ? new ObjectId(id) : null);
class E extends Error { constructor(s, m, d) { super(m); this.status = s; this.details = d; } }

async function connect() {
  let uri = process.env.MONGO_URL;
  if (!uri) {
    const { MongoMemoryServer } = require('mongodb-memory-server');
    mem = await MongoMemoryServer.create(process.env.NODE_ENV === 'test' ? {} : { instance: { port: 27018 } });
    uri = mem.getUri();
  }
  client = await MongoClient.connect(uri);
  db = client.db(process.env.DB_NAME || 'bbmo_01_23');
  await users().createIndex({ email: 1 }, { unique: true });
  await users().createIndex({ name: 'text', email: 'text' }, { default_language: 'none' });
  console.log('[INFO] MongoDB подключена');
}
const close = async () => { await client?.close(); await mem?.stop(); };

// ---- валидация (Joi) ----
const grp = Joi.string().pattern(/^ББМО-\d{2}-\d{2}$/);
const user = Joi.object({
  name: Joi.string().min(2).max(100).required(), email: Joi.string().email().required(),
  group_name: grp.required(), age: Joi.number().integer().min(16).max(100),
  course: Joi.number().integer().min(1).max(4), password: Joi.string().min(6).max(72)
});
const S = {
  user,
  reg: user.keys({ password: Joi.string().min(6).max(72).required(), group_name: grp.default(G) }),
  upd: user.fork(['name', 'email', 'group_name'], s => s.optional()).min(1),
  login: Joi.object({ email: Joi.string().required(), password: Joi.string().required() }),
  rt: Joi.object({ refreshToken: Joi.string().required() }),
  q: Joi.object({
    page: Joi.number().integer().positive().default(1),
    limit: Joi.number().integer().positive().max(100).default(10),
    sort: Joi.string().valid(...['name', 'age', 'created_at', 'course'].flatMap(f => [f, '-' + f])),
    group_name: grp, course: Joi.number().integer().min(1).max(4),
    age_min: Joi.number().integer(), age_max: Joi.number().integer(), search: Joi.string().max(100)
  }),
  search: Joi.object({ q: Joi.string().min(1).max(100).required() })
};
const v = (s, k = 'body') => async (c, n) => {
  const { value, error } = s.validate(k === 'body' ? c.request.body : c.query, { abortEarly: false, stripUnknown: true });
  if (error) throw new E(400, 'Validation failed', error.details.map(d => ({ field: d.path.join('.'), message: d.message })));
  c.state.v = value; await n();
};

// ---- auth ----
const auth = async (c, n) => {
  const h = c.get('Authorization');
  if (!h.startsWith('Bearer ')) throw new E(401, 'Unauthorized');
  try { c.user = jwt.verify(h.slice(7), process.env.JWT_SECRET, { algorithms: ['HS256'] }); }
  catch (e) { throw new E(401, e.name === 'TokenExpiredError' ? 'Token expired, refresh it' : 'Invalid token'); }
  await n();
};
const role = r => async (c, n) => { if (c.user.role !== r) throw new E(403, `Forbidden: ${r} role required`); await n(); };
const own = async (c, n) => { if (c.user.role !== 'admin' && c.user.userId !== c.params.id) throw new E(403, 'Forbidden'); await n(); };
const issue = async u => {
  const p = { userId: String(u._id), email: u.email, role: u.role };
  const t = {
    accessToken: jwt.sign(p, process.env.JWT_SECRET, { expiresIn: '15m' }),
    refreshToken: jwt.sign({ ...p, j: crypto.randomUUID() }, process.env.JWT_REFRESH_SECRET, { expiresIn: '7d' }),
    expiresIn: 900
  };
  await db.collection('rt').insertOne({ token: t.refreshToken });
  return t;
};

// ---- создание пользователя (сервисная логика) ----
async function create(d, r = 'user') {
  console.log(`[SERVICE] Создание: ${d.email}`);
  if (d.password) d.password = await bcrypt.hash(d.password, 10);
  const doc = { ...d, role: r, created_at: new Date(), deleted_at: null };
  try { await users().insertOne(doc); }
  catch (e) { if (e.code === 11000) throw new E(409, 'Email already exists'); throw e; }
  delete doc.password;
  bus.emit('user.created', doc);
  return doc;
}

// ---- список с пагинацией/фильтрами/сортировкой ----
const list = async c => {
  const q = c.state.v, f = { deleted_at: null };
  if (q.group_name) f.group_name = q.group_name;
  if (q.course) f.course = q.course;
  if (q.age_min != null || q.age_max != null)
    f.age = { ...(q.age_min != null && { $gte: q.age_min }), ...(q.age_max != null && { $lte: q.age_max }) };
  if (q.search) f.$text = { $search: q.search };
  const s = q.sort ? { [q.sort.replace('-', '')]: q.sort[0] === '-' ? -1 : 1 } : { created_at: -1 };
  const [data, total] = await Promise.all([
    users().find(f, { projection: { password: 0 } }).sort(s).skip((q.page - 1) * q.limit).limit(q.limit).toArray(),
    users().countDocuments(f)
  ]);
  c.body = { data, pagination: { total, page: q.page, limit: q.limit, pages: Math.ceil(total / q.limit) } };
};

// ---- роутер ----
const r = new Router({ prefix: '/api' });
const nf = () => new E(404, 'User not found');

r.post('/auth/register', v(S.reg), async c => {
  const d = c.state.v;
  const u = await create(d, d.email === process.env.ADMIN_EMAIL ? 'admin' : 'user');
  c.status = 201; c.body = { data: { userId: u._id, email: u.email }, ...(await issue(u)) };
});
r.post('/auth/login', v(S.login), async c => {
  const { email, password } = c.state.v;
  const u = await users().findOne({ email, deleted_at: null });
  const ok = u && u.password && await bcrypt.compare(password, u.password);
  console.log(`[AUTH] ${ok ? 'вход' : 'НЕУДАЧНЫЙ вход'}: ${email} ip=${c.ip}`);
  if (!ok) throw new E(401, 'Invalid credentials');
  c.body = await issue(u);
});
r.post('/auth/refresh', v(S.rt), async c => {
  const t = c.state.v.refreshToken; let p;
  try { p = jwt.verify(t, process.env.JWT_REFRESH_SECRET); } catch { throw new E(401, 'Invalid refresh token'); }
  const { deletedCount } = await db.collection('rt').deleteOne({ token: t });
  if (!deletedCount) throw new E(401, 'Invalid refresh token');
  c.body = await issue({ _id: p.userId, email: p.email, role: p.role });
});
r.post('/auth/logout', v(S.rt), async c => {
  await db.collection('rt').deleteOne({ token: c.state.v.refreshToken }); c.body = { data: { loggedOut: true } };
});

r.get('/users', v(S.q, 'query'), list);
r.get('/admin/users', auth, role('admin'), v(S.q, 'query'), list);
r.get('/users/search', v(S.search, 'query'), async c => {
  const d = await users().find({ deleted_at: null, $text: { $search: c.state.v.q } },
    { projection: { password: 0, score: { $meta: 'textScore' } } }).sort({ score: { $meta: 'textScore' } }).toArray();
  c.body = { found: d.length, data: d };
});
r.get('/users/stats', async c => {
  const [x] = await users().aggregate([{ $match: { deleted_at: null } }, { $facet: {
    total: [{ $count: 'n' }], age: [{ $group: { _id: null, a: { $avg: '$age' } } }],
    byGroup: [{ $group: { _id: '$group_name', n: { $sum: 1 } } }],
    byCourse: [{ $match: { course: { $ne: null } } }, { $group: { _id: '$course', n: { $sum: 1 } } }]
  } }]).toArray();
  const o = a => Object.fromEntries(a.map(i => [i._id, i.n]));
  c.body = { total: x.total[0]?.n ?? 0, averageAge: x.age[0]?.a != null ? +x.age[0].a.toFixed(1) : null,
    byGroup: o(x.byGroup), byCourse: o(x.byCourse) };
});
r.get('/users/export', async c => {
  const d = await users().find({ deleted_at: null }, { projection: { password: 0 } }).toArray();
  const cols = ['_id', 'name', 'email', 'group_name', 'course', 'age', 'role'];
  const e = x => `"${String(x ?? '').replace(/"/g, '""')}"`;
  c.attachment('users.csv');
  c.body = '\uFEFF' + [cols.join(','), ...d.map(u => cols.map(k => e(u[k])).join(','))].join('\n');
});
r.get('/users/:id', async c => {
  const _id = oid(c.params.id);
  const u = _id && await users().findOne({ _id, deleted_at: null }, { projection: { password: 0 } });
  if (!u) throw nf();
  c.body = { data: u };
});
r.post('/users', auth, v(S.user), async c => { c.status = 201; c.body = { data: await create(c.state.v) }; });
r.put('/users/:id', auth, own, v(S.upd), async c => {
  const _id = oid(c.params.id), d = c.state.v;
  if (d.password) d.password = await bcrypt.hash(d.password, 10);
  let u;
  try { u = _id && await users().findOneAndUpdate({ _id, deleted_at: null }, { $set: d },
    { returnDocument: 'after', projection: { password: 0 } }); }
  catch (e) { if (e.code === 11000) throw new E(409, 'Email already exists'); throw e; }
  if (!u) throw nf();
  c.body = { data: u };
});
r.delete('/users/:id', auth, own, async c => { // soft delete
  const _id = oid(c.params.id);
  const x = _id && await users().updateOne({ _id, deleted_at: null }, { $set: { deleted_at: new Date() } });
  if (!x || !x.modifiedCount) throw nf();
  c.body = { data: { deleted: true } };
});

// ---- приложение ----
function createApp() {
  const app = new Koa(), hm = helmet({ contentSecurityPolicy: false });
  const origins = (process.env.CORS_ORIGINS || '').split(','), hits = new Map(), metrics = {};
  const spec = { openapi: '3.0.0', info: { title: 'Users API', version: '1.0.0' }, paths: {
    '/api/users': { get: { summary: 'Список', responses: { 200: { description: 'OK' } } },
      post: { summary: 'Создать (JWT)', responses: { 201: { description: 'OK' }, 401: { description: 'Нет токена' } } } },
    '/api/auth/login': { post: { summary: 'Вход', responses: { 200: { description: 'JWT' } } } },
    '/api/users/stats': { get: { summary: 'Статистика', responses: { 200: { description: 'OK' } } } } } };

  app.use(async (c, n) => { // логгер + X-Group + метрики
    c.set('X-Group', Buffer.from(G).toString('latin1'));
    const t = Date.now();
    try { await n(); } finally {
      console.log(`[${new Date().toISOString()}] [${G}] ${c.method} ${c.originalUrl} ${c.status} (${Date.now() - t}ms)`);
      const k = `method="${c.method}",status="${c.status}"`; metrics[k] = (metrics[k] || 0) + 1;
    }
  });
  app.use(async (c, n) => { // ошибки
    try { await n(); if (c.status === 404 && c.body == null) throw new E(404, 'Not found'); }
    catch (e) {
      const s = e.status || 500; if (s >= 500) console.error(e);
      c.status = s; c.body = { error: s >= 500 ? 'Internal server error' : e.message, status: s, ...(e.details && { details: e.details }) };
    }
  });
  app.use(async (c, n) => { // rate limit
    const max = +process.env.RATE_LIMIT || 100, now = Date.now();
    let h = hits.get(c.ip); if (!h || h.reset < now) { h = { n: 0, reset: now + 60000 }; hits.set(c.ip, h); }
    if (++h.n > max) throw new E(429, 'Too many requests');
    await n();
  });
  app.use(async (c, n) => { await new Promise((ok, no) => hm(c.req, c.res, e => (e ? no(e) : ok()))); await n(); });
  app.use(cors({ origin: c => (origins.includes(c.get('Origin')) ? c.get('Origin') : '') }));
  app.use(koaSwagger({ routePrefix: '/api-docs', swaggerOptions: { spec } }));
  app.use(body({ enableTypes: ['json'], jsonLimit: '100kb' }));

  const sys = new Router();
  sys.get('/health', async c => { await db.command({ ping: 1 }); c.body = { status: 'ok', uptime: Math.round(process.uptime()), db: 'connected' }; });
  sys.get('/metrics', c => {
    c.type = 'text/plain';
    c.body = '# TYPE http_requests_total counter\n' +
      Object.entries(metrics).map(([k, n]) => `http_requests_total{${k}} ${n}`).join('\n') + '\n';
  });
  app.use(sys.routes()); app.use(r.routes());
  return app;
}

if (require.main === module) (async () => {
  await connect();
  const port = process.env.PORT || 3000;
  const server = createApp().listen(port, () => {
    console.log(`[INFO] Koa-сервер на порту ${port}\n[INFO] Группа: ${G}\n[INFO] Swagger: http://localhost:${port}/api-docs`);
  });
  const wss = new WebSocketServer({ server });
  bus.on('user.created', u => wss.clients.forEach(c => c.readyState === 1 &&
    c.send(JSON.stringify({ event: 'user.created', name: u.name, email: u.email }))));
})();

module.exports = { createApp, connect, close };
