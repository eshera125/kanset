import type { DatabaseSync } from "node:sqlite";
import { migrations, type Migration } from "./migrations";

const SCHEMA_MIGRATIONS_TABLE = `
  CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at TEXT NOT NULL
  );
`;

export interface MigrationResult {
  readonly applied: readonly number[];
  readonly skipped: readonly number[];
}

const validateMigrations = (list: readonly Migration[]): void => {
  let previous = 0;
  for (const migration of list) {
    if (!Number.isInteger(migration.version) || migration.version <= previous) {
      throw new Error(
        `Migration versions must be positive and strictly increasing: ${migration.version}`,
      );
    }
    previous = migration.version;
  }
};

const INSERT_MIGRATION_SQL =
  "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)";

const appliedVersions = (db: DatabaseSync): Set<number> => {
  const rows = db.prepare("SELECT version FROM schema_migrations ORDER BY version").all();
  return new Set(rows.map((row) => Number(row.version)));
};

const applyMigration = (db: DatabaseSync, migration: Migration): void => {
  const foreignKeysOff = migration.foreignKeysOff === true;
  if (foreignKeysOff) {
    db.exec("PRAGMA foreign_keys = OFF;");
  }
  try {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(migration.sql);
      if (foreignKeysOff) {
        const violations = db.prepare("PRAGMA foreign_key_check").all();
        if (violations.length > 0) {
          throw new Error(`migration ${migration.version} violated foreign keys`);
        }
      }
      db.prepare(INSERT_MIGRATION_SQL).run(
        migration.version,
        migration.name,
        new Date().toISOString(),
      );
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  } finally {
    if (foreignKeysOff) {
      db.exec("PRAGMA foreign_keys = ON;");
    }
  }
};

export const runMigrations = (
  db: DatabaseSync,
  list: readonly Migration[] = migrations,
): MigrationResult => {
  validateMigrations(list);
  db.exec(SCHEMA_MIGRATIONS_TABLE);

  const alreadyApplied = appliedVersions(db);
  const applied: number[] = [];
  const skipped: number[] = [];

  for (const migration of list) {
    if (alreadyApplied.has(migration.version)) {
      skipped.push(migration.version);
      continue;
    }
    applyMigration(db, migration);
    applied.push(migration.version);
  }

  return { applied, skipped };
};
