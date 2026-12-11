require('dotenv').config();
const { MongoClient } = require('mongodb');

const uri = process.env.MONGO_URI || 'mongodb://localhost:27017/bbmo_01_23?replicaSet=rs0&directConnection=true';
const dbName = process.env.DB_NAME || 'bbmo_01_23';

async function runAdvanced() {
    const client = new MongoClient(uri);

    try {
        await client.connect();
        const db = client.db(dbName);
        const students = db.collection('students');
        const groups = db.collection('groups');

        // Очистка и удаление старых индексов
        await students.deleteMany({});
        await groups.deleteMany({});
        await students.dropIndexes().catch(() => {});

        // Подготовка справочника групп для $lookup
        await groups.insertMany([
            { name: 'ББМО-01-23', curator: 'Иванов И.И.' },
            { name: 'ББМО-02-23', curator: 'Петров П.П.' },
            { name: 'ББМО-03-23', curator: 'Сидоров С.С.' }
        ]);

        // Генерация 100 000 документов (оптимально для быстрого теста индексов и памяти)
        console.log('Генерация 100 000 документов...');
        const groupList = ['ББМО-01-23', 'ББМО-02-23', 'ББМО-03-23'];
        const names = ['Иван Иванов', 'Мария Смирнова', 'Петр Кузнецов', 'Анна Соколова', 'Иван Петров'];
        const batch = [];

        for (let i = 0; i < 100000; i++) {
            batch.push({
                name: names[i % names.length],
                email: `student_${i}@university.ru`,
                group_name: groupList[i % groupList.length],
                course: (i % 4) + 1,
                grade: Number((2.5 + (i % 26) * 0.1).toFixed(2)),
                created_at: new Date()
            });
        }
        await students.insertMany(batch);

        // 1. КУРСОРЫ И ПОТОКОВАЯ ОБРАБОТКА
        console.log('\n=== Курсоры ===');
        const startMem = process.memoryUsage().heapUsed / 1024 / 1024;
        const startTime = Date.now();

        const cursor = students.find({}).batchSize(1000);
        let count = 0;
        for await (const doc of cursor) {
            count++;
        }
        await cursor.close();

        const endMem = process.memoryUsage().heapUsed / 1024 / 1024;
        console.log(`Итерация через for await: получено ${count} документов за ${((Date.now() - startTime) / 1000).toFixed(2)} сек`);
        console.log(`Прирост памяти (потоково): ${(endMem - startMem).toFixed(2)} МБ`);

        const beforeArrayMem = process.memoryUsage().heapUsed / 1024 / 1024;
        const allDocs = await students.find({}).toArray();
        const afterArrayMem = process.memoryUsage().heapUsed / 1024 / 1024;
        console.log(`Через toArray(): загружено ${allDocs.length} документов, расход памяти: ${(afterArrayMem - beforeArrayMem).toFixed(2)} МБ (опасно на 1М+ записей)`);

        // 2. АГРЕГАЦИИ
        console.log('\n=== Агрегации ===');
        const avgByGroup = await students.aggregate([
            { $group: { _id: '$group_name', avgGrade: { $avg: '$grade' } } },
            { $sort: { _id: 1 } }
        ]).toArray();
        console.log('Средний балл по группам:');
        avgByGroup.forEach(g => console.log(`  ${g._id}: ${g.avgGrade.toFixed(2)}`));

        const countByCourse = await students.aggregate([
            { $group: { _id: '$course', total: { $sum: 1 } } },
            { $sort: { _id: 1 } }
        ]).toArray();
        console.log('Количество по курсам:', countByCourse.map(c => `${c._id} курс: ${c.total}`).join(', '));

        const topStudents = await students.aggregate([
            { $sort: { grade: -1 } },
            { $limit: 3 },
            { $project: { _id: 0, name: 1, group_name: 1, grade: 1 } }
        ]).toArray();
        console.log('Топ-3 студента:', topStudents);

        const joined = await students.aggregate([
            { $group: { _id: '$group_name', studentsCount: { $sum: 1 } } },
            {
                $lookup: {
                    from: 'groups',
                    localField: '_id',
                    foreignField: 'name',
                    as: 'group_info'
                }
            },
            { $unwind: '$group_info' },
            { $project: { _id: 0, group_name: '$_id', studentsCount: 1, curator: '$group_info.curator' } }
        ]).toArray();
        console.log('$lookup (JOIN с groups):', joined);

        // 3. ИНДЕКСЫ И EXPLAIN
        console.log('\n=== Индексы ===');
        const explainNoIndex = await students.find({ group_name: 'ББМО-01-23', grade: { $gte: 4.5 } }).explain('executionStats');
        console.log('explain() без индекса:', {
            executionTimeMillis: explainNoIndex.executionStats.executionTimeMillis,
            totalDocsExamined: explainNoIndex.executionStats.totalDocsExamined
        });

        await students.createIndex({ group_name: 1 });
        await students.createIndex({ group_name: 1, grade: -1 });
        await students.createIndex({ email: 1 }, { unique: true });
        console.log('✔ Созданы индексы: group_name_1, group_name_1_grade_-1, email_1 (unique)');

        const explainWithIndex = await students.find({ group_name: 'ББМО-01-23', grade: { $gte: 4.5 } }).explain('executionStats');
        console.log('explain() с индексом:', {
            executionTimeMillis: explainWithIndex.executionStats.executionTimeMillis,
            totalDocsExamined: explainWithIndex.executionStats.totalDocsExamined
        });

        // 4. ТЕКСТОВЫЙ ПОИСК
        console.log('\n=== Текстовый поиск ===');
        await students.createIndex({ name: 'text' });
        const searchRes = await students.find(
            { $text: { $search: 'Иван' } },
            { projection: { score: { $meta: 'textScore' }, name: 1, group_name: 1, _id: 0 } }
        )
            .sort({ score: { $meta: 'textScore' } })
            .limit(3)
            .toArray();

        console.log('Топ-3 по релевантности на запрос "Иван":', searchRes);

    } finally {
        await client.close();
    }
}

runAdvanced();
