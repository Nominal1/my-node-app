require('dotenv').config();
const mysql = require('mysql2/promise');

const cfg = {
  host: process.env.DB_HOST, port: process.env.DB_PORT,
  user: process.env.DB_USER, password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME
};
const show = e => console.log(`[${e.code}] ${e.message}`);
let pool;

function createPool() {
  pool = mysql.createPool({ ...cfg, connectionLimit: 10 });
  pool.on('connection', c => c.on('error', e => {
    console.log('[POOL ERROR]', e.code);
    if (e.code === 'PROTOCOL_CONNECTION_LOST') { console.log('[POOL] Пересоздание пула...'); createPool(); }
  }));
}

async function errors() {
  console.log('=== Демонстрация ошибок ===');
  try { await mysql.createConnection({ ...cfg, port: 9999 }); } catch (e) { show(e); }
  try { await mysql.createConnection({ ...cfg, password: 'wrong' }); } catch (e) { show(e); }
  try { await pool.query('SELECT * FRM students'); } catch (e) { show(e); }
  await pool.query('DROP TABLE IF EXISTS t');
  await pool.query('CREATE TABLE t (id INT PRIMARY KEY, name VARCHAR(10) NOT NULL)');
  await pool.query('INSERT INTO t VALUES (1,"a")');
  try { await pool.query('INSERT INTO t VALUES (1,"b")'); } catch (e) { show(e); }
  try { await pool.query('INSERT INTO t VALUES (2,NULL)'); } catch (e) { show(e); }
}

async function poolErrors() {
  console.log('=== Обработка ошибок пула ===');
  const c = await pool.getConnection();
  c.connection.emit('error', Object.assign(new Error('lost'), { code: 'PROTOCOL_CONNECTION_LOST' }));
  c.release();
}

async function stream() {
  console.log('=== Потоковый запрос ===');
  await pool.query('DROP TABLE IF EXISTS big_data');
  await pool.query('CREATE TABLE big_data (id INT AUTO_INCREMENT PRIMARY KEY, val VARCHAR(100))');
  for (let i = 0; i < 10; i++) {
    const rows = Array.from({ length: 10000 }, (_, k) => ['row ' + (i * 10000 + k)]);
    await pool.query('INSERT INTO big_data (val) VALUES ?', [rows]);
  }
  const total = 100000;
  let n = 0, peak = 0; const t = Date.now();
  await new Promise((res, rej) => {
    pool.pool.query('SELECT * FROM big_data').stream()
      .on('data', () => {
        n++; peak = Math.max(peak, process.memoryUsage().heapUsed);
        if (n % 10000 === 0) console.log(`[STREAM] Получено: ${n} (${n / total * 100}%)`);
      })
      .on('end', res).on('error', rej);
  });
  console.log(`✔ Обработано за ${((Date.now() - t) / 1000).toFixed(1)} сек`);
  console.log('Пик памяти:', (peak / 1048576).toFixed(0), 'МБ');

  console.log('Сравнение: SELECT целиком');
  global.gc && global.gc();
  const before = process.memoryUsage().heapUsed;
  const [all] = await pool.query('SELECT * FROM big_data');
  console.log('Строк:', all.length, '| Память +', ((process.memoryUsage().heapUsed - before) / 1048576).toFixed(0), 'МБ');
}

async function transaction() {
  console.log('=== Транзакция ===');
  const c = await pool.getConnection();
  try {
    await c.beginTransaction(); console.log('Начало транзакции');
    await c.query('INSERT INTO t VALUES (10,"x")'); console.log('✔ INSERT 1 выполнен');
    await c.query('INSERT INTO t VALUES (11,"y")'); console.log('✔ INSERT 2 выполнен');
    await c.query('INSERT INTO t VALUES (1,"dup")'); console.log('✔ INSERT 3 выполнен');
    await c.commit(); console.log('Commit выполнен');
  } catch (e) {
    console.log('✖ INSERT 3 не выполнен (' + e.code + ')');
    await c.rollback(); console.log('Rollback выполнен');
  } finally { c.release(); console.log('Соединение возвращено в пул'); }
}

(async () => {
  createPool();
  await errors(); await poolErrors(); await stream(); await transaction();
  await pool.end();
})();
