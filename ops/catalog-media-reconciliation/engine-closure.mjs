import { spawnSync } from "node:child_process";

export function inspectEngineClosure(config, excludedContainerIds = [], runCommand = commandText) {
  const excluded = new Set(excludedContainerIds);
  if ([...excluded].some((id) => !/^[a-f0-9]{64}$/u.test(id))) {
    throw new Error("engine-closure exclusion contains a non-canonical container ID");
  }
  const ids = runCommand("docker", [
    "container", "ls", "--all", "--quiet", "--no-trunc",
  ]).split("\n").filter(Boolean);
  if (ids.some((id) => !/^[a-f0-9]{64}$/u.test(id)) || new Set(ids).size !== ids.length) {
    throw new Error("engine-wide container inventory is not canonical");
  }
  const inspected = ids.length === 0
    ? []
    : JSON.parse(runCommand("docker", ["container", "inspect", ...ids], 120_000));
  if (inspected.length !== ids.length || inspected.some((entry) => !ids.includes(entry.Id))) {
    throw new Error("engine-wide container inspection differs from its inventory");
  }
  const protectedSources = config.expectedRunnerMounts
    .filter((mount) => mount.type === "bind")
    .map((mount) => mount.source)
    .sort(compareUtf8);
  const protectedDestinations = config.expectedRunnerMounts
    .filter((mount) => mount.type === "bind")
    .map((mount) => mount.destination)
    .sort(compareUtf8);
  if (new Set(protectedSources).size !== protectedSources.length ||
      new Set(protectedDestinations).size !== protectedDestinations.length) {
    throw new Error("protected runner bind paths are duplicated");
  }
  const foreignConsumers = [];
  for (const container of inspected) {
    if (excluded.has(container.Id) || container.State?.Running !== true) continue;
    for (const mount of container.Mounts ?? []) {
      const resolvedSources = typeof mount.Source === "string" && mount.Source.startsWith("/")
        ? [mount.Source]
        : [];
      if (mount.Type === "volume" && typeof mount.Name === "string" && mount.Name) {
        const volumes = JSON.parse(runCommand("docker", ["volume", "inspect", mount.Name], 30_000));
        const volume = volumes[0];
        if (!volume || volume.Name !== mount.Name) {
          throw new Error("running named-volume consumer lacks its exact volume inspection");
        }
        for (const candidate of [volume.Mountpoint, volume.Options?.device]) {
          if (typeof candidate === "string" && candidate.startsWith("/")) resolvedSources.push(candidate);
        }
      }
      const sourceOverlap = resolvedSources.some((source) =>
        protectedSources.some((path) => overlaps(path, source)));
      const destinationOverlap = typeof mount.Destination === "string" && mount.Destination.startsWith("/") &&
        protectedDestinations.some((path) => overlaps(path, mount.Destination));
      if (sourceOverlap || destinationOverlap) {
        foreignConsumers.push({
          containerId: container.Id,
          containerName: String(container.Name).replace(/^\//u, ""),
          imageId: container.Image,
          mountType: mount.Type,
          mountName: mount.Name ?? null,
          source: mount.Source ?? "",
          resolvedSources: [...new Set(resolvedSources)].sort(compareUtf8),
          destination: mount.Destination ?? "",
        });
      }
    }
  }
  if (foreignConsumers.length !== 0) {
    throw new Error("a running unreviewed container overlaps protected reconciliation storage/input mounts");
  }
  const network = JSON.parse(runCommand(
    "docker", ["network", "inspect", config.expectedDatabaseNetwork.name], 30_000,
  ))[0];
  if (!network || network.Id !== config.expectedDatabaseNetwork.id ||
      network.Driver !== config.expectedDatabaseNetwork.driver ||
      network.Internal !== config.expectedDatabaseNetwork.internal ||
      network.Attachable !== config.expectedDatabaseNetwork.attachable) {
    throw new Error("database network identity/flags differ from the reviewed config");
  }
  const byId = new Map(inspected.map((entry) => [entry.Id, entry]));
  const networkMembers = Object.entries(network.Containers ?? {})
    .filter(([id]) => !excluded.has(id))
    .map(([id, endpoint]) => {
      const container = byId.get(id);
      if (!container || endpoint.Name !== String(container.Name).replace(/^\//u, "")) {
        throw new Error("database-network endpoint lacks its exact inspected container");
      }
      return {
        containerId: id,
        containerName: endpoint.Name,
        imageId: container.Image,
      };
    }).sort((left, right) => compareUtf8(left.containerId, right.containerId));
  if (canonical(networkMembers) !== canonical(config.expectedDatabaseNetworkMembers)) {
    throw new Error("database network has an unexpected or missing active endpoint");
  }
  return {
    schemaVersion: 1,
    dockerEngineId: config.expectedDockerEngineId,
    databaseNetwork: config.expectedDatabaseNetwork,
    databaseNetworkMembers: networkMembers,
    protectedBindSources: protectedSources,
    protectedBindDestinations: protectedDestinations,
    runningSensitiveMountConsumers: [],
  };
}

function overlaps(left, right) {
  return left === right || left.startsWith(`${right}/`) || right.startsWith(`${left}/`);
}

function commandText(program, args, timeout = 30_000) {
  const result = spawnSync(program, args, {
    encoding: "utf8", timeout, stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${program} failed: ${result.stderr.trim()}`);
  return result.stdout.trim();
}

function compareUtf8(left, right) {
  return Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"));
}

export function canonical(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.keys(value).sort(compareUtf8).map((key) =>
    `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
}
