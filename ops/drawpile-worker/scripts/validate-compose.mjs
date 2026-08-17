#!/usr/bin/env node

import { readFile } from "node:fs/promises";

const [modelPath] = process.argv.slice(2);
if (!modelPath || process.argv.length !== 3) {
  throw new Error("usage: validate-compose.mjs <compose-model.json>");
}
const model = JSON.parse(await readFile(modelPath, "utf8"));
const services = model?.services;
if (!services || Object.keys(services).join(",") !== "drawpile-outbox-worker") {
  throw new Error("compose model must contain exactly the Drawpile outbox worker");
}
const service = services["drawpile-outbox-worker"];
if (
  service.image !== process.env.TOPOMARE_DRAWPILE_WORKER_IMAGE ||
  service.user !==
    `${process.env.TOPOMARE_DRAWPILE_WORKER_UID}:${process.env.TOPOMARE_DRAWPILE_WORKER_GID}` ||
  service.read_only !== true ||
  service.restart !== "unless-stopped" ||
  service.privileged === true ||
  service.pids_limit !== 128 ||
  service.mem_limit !== "536870912" ||
  service.ports !== undefined ||
  service.expose !== undefined
) {
  throw new Error("worker runtime identity, isolation, limits, or publication contract drifted");
}
if (
  !Array.isArray(service.cap_drop) ||
  service.cap_drop.length !== 1 ||
  service.cap_drop[0] !== "ALL" ||
  !Array.isArray(service.security_opt) ||
  !service.security_opt.includes("no-new-privileges:true")
) {
  throw new Error("worker Linux privilege restrictions drifted");
}
const networkNames = Object.keys(service.networks ?? {}).sort();
if (networkNames.join(",") !== "drawpile-agent,media-gateway,platform") {
  throw new Error("worker service network boundary drifted");
}
const volumes = service.volumes ?? [];
if (
  volumes.length !== 3 ||
  volumes.some(
    (volume) =>
      volume.type !== "bind" ||
      volume.read_only !== true ||
      volume.bind?.create_host_path !== false,
  )
) {
  throw new Error("worker must have exactly three non-creating read-only secret binds");
}
if (
  JSON.stringify(model).includes("/var/run/docker.sock") ||
  !service.healthcheck ||
  !Array.isArray(service.tmpfs) ||
  service.tmpfs.length !== 1
) {
  throw new Error("worker health, temporary storage, or Docker-socket policy drifted");
}
