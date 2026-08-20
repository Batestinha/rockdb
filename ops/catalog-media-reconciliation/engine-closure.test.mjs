import assert from "node:assert/strict";
import test from "node:test";
import { inspectEngineClosure } from "./engine-closure.mjs";

const databaseId = "1".repeat(64);
const databaseImageId = `sha256:${"2".repeat(64)}`;
const foreignId = "3".repeat(64);
const foreignImageId = `sha256:${"4".repeat(64)}`;
const networkId = "5".repeat(64);
const config = {
  expectedDockerEngineId: "fixture-engine",
  expectedDatabaseNetwork: {
    name: "fixture_backend",
    id: networkId,
    driver: "bridge",
    internal: true,
    attachable: false,
  },
  expectedDatabaseNetworkMembers: [{
    containerId: databaseId,
    containerName: "fixture-database",
    imageId: databaseImageId,
  }],
  expectedRunnerMounts: [
    { type: "bind", source: "/srv/topomare/media", destination: "/var/lib/topomare/media" },
    { type: "bind", source: "/srv/topomare/reconciliation/evidence",
      destination: "/var/lib/topomare/catalog-media-reconciliation" },
    { type: "tmpfs", source: "", destination: "/tmp" },
  ],
};

function container(id, name, imageId, mounts = [], running = true) {
  return { Id: id, Name: `/${name}`, Image: imageId, State: { Running: running }, Mounts: mounts };
}

function fixtureCommand(containers, networkMembers, volumes = {}) {
  return (_program, args) => {
    if (args[0] === "container" && args[1] === "ls") {
      return containers.map((entry) => entry.Id).join("\n");
    }
    if (args[0] === "container" && args[1] === "inspect") return JSON.stringify(containers);
    if (args[0] === "network" && args[1] === "inspect") {
      return JSON.stringify([{
        Id: networkId,
        Driver: "bridge",
        Internal: true,
        Attachable: false,
        Containers: Object.fromEntries(networkMembers.map((entry) => [entry.Id, {
          Name: String(entry.Name).replace(/^\//u, ""),
        }])),
      }]);
    }
    if (args[0] === "volume" && args[1] === "inspect") {
      const volume = volumes[args[2]];
      if (!volume) throw new Error(`unknown fake Docker volume: ${args[2]}`);
      return JSON.stringify([volume]);
    }
    throw new Error(`unexpected fake Docker command: ${args.join(" ")}`);
  };
}

test("accepts only the exact reviewed database endpoint and no sensitive mount holder", () => {
  const database = container(databaseId, "fixture-database", databaseImageId, [{
    Type: "volume", Source: "/var/lib/docker/volumes/postgres", Destination: "/var/lib/postgresql/data",
  }]);
  const closure = inspectEngineClosure(config, [], fixtureCommand([database], [database]));
  assert.deepEqual(closure.databaseNetworkMembers, config.expectedDatabaseNetworkMembers);
  assert.deepEqual(closure.runningSensitiveMountConsumers, []);
});

test("rejects a running legacy container holding an overlapping media bind", () => {
  const database = container(databaseId, "fixture-database", databaseImageId);
  const foreign = container(foreignId, "legacy-media", foreignImageId, [{
    Type: "bind", Source: "/srv/topomare/media/catalog", Destination: "/legacy/media",
  }]);
  assert.throws(
    () => inspectEngineClosure(config, [], fixtureCommand([database, foreign], [database])),
    /overlaps protected reconciliation/u,
  );
});

test("rejects a running bind-backed named volume overlapping protected media", () => {
  const database = container(databaseId, "fixture-database", databaseImageId);
  const foreign = container(foreignId, "legacy-media-volume", foreignImageId, [{
    Type: "volume", Name: "legacy-media", Source: "/var/lib/docker/volumes/legacy-media/_data",
    Destination: "/legacy/media",
  }]);
  assert.throws(
    () => inspectEngineClosure(
      config,
      [],
      fixtureCommand([database, foreign], [database], {
        "legacy-media": {
          Name: "legacy-media",
          Mountpoint: "/var/lib/docker/volumes/legacy-media/_data",
          Options: { type: "none", o: "bind", device: "/srv/topomare/media" },
        },
      }),
    ),
    /overlaps protected reconciliation/u,
  );
});

test("rejects an unexpected database-network endpoint", () => {
  const database = container(databaseId, "fixture-database", databaseImageId);
  const foreign = container(foreignId, "legacy-database-client", foreignImageId);
  assert.throws(
    () => inspectEngineClosure(config, [], fixtureCommand([database, foreign], [database, foreign])),
    /unexpected or missing active endpoint/u,
  );
});

test("allows only the explicitly excluded stopped one-shot runner during pre-start recheck", () => {
  const database = container(databaseId, "fixture-database", databaseImageId);
  const runner = container(foreignId, "reviewed-runner", foreignImageId, [{
    Type: "bind", Source: "/srv/topomare/media", Destination: "/var/lib/topomare/media",
  }], false);
  const closure = inspectEngineClosure(
    config,
    [foreignId],
    fixtureCommand([database, runner], [database, runner]),
  );
  assert.deepEqual(closure.databaseNetworkMembers, config.expectedDatabaseNetworkMembers);
});

test("rejects truncated engine inventory IDs", () => {
  const runCommand = (_program, args) => args[0] === "container" && args[1] === "ls"
    ? databaseId.slice(0, 12)
    : "[]";
  assert.throws(() => inspectEngineClosure(config, [], runCommand), /inventory is not canonical/u);
});
