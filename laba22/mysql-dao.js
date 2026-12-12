const { pool } = require('./db');

const SORT = {
  name_asc: 'name ASC', name_desc: 'name DESC',
  grade_asc: 'grade ASC', grade_desc: 'grade DESC',
  date_asc: 'created_at ASC', date_desc: 'created_at DESC'
};

class StudentDAO {
  static validate(d, partial = false) {
    const err = m => { const e = new Error(m); e.code = 'VALIDATION'; throw e; };
    const has = k => !partial || d[k] !== undefined;
    if (has('name') && (typeof d.name !== 'string' || d.name.length < 2 || d.name.length > 100))
      err('name: от 2 до 100 символов');
    if (has('group_name') && !/^ББМО-\d{2}-\d{2}$/.test(d.group_name || ''))
      err('group_name не соответствует формату ББМО-XX-XX');
    if (has('course') && !(Number.isInteger(d.course) && d.course >= 1 && d.course <= 4))
      err('course: целое от 1 до 4');
    if (d.grade != null && !(d.grade >= 0 && d.grade <= 5)) err('grade: от 0 до 5');
  }

  async create(d) {
    StudentDAO.validate(d);
    const [r] = await pool.query(
      'INSERT INTO students (name, group_name, course, grade) VALUES (?,?,?,?)',
      [d.name, d.group_name, d.course, d.grade ?? null]);
    return { id: r.insertId, ...d };
  }

  async findById(id) {
    const [r] = await pool.query('SELECT * FROM students WHERE id=?', [id]);
    return r[0] || null;
  }

  async findAll(o = {}) {
    const limit = o.limit ?? 10, offset = o.offset ?? 0;
    const w = [], p = [];
    if (o.group_name) { w.push('group_name=?'); p.push(o.group_name); }
    if (o.course) { w.push('course=?'); p.push(+o.course); }
    if (o.grade_min != null) { w.push('grade>=?'); p.push(+o.grade_min); }
    if (o.grade_max != null) { w.push('grade<=?'); p.push(+o.grade_max); }
    const where = w.length ? 'WHERE ' + w.join(' AND ') : '';
    const order = SORT[o.sort] || 'id ASC';
    const [[{ total }]] = await pool.query(`SELECT COUNT(*) total FROM students ${where}`, p);
    const [data] = await pool.query(
      `SELECT * FROM students ${where} ORDER BY ${order} LIMIT ? OFFSET ?`, [...p, +limit, +offset]);
    return {
      data,
      pagination: { total, limit: +limit, offset: +offset,
        page: Math.floor(offset / limit) + 1, pages: Math.ceil(total / limit) }
    };
  }

  async update(id, d) {
    StudentDAO.validate(d, true);
    const f = ['name', 'group_name', 'course', 'grade'].filter(k => d[k] !== undefined);
    if (!f.length) return false;
    const [r] = await pool.query(
      `UPDATE students SET ${f.map(k => k + '=?').join(',')} WHERE id=?`, [...f.map(k => d[k]), id]);
    return r.affectedRows > 0;
  }

  async delete(id) {
    const [r] = await pool.query('DELETE FROM students WHERE id=?', [id]);
    return r.affectedRows > 0;
  }

  async search(q) {
    const [r] = await pool.query('SELECT * FROM students WHERE name LIKE ?', [`%${q}%`]);
    return r;
  }

  async getStats() {
    const [[s]] = await pool.query(
      'SELECT COUNT(*) total, ROUND(AVG(grade),2) averageGrade, MIN(grade) minGrade, MAX(grade) maxGrade FROM students');
    const [g] = await pool.query('SELECT group_name k, COUNT(*) c FROM students GROUP BY group_name');
    const [c] = await pool.query('SELECT course k, COUNT(*) c FROM students GROUP BY course');
    return {
      ...s,
      byGroup: Object.fromEntries(g.map(x => [x.k, x.c])),
      byCourse: Object.fromEntries(c.map(x => [x.k, x.c]))
    };
  }
}

module.exports = StudentDAO;

// ---- демо ----
if (require.main === module) (async () => {
  const dao = new StudentDAO();
  console.log('--- Создание с валидацией ---');
  const a = await dao.create({ name: 'Иван Иванов', group_name: 'ББМО-01-23', course: 2, grade: 4.5 });
  console.log(`✔ Создан: id=${a.id}, name=${a.name}`);
  for (const bad of [{ name: 'И', group_name: 'ББМО-01-23', course: 1 },
                     { name: 'Иван', group_name: 'XXX', course: 1 }])
    try { await dao.create(bad); } catch (e) { console.log('✖ Ошибка:', e.message); }
  for (let i = 0; i < 20; i++)
    await dao.create({ name: 'Студент ' + i, group_name: 'ББМО-0' + (i % 3 + 1) + '-23', course: i % 4 + 1, grade: +(2.5 + Math.random() * 2.5).toFixed(2) });

  console.log('--- Пагинация ---');
  const p = await dao.findAll({ limit: 5, offset: 0 });
  console.log(`Всего: ${p.pagination.total}, Страница: ${p.pagination.page}/${p.pagination.pages}`);
  p.data.forEach(s => console.log(`id=${s.id}, name=${s.name}, group=${s.group_name}, grade=${s.grade}`));

  console.log('--- Фильтры ---');
  console.log('Найдено:', (await dao.findAll({ group_name: 'ББМО-01-23', course: 2 })).pagination.total);
  console.log('Найдено:', (await dao.findAll({ grade_min: 4, grade_max: 5 })).pagination.total);

  console.log('--- Поиск ---');
  (await dao.search('Иван')).forEach(s => console.log(`id=${s.id}, name=${s.name}`));

  console.log('--- Статистика ---');
  console.log(await dao.getStats());
  await pool.end();
})();
