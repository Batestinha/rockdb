import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

export interface MigrationFile {
  version: string;
  path: string;
  sql: string;
  sha256: string;
}

const currentDirectory = dirname(fileURLToPath(import.meta.url));
export const migrationsDirectory = resolve(currentDirectory, "../db/migrations");

export async function readMigrationFiles(): Promise<MigrationFile[]> {
  const names = (await readdir(migrationsDirectory))
    .filter((name) => name.endsWith(".sql"))
    .sort((left, right) => left.localeCompare(right));

  if (names.length === 0) {
    throw new Error(`no migrations found in ${migrationsDirectory}`);
  }

  const seenPrefixes = new Set<string>();
  const migrations: MigrationFile[] = [];

  for (const name of names) {
    const match = /^(\d{3,})_[a-z0-9_]+\.sql$/u.exec(name);
    if (!match) {
      throw new Error(`invalid migration filename: ${name}`);
    }
    const prefix = match[1];
    if (prefix === undefined || seenPrefixes.has(prefix)) {
      throw new Error(`duplicate or invalid migration prefix: ${name}`);
    }
    seenPrefixes.add(prefix);

    const path = resolve(migrationsDirectory, name);
    const sql = await readFile(path, "utf8");
    migrations.push({
      version: name,
      path,
      sql,
      sha256: createHash("sha256").update(sql).digest("hex"),
    });
  }

  return migrations;
}

