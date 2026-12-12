const Koa = require('koa');
const Router = require('@koa/router');
const body = require('koa-bodyparser');
const { pool, metrics } = require('./db');
const StudentDAO = require('./mysql-dao');

const app = new Koa();
const r = new Router({ prefix: '/api' });
const dao = new StudentDAO();
const cache = new Map(), cs = { hits: 0, misses: 0 };
const TTL = 60000;

// ошибки → HTTP
app.use(async (ctx, next) => {
  try { await next(); }
  catch (e) {
    const map = { VALIDATION: 400, ER_DUP_ENTRY: 409, ER_NO_REFERENCED_ROW: 400,
                  ER_NO_REFERENCED_ROW_2: 400, ECONNREFUSED: 503 };
    ctx.status = map[e.code] || e.status || 500;
    ctx.body = { error: { code: e.code || 'INTERNAL', message: e.message, status: ctx.status } };
  }
});

app.use(async (ctx, next) => { ctx.db = pool; await next(); });
app.use(body({ jsonLimit: '100kb' }));

// кэш
app.use(async (ctx, next) => {
  if (ctx.method === 'GET' && !/^\/api\/(cache|metrics)/.test(ctx.path)) {
    const hit = cache.get(ctx.url);
    if (hit && hit.exp > Date.now()) { cs.hits++; ctx.body = hit.data; return; }
    cs.misses++;
    await next();
    if (ctx.status === 200) cache.set(ctx.url, { data: ctx.body, exp: Date.now() + TTL });
  } else {
    await next();
    if (ctx.method !== 'GET' && ctx.status < 400) cache.clear();
  }
});

// студенты
r.get('/students', async ctx => { ctx.body = await dao.findAll(ctx.query); });
r.get('/students/stats', async ctx => { ctx.body = await dao.getStats(); });
r.post('/students/batch', async ctx => {
  const items = ctx.request.body;
  if (!Array.isArray(items)) { ctx.status = 400; ctx.body = { error: 'Ожидался массив' }; return; }
  items.forEach(i => StudentDAO.validate(i));
  const c = await ctx.db.getConnection();
  try {
    console.log('[BEGIN TRANSACTION]'); await c.beginTransaction();
    for (const s of items)
      await c.query('INSERT INTO students (name, group_name, course, grade) VALUES (?,?,?,?)',
        [s.name, s.group_name, s.course, s.grade ?? null]);
    await c.commit(); console.log('[COMMIT]');
    ctx.status = 201; ctx.body = { created: items.length, transaction: 'committed' };
  } catch (e) { await c.rollback(); console.log('[ROLLBACK]'); throw e; }
  finally { c.release(); }
});
r.get('/students/:id', async ctx => {
  const s = await dao.findById(ctx.params.id);
  if (!s) { ctx.status = 404; ctx.body = { error: 'Не найден' }; } else ctx.body = s;
});
r.post('/students', async ctx => { ctx.status = 201; ctx.body = await dao.create(ctx.request.body); });
r.put('/students/:id', async ctx => {
  const ok = await dao.update(ctx.params.id, ctx.request.body);
  if (!ok) { ctx.status = 404; ctx.body = { error: 'Не найден' }; } else ctx.body = { updated: true };
});
r.delete('/students/:id', async ctx => {
  const ok = await dao.delete(ctx.params.id);
  if (!ok) { ctx.status = 404; ctx.body = { error: 'Не найден' }; } else ctx.body = { deleted: true };
});

// группы
r.get('/groups', async ctx => { [ctx.body] = await ctx.db.query('SELECT * FROM `groups`'); });
r.post('/groups', async ctx => {
  const name = ctx.request.body.name;
  if (!/^ББМО-\d{2}-\d{2}$/.test(name || '')) { ctx.status = 400; ctx.body = { error: 'Формат ББМО-XX-XX' }; return; }
  const [x] = await ctx.db.query('INSERT INTO `groups` (name) VALUES (?)', [name]);
  ctx.status = 201; ctx.body = { id: x.insertId, name };
});
r.get('/groups/:id/students', async ctx => {
  const [[g]] = await ctx.db.query('SELECT name FROM `groups` WHERE id=?', [ctx.params.id]);
  if (!g) { ctx.status = 404; ctx.body = { error: 'Группа не найдена' }; return; }
  ctx.body = await dao.findAll({ ...ctx.query, group_name: g.name });
});

// кэш и метрики
r.get('/cache/stats', ctx => {
  ctx.body = { size: cache.size, ...cs, hitRate: +(cs.hits / ((cs.hits + cs.misses) || 1)).toFixed(2) };
});
r.get('/metrics', ctx => {
  ctx.body = {
    queries: metrics.queries,
    avgTime: +(metrics.totalMs / (metrics.queries || 1)).toFixed(2),
    errors: metrics.errors,
    cacheHitRate: +(cs.hits / ((cs.hits + cs.misses) || 1)).toFixed(2)
  };
});

app.use(r.routes());
app.listen(3000, () => {
  console.log('[INFO] Пул MySQL создан (лимит: 10)');
  console.log('[INFO] Koa-сервер запущен на порту 3000');
  console.log('[INFO] Группа: ББМО-01-23');
});
