// Creates the database + tables from database/schema.sql (alternative to importing it in phpMyAdmin).
import fs from 'node:fs/promises';
import path from 'node:path';
import mysql from 'mysql2/promise';
import { config, ROOT } from '../config.js';

const sql = await fs.readFile(path.resolve(ROOT, '..', 'database', 'schema.sql'), 'utf8');
const { database, ...conn } = config.db;
const c = await mysql.createConnection({ ...conn, multipleStatements: true });
const finalSql = database === 'autoreel' ? sql : sql.replaceAll('autoreel', database);
await c.query(finalSql);
await c.end();
console.log(`✔ Database "${database}" is ready.`);
