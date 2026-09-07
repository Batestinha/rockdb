#!/usr/bin/env node

import { readFile } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  parseEnvironment,
  validateDeployment,
  validateImageReference,
} from "./validate-deployment.mjs";

export const backupSchemaVersion = "topomare.rockdb-backup-validation.v1";
const productionDirectory = fileURLToPath(new URL(".", import.meta.url));
const composePath = resolve(productionDirectory, "compose.yaml");
const backupComposePath = resolve(productionDirectory, "compose.backup.yaml");
const backupServices = ["backup-database", "backup-media", "restore-database", "restore-media"];

function invariant(condition, code) {
  if (!condition) throw new Error(code);
}

function requireEnvironment(environment, key) {
  const value = environment.get(key);
  invariant(value !== undefined && value.length > 0, `environment_missing:${key}`);
  return value;
}

function serviceNetworks(service) {
  if (Array.isArray(service.networks)) return service.networks;
  return Object.keys(service.networks ?? {});
}

function mount(service, target) {
  return (service.volumes ?? []).find((candidate) =>
    typeof candidate === "object" && candidate.target === target);
}

export function validateBackupEnvironment(backupEnvironment) {
  invariant(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u
    .test(requireEnvironment(backupEnvironment, "ROCKDB_BACKUP_EPOCH_ID")),
  "backup_epoch_invalid");
  const databaseVolume = requireEnvironment(backupEnvironment, "ROCKDB_DATABASE_BACKUP_VOLUME");
  const mediaVolume = requireEnvironment(backupEnvironment, "ROCKDB_MEDIA_BACKUP_VOLUME");
  invariant(/^rockdb-database-backups-[a-z0-9][a-z0-9._-]*$/u.test(databaseVolume),
    "database_backup_volume_invalid");
  invariant(/^rockdb-media-backups-[a-z0-9][a-z0-9._-]*$/u.test(mediaVolume),
    "media_backup_volume_invalid");
  invariant(databaseVolume !== mediaVolume, "backup_volumes_not_distinct");
}

export function validateBackupRenderedCompose(model, releaseEnvironment, backupEnvironment,
  { allowExample = false } = {}) {
  validateBackupEnvironment(backupEnvironment);
  const expectedImage = requireEnvironment(releaseEnvironment, "ROCKDB_DATABASE_IMAGE");
  validateImageReference(expectedImage, "ROCKDB_DATABASE_IMAGE", allowExample);
  invariant(model?.name === "rockdb" && model?.services, "backup_compose_invalid");
  for (const serviceName of backupServices) {
    const service = model.services[serviceName];
    invariant(service !== undefined, `backup_service_missing:${serviceName}`);
    invariant(JSON.stringify(service.profiles) === JSON.stringify([serviceName]),
      `backup_profile_invalid:${serviceName}`);
    invariant(service.image === expectedImage && service.build === undefined,
      `backup_image_invalid:${serviceName}`);
    invariant(service.pull_policy === "never" && service.restart === "no" && service.read_only === true,
      `backup_execution_invalid:${serviceName}`);
    invariant(service.privileged !== true && (service.cap_drop ?? []).includes("ALL") &&
      (service.security_opt ?? []).includes("no-new-privileges:true"),
    `backup_hardening_invalid:${serviceName}`);
    invariant((service.ports ?? []).length === 0, `backup_service_published:${serviceName}`);
    invariant(service.tmpfs?.length === 1 && service.tmpfs[0].startsWith("/tmp:rw,") &&
      service.tmpfs[0].includes("size=32m") && service.tmpfs[0].includes("mode=0700"),
    `backup_tmpfs_invalid:${serviceName}`);
    invariant(JSON.stringify(service.entrypoint) ===
      JSON.stringify(["/usr/local/bin/rockdb-backup-restore"]) &&
      JSON.stringify(service.command) === JSON.stringify([serviceName]),
      `backup_entrypoint_invalid:${serviceName}`);
  }

  invariant(JSON.stringify(serviceNetworks(model.services["backup-database"])) ===
    JSON.stringify(["database"]), "backup_database_network_invalid");
  invariant(JSON.stringify(serviceNetworks(model.services["restore-database"])) ===
    JSON.stringify(["database"]), "restore_database_network_invalid");
  invariant(model.services["backup-media"].network_mode === "none" &&
    model.services["restore-media"].network_mode === "none", "media_backup_network_invalid");

  const databaseBackup = mount(model.services["backup-database"],
    "/var/lib/rockdb/database-backups");
  const databaseRestore = mount(model.services["restore-database"],
    "/var/lib/rockdb/database-backups");
  const mediaSource = mount(model.services["backup-media"], "/var/lib/rockdb/catalog-media");
  const mediaBackup = mount(model.services["backup-media"], "/var/lib/rockdb/media-backups");
  const mediaTarget = mount(model.services["restore-media"], "/var/lib/rockdb/catalog-media");
  const mediaRestore = mount(model.services["restore-media"], "/var/lib/rockdb/media-backups");
  invariant(databaseBackup?.source === "database_backups" && !databaseBackup.read_only,
    "database_backup_mount_invalid");
  invariant(databaseRestore?.source === "database_backups" && databaseRestore.read_only === true,
    "database_restore_mount_invalid");
  invariant(mediaSource?.source === "catalog_media" && mediaSource.read_only === true &&
    mediaBackup?.source === "media_backups" && !mediaBackup.read_only,
  "media_backup_mount_invalid");
  invariant(mediaTarget?.source === "catalog_media" && !mediaTarget.read_only &&
    mediaRestore?.source === "media_backups" && mediaRestore.read_only === true,
  "media_restore_mount_invalid");
  invariant(model.volumes?.database_backups?.external === true &&
    model.volumes?.database_backups?.name ===
      requireEnvironment(backupEnvironment, "ROCKDB_DATABASE_BACKUP_VOLUME") &&
    model.volumes?.media_backups?.external === true &&
    model.volumes?.media_backups?.name ===
      requireEnvironment(backupEnvironment, "ROCKDB_MEDIA_BACKUP_VOLUME"),
  "backup_volumes_invalid");
}

