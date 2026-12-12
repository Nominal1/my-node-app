const { pool } = require('./db');
const G = 'ББМО-01-23';

(async () => {
  console.log('=== Создание таблицы ===');
  await pool.query('DROP TABLE IF EXISTS students');
  await pool.query(`CREATE TABLE students (
    id INT PRIMARY KEY AUTO_INCREMENT,
    name VARCHAR(100) NOT NULL,
    group_name VARCHAR(20) NOT NULL,
    course INT NOT NULL,
    grade DECIMAL(3,2),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  console.log('✔ Таблица students создана');

  console.log('=== INSERT ===');
  const [r1] = await pool.query(
    'INSERT INTO students (name, group_name, course, grade) VALUES (?,?,?,?)', ['Иван', G, 2, 4.5]);
  console.log(`✔ Вставлен студент: id=${r1.insertId}, affectedRows=${r1.affectedRows}`);
  const [r2] = await pool.query(
    'INSERT INTO students (name, group_name, course, grade) VALUES (?,?,?,?),(?,?,?,?)',
    ['Мария', G, 2, 3.8, 'Петр', G, 2, 4.2]);
  console.log(`✔ Вставлено студентов: affectedRows=${r2.affectedRows}`);

  console.log('=== SELECT ===');
  let [rows] = await pool.query('SELECT * FROM students');
  console.log('Все студенты:'); rows.forEach(s => console.log(`id=${s.id}, name=${s.name}, group=${s.group_name}, grade=${s.grade}`));
  [rows] = await pool.query('SELECT id,name,grade FROM students WHERE group_name=? ORDER BY grade DESC', [G]);
  console.log(`Группа ${G} (сортировка по grade):`); rows.forEach(s => console.log(`id=${s.id}, name=${s.name}, grade=${s.grade}`));
  [rows] = await pool.query('SELECT id,name FROM students ORDER BY id LIMIT ? OFFSET ?', [2, 1]);
  console.log('LIMIT 2 OFFSET 1:', rows.map(s => s.name).join(', '));

  console.log('=== UPDATE ===');
  let [u] = await pool.query('UPDATE students SET grade=? WHERE id=?', [4.9, 1]);
  console.log(`✔ affectedRows=${u.affectedRows}, changedRows=${u.changedRows}`);
  [u] = await pool.query('UPDATE students SET grade=? WHERE id=?', [4.9, 1]);
  console.log(`✔ Повторное: affectedRows=${u.affectedRows}, changedRows=${u.changedRows}`);

  console.log('=== DELETE ===');
  const [d] = await pool.query('DELETE FROM students WHERE id=?', [1]);
  console.log(`✔ Удалён студент id=1: affectedRows=${d.affectedRows}`);
  const [dg] = await pool.query('DELETE FROM students WHERE group_name=?', ['НЕТ-ТАКОЙ']);
  console.log(`Удаление группы (осторожно!): affectedRows=${dg.affectedRows}`);

  console.log('=== Защита от SQL-инъекции ===');
  const evil = "x' OR '1'='1";
  console.log('Попытка инъекции:', evil);
  const bad = "SELECT * FROM students WHERE name='" + evil + "'";
  const [r3] = await pool.query(bad);
  console.log('✖ Конкатенация:', bad, '→ вернула строк:', r3.length, '(все студенты!)');
  console.log('✖ Так же прошло бы: \'; DROP TABLE students; --');
  const [r4] = await pool.query('SELECT * FROM students WHERE name=?', [evil]);
  console.log('✔ Параметризованный запрос безопасен → строк:', r4.length);

  await pool.end();
})();
