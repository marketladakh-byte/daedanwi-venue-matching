import Database, { type Database as SqliteDatabase } from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export type DbInstance = SqliteDatabase;

export interface CreateDatabaseOptions {
  dbPath: string;
  autoMigrate?: boolean;
  busyTimeoutMs?: number;
}

export function resolveSchemaPath(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.join(currentDir, 'schema.sql'),
    path.resolve(currentDir, '../../src/db/schema.sql'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error(`Could not locate schema.sql. Searched: ${candidates.join(', ')}`);
}

export function initializeSchema(db: DbInstance): void {
  const schemaPath = resolveSchemaPath();
  const sql = fs.readFileSync(schemaPath, 'utf8');
  db.exec(sql);
}

export function createDatabase(optionsOrPath: string | CreateDatabaseOptions): DbInstance {
  const options: CreateDatabaseOptions =
    typeof optionsOrPath === 'string' ? { dbPath: optionsOrPath } : optionsOrPath;

  const { dbPath, autoMigrate = true, busyTimeoutMs = 5000 } = options;
  const isMemory = dbPath === ':memory:' || dbPath.startsWith('file::memory:');

  const targetPath = isMemory ? dbPath : path.resolve(dbPath);
  if (!isMemory) {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  }

  const db = new Database(targetPath);

  if (!isMemory) {
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = NORMAL');
  }
  db.pragma('foreign_keys = ON');
  db.pragma(`busy_timeout = ${busyTimeoutMs}`);
  db.pragma('temp_store = MEMORY');

  if (autoMigrate) {
    initializeSchema(db);
  }

  return db;
}

/**
 * Runs a strictly synchronous callback inside SQLite BEGIN IMMEDIATE (or SAVEPOINT when nested).
 * Acquires a RESERVED write lock immediately to eliminate read-then-write SQLITE_BUSY deadlocks.
 */
export function runInImmediateTransaction<T>(db: DbInstance, fn: () => T): T {
  const tx = db.transaction(fn);
  return tx.immediate();
}

export function closeDatabase(db: DbInstance): void {
  if (!db.open) {
    return;
  }
  try {
    if (!db.memory) {
      db.pragma('wal_checkpoint(TRUNCATE)');
    }
  } catch {
    // Ignore checkpoint errors during teardown
  }
  db.close();
}