function command(commandName, arguments_) {
  const result = spawnSync(commandName, arguments_, { encoding: "utf8" });
  invariant(result.status === 0, `command_failed:${commandName}:${(result.stderr || "").trim()}`);
  return result.stdout;
}

export function renderBackupCompose(releaseEnvironmentPath, backupEnvironmentPath) {
  const output = command("docker", ["compose", "--env-file", releaseEnvironmentPath,
    "--env-file", backupEnvironmentPath, "--file", composePath, "--file", backupComposePath,
    ...backupServices.flatMap((service) => ["--profile", service]), "config", "--format", "json"]);
  return JSON.parse(output);
}

function parseArguments(arguments_) {
  invariant(arguments_[0] === "release", "usage");
  let environmentPath;
  let backupEnvironmentPath;
  let allowExample = false;
  for (let index = 1; index < arguments_.length; index += 1) {
    if (arguments_[index] === "--env") environmentPath = arguments_[++index];
    else if (arguments_[index] === "--backup-env") backupEnvironmentPath = arguments_[++index];
    else if (arguments_[index] === "--allow-example") allowExample = true;
    else throw new Error("usage");
  }
  invariant(environmentPath !== undefined && isAbsolute(environmentPath), "environment_path_invalid");
  invariant(backupEnvironmentPath !== undefined && isAbsolute(backupEnvironmentPath),
    "backup_environment_path_invalid");
  return { environmentPath, backupEnvironmentPath, allowExample };
}

export async function validateBackupDeployment({ environmentPath, backupEnvironmentPath,
  allowExample = false }) {
  await validateDeployment({ mode: "release", environmentPath, allowExample });
  const releaseEnvironment = parseEnvironment(await readFile(environmentPath, "utf8"));
  const backupEnvironment = parseEnvironment(await readFile(backupEnvironmentPath, "utf8"));
  const model = renderBackupCompose(environmentPath, backupEnvironmentPath);
  validateBackupRenderedCompose(model, releaseEnvironment, backupEnvironment, { allowExample });
  return {
    schemaVersion: backupSchemaVersion,
    repository: "rockdb",
    mode: "backup-release",
    status: "passed",
    checks: ["core_release", "backup_profiles", "append_only_outputs", "restore_boundaries"],
    checkedAt: new Date().toISOString(),
  };
}

async function main() {
  let result;
  try {
    result = await validateBackupDeployment(parseArguments(process.argv.slice(2)));
  } catch (error) {
    result = {
      schemaVersion: backupSchemaVersion,
      repository: "rockdb",
      mode: "backup-release",
      status: "failed",
      checks: [],
      failureCode: error instanceof Error ? error.message.split("\n", 1)[0] : "validation_failed",
      checkedAt: new Date().toISOString(),
    };
    process.exitCode = 1;
  }
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) await main();
