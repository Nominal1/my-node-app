require('dotenv').config();
const { MongoClient, ReadPreference } = require('mongodb');

const uri = process.env.MONGO_URI || 'mongodb://localhost:27017/bbmo_01_23?replicaSet=rs0&directConnection=true';
const dbName = process.env.DB_NAME || 'bbmo_01_23';

async function runTransactionsAndStreams() {
    const client = new MongoClient(uri);

    try {
        await client.connect();
        const db = client.db(dbName);
        const students = db.collection('students');

        await students.deleteMany({});
        await students.dropIndexes().catch(() => {});
        await students.createIndex({ email: 1 }, { unique: true });

        // 1. ПРОВЕРКА РЕПЛИКА-СЕТА
        console.log('=== Реплика-сет ===');
        const status = await db.admin().command({ replSetGetStatus: 1 });
        console.log(`✔ Реплика-сет: ${status.set}`);
        console.log(`✔ Primary: ${status.members[0].name} (${status.members[0].stateStr})`);

        // 2. УСПЕШНАЯ ТРАНЗАКЦИЯ
        console.log('\n=== Транзакция (успех) ===');
        const session1 = client.startSession();
        try {
            session1.startTransaction();
            console.log('[BEGIN] Транзакция начата');

            const res1 = await students.insertOne(
                { name: 'Иван', email: 'ivan@test.ru', group_name: 'ББМО-01-23', grade: 4.2 },
                { session: session1 }
            );
            console.log('[INSERT] Студент 1: Иван');

            await students.insertOne(
                { name: 'Мария', email: 'maria@test.ru', group_name: 'ББМО-01-23', grade: 4.5 },
                { session: session1 }
            );
            console.log('[INSERT] Студент 2: Мария');

            await students.updateOne(
                { _id: res1.insertedId },
                { $set: { grade: 4.8 } },
                { session: session1 }
            );
            console.log('[UPDATE] Студент 1: grade=4.8');

            await session1.commitTransaction();
            console.log('[COMMIT] Транзакция зафиксирована ✔');
        } catch (err) {
            await session1.abortTransaction();
            console.error('[ABORT] Ошибка:', err.message);
        } finally {
            await session1.endSession();
        }

        // 3. ОТКАТ ТРАНЗАКЦИИ ПРИ ОШИБКЕ (ДУБЛИКАТ EMAIL)
        console.log('\n=== Транзакция (откат) ===');
        const session2 = client.startSession();
        try {
            session2.startTransaction();
            console.log('[BEGIN] Транзакция начата');

            await students.insertOne(
                { name: 'Петр', email: 'petr@test.ru', group_name: 'ББМО-01-23', grade: 3.9 },
                { session: session2 }
            );
            console.log('[INSERT] Студент 3: Петр');

            // Намеренная ошибка: дубликат уникального email
            await students.insertOne(
                { name: 'Петр Дубликат', email: 'petr@test.ru', group_name: 'ББМО-01-23', grade: 3.9 },
                { session: session2 }
            );

            await session2.commitTransaction();
        } catch (err) {
            await session2.abortTransaction();
            console.log(`[INSERT] Студент 3 (дубликат): ✖ ${err.codeName || err.message}`);
            console.log('[ABORT] Транзакция отменена ✔');
        } finally {
            await session2.endSession();
        }

        const countAfterRollback = await students.countDocuments();
        console.log(`Проверка: студентов в БД = ${countAfterRollback} (Петр не добавлен)`);

        // 4. CHANGE STREAMS
        console.log('\n=== Change Streams ===');
        const changeStream = students.watch([], { fullDocument: 'updateLookup' });
        console.log('[WATCH] Отслеживание коллекции students');

        // Запускаем фоновый слушатель потока изменений
        const watchPromise = (async () => {
            for await (const change of changeStream) {
                console.log(`[CHANGE] ${change.operationType}:`, change.fullDocument || change.documentKey);
            }
        })();

        // Небольшая пауза для инициализации stream, затем выполняем операции
        await new Promise(r => setTimeout(r, 500));
        const anna = await students.insertOne({ name: 'Анна', email: 'anna@test.ru', group_name: 'ББМО-01-23', grade: 4.5 });
        await students.updateOne({ _id: anna.insertedId }, { $set: { grade: 5.0 } });
        await students.deleteOne({ _id: anna.insertedId });

        await new Promise(r => setTimeout(r, 500));
        await changeStream.close();
        await watchPromise.catch(() => {});
        console.log('[WATCH] Stream закрыт');

        // 5. READ PREFERENCE
        console.log('\n=== Read Preference ===');
        for (const pref of [ReadPreference.PRIMARY, ReadPreference.SECONDARY_PREFERRED, ReadPreference.NEAREST]) {
            const t0 = Date.now();
            await db.collection('students', { readPreference: pref }).find({}).toArray();
            console.log(`${pref}: ${Date.now() - t0} мс`);
        }

    } finally {
        await client.close();
    }
}

runTransactionsAndStreams();
