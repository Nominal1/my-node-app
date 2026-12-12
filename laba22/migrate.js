const fs = require('fs'), path = require('path');
const { pool } = require('./db');

(async () => {
  await pool.query(`CREATE TABLE IF NOT EXISTS migrations (
    name VARCHAR(100) PRIMARY KEY, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`);
  const dir = path.join(__dirname, 'migrations');
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort();
  const [rows] = await pool.query('SELECT name FROM migrations');
  const done = rows.map(r => r.name).sort();

  if (process.argv[2] === 'down') {
    const last = done.pop();
    if (!last) console.log('Нечего откатывать');
    else {
      await pool.query(fs.readFileSync(path.join(dir, last), 'utf8').split('-- DOWN')[1]);
      await pool.query('DELETE FROM migrations WHERE name=?', [last]);
      console.log('Откат:', last);
    }
  } else {
    let n = 0;
    for (const f of files.filter(f => !done.includes(f))) {
      await pool.query(fs.readFileSync(path.join(dir, f), 'utf8').split('-- DOWN')[0]);
      await pool.query('INSERT INTO migrations (name) VALUES (?)', [f]);
      console.log('Применена:', f); n++;
    }
    console.log('Миграции применены:', n);
  }
  await pool.end();
})();
