import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { parseEnvironment } from "./validate-deployment.mjs";
import {
  renderBackupCompose,
  validateBackupEnvironment,
  validateBackupRenderedCompose,
} from "./validate-backup-deployment.mjs";

const releaseEnvironmentPath = fileURLToPath(new URL("./.env.example", import.meta.url));
const backupEnvironmentPath = fileURLToPath(new URL("./.env.backup.example", import.meta.url));
const releaseEnvironment = parseEnvironment(await readFile(releaseEnvironmentPath, "utf8"));
const backupEnvironment = parseEnvironment(await readFile(backupEnvironmentPath, "utf8"));

test("backup and restore profiles are isolated, digest-pinned one-shots", () => {
  const model = renderBackupCompose(releaseEnvironmentPath, backupEnvironmentPath);
  assert.doesNotThrow(() => validateBackupRenderedCompose(model, releaseEnvironment,
    backupEnvironment, { allowExample: true }));
});

test("backup epoch must be a lowercase UUIDv4", () => {
  const candidate = new Map(backupEnvironment);
  candidate.set("ROCKDB_BACKUP_EPOCH_ID", "latest");
  assert.throws(() => validateBackupEnvironment(candidate), /backup_epoch_invalid/u);
});

test("backup services may never publish a host port", () => {
  const model = renderBackupCompose(releaseEnvironmentPath, backupEnvironmentPath);
  model.services["backup-database"].ports = [{ host_ip: "127.0.0.1", published: 5432,
    target: 5432 }];
  assert.throws(() => validateBackupRenderedCompose(model, releaseEnvironment,
    backupEnvironment, { allowExample: true }), /backup_service_published/u);
});

test("restore input volumes remain read-only", () => {
  const model = renderBackupCompose(releaseEnvironmentPath, backupEnvironmentPath);
  const restoreInput = model.services["restore-media"].volumes.find((mount) =>
    mount.target === "/var/lib/rockdb/media-backups");
  restoreInput.read_only = false;
  assert.throws(() => validateBackupRenderedCompose(model, releaseEnvironment,
    backupEnvironment, { allowExample: true }), /media_restore_mount_invalid/u);
});
