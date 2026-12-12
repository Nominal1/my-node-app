process.env.MONGO_URL = '';
process.env.JWT_SECRET = 'a'; process.env.JWT_REFRESH_SECRET = 'b';
process.env.ADMIN_EMAIL = 'admin@example.com'; process.env.RATE_LIMIT = '1000';
jest.setTimeout(120000);
const request = require('supertest');
const { createApp, connect, close } = require('./app');

let api, tok, adm;
const reg = (n, e) => api.post('/api/auth/register').send({ name: n, email: e, password: 'secret123' });
beforeAll(async () => { await connect(); api = request(createApp().callback()); });
afterAll(close);

test('регистрация, дубликат 409', async () => {
  const r = await reg('Иван', 'ivan@example.com');
  expect(r.status).toBe(201); tok = r.body.accessToken;
  expect((await reg('Иван', 'ivan@example.com')).status).toBe(409);
  adm = (await reg('Админ', 'admin@example.com')).body.accessToken;
});
test('вход: неверный пароль 401, NoSQL-инъекция 400', async () => {
  expect((await api.post('/api/auth/login').send({ email: 'ivan@example.com', password: 'x' })).status).toBe(401);
  expect((await api.post('/api/auth/login').send({ email: { $ne: null }, password: 'x' })).status).toBe(400);
});
test('создание: 401 / 400 / 201', async () => {
  const b = { name: 'Пётр', email: 'petr@example.com', group_name: 'ББМО-01-23', age: 20, course: 2 };
  expect((await api.post('/api/users').send(b)).status).toBe(401);
  expect((await api.post('/api/users').set('Authorization', 'Bearer ' + tok).send({ name: 'П', email: 'x' })).status).toBe(400);
  expect((await api.post('/api/users').set('Authorization', 'Bearer ' + tok).send(b)).status).toBe(201);
});
test('список, X-Group, валидация query, поиск, статистика', async () => {
  const r = await api.get('/api/users?limit=1&sort=-name');
  expect(r.body.pagination.limit).toBe(1);
  expect(r.headers['x-group']).toBeDefined();
  expect((await api.get('/api/users?page=0')).status).toBe(400);
  expect((await api.get('/api/users/search?q=Пётр')).body.found).toBe(1);
  expect((await api.get('/api/users/stats')).body.total).toBe(3);
});
test('404, 403, admin 200', async () => {
  expect((await api.get('/api/users/999')).status).toBe(404);
  expect((await api.get('/api/admin/users').set('Authorization', 'Bearer ' + tok)).status).toBe(403);
  expect((await api.get('/api/admin/users').set('Authorization', 'Bearer ' + adm)).status).toBe(200);
});
test('health и metrics', async () => {
  expect((await api.get('/health')).body.status).toBe('ok');
  expect((await api.get('/metrics')).text).toContain('http_requests_total');
});
