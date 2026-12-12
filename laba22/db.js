require('dotenv').config();
const mysql = require('mysql2/promise');

const pool = mysql.createPool({
  host: process.env.DB_HOST, port: process.env.DB_PORT,
  user: process.env.DB_USER, password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME, connectionLimit: 10, charset: 'utf8mb4'
});

const metrics = { queries: 0, errors: 0, totalMs: 0 };
const orig = pool.query.bind(pool);
pool.query = async (sql, params) => {
  const t = Date.now(); metrics.queries++;
  try { return await orig(sql, params); }
  catch (e) { metrics.errors++; throw e; }
  finally {
    const ms = Date.now() - t; metrics.totalMs += ms;
    console.log(`[${new Date().toISOString()}] [ББМО-01-23] ${sql.replace(/\s+/g, ' ').slice(0, 80)} (${ms}ms)`);
  }
};

module.exports = { pool, metrics };
