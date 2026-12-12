require('dotenv').config();
const mysql = require('mysql2/promise');

const cfg = {
  host: process.env.DB_HOST, port: process.env.DB_PORT,
  user: process.env.DB_USER, password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME
};
const Q = 'SELECT VERSION() v, DATABASE() db, USER() u';

function handle(e) {
  if (e.code === 'ECONNREFUSED') console.log('✖ Сервер недоступен');
  else if (e.code === 'ER_ACCESS_DENIED_ERROR') console.log('✖ Неверный логин/пароль');
  else console.log('✖', e.code, e.message);
}

async function single() {
  console.log('=== Одиночное соединение ===');
  try {
    const c = await mysql.createConnection(cfg);
    console.log('✔ Подключение установлено');
    const [[r]] = await c.query(Q);
    console.log('Версия MySQL:', r.v, '\nТекущая БД:', r.db, '\nПользователь:', r.u);
    await c.end();
    console.log('✖ Соединение закрыто');
  } catch (e) { handle(e); }
}

async function pool() {
  console.log('=== Пул соединений ===');
  try {
    const p = mysql.createPool({ ...cfg, connectionLimit: 10 });
    console.log('✔ Пул создан (лимит: 10)');
    const [[r]] = await p.query(Q);
    console.log('Версия MySQL:', r.v, '\nТекущая БД:', r.db, '\nПользователь:', r.u);
    console.log('Соединений в пуле:', p.pool._allConnections.length);
    console.log('✔ Пул готов к работе');
    await p.end();
  } catch (e) { handle(e); }
}

(async () => { await single(); await pool(); })();
