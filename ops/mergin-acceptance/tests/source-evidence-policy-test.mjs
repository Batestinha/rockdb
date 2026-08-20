import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";

const wrapperPath = new URL("../run.sh", import.meta.url);
const exercisePath = new URL("../scripts/exercise.mjs", import.meta.url);

test("acceptance executes an immutable commit snapshot and binds retained evidence", async () => {
  const [wrapper, exercise] = await Promise.all([
    readFile(wrapperPath, "utf8"),
    readFile(exercisePath, "utf8"),
  ]);

  assert.match(wrapper, /^set \+x$/mu);
  assert.match(wrapper, /git -C "\$\{checkout_root\}" archive --format=tar "\$\{commit_sha\}"/u);
  assert.match(
    wrapper,
    /tar --extract --same-permissions --file=- --directory="\$\{stage_one_snapshot\}"/u,
  );
  assert.match(wrapper, /chmod --recursive a-w "\$\{stage_one_snapshot\}"/u);
  assert.match(wrapper, /env -i \\/u);
  assert.match(wrapper, /TOPOMARE_MERGIN_ACCEPTANCE_INTERNAL_STAGE='archived-v1'/u);
  assert.match(wrapper, /archived acceptance cannot be invoked outside its exact private snapshot/u);
  assert.match(wrapper, /MERGIN_ACCEPTANCE_SOURCE_COMMIT="\$\{commit_sha\}"/u);
  assert.match(wrapper, /MERGIN_ACCEPTANCE_SOURCE_TREE="\$\{commit_tree\}"/u);
  assert.match(
    wrapper,
    /MERGIN_ACCEPTANCE_SOURCE_PACKAGE_LOCK_SHA256="\$\{package_lock_sha256\}"/u,
  );
  assert.match(wrapper, /assert_checkout_unchanged \|\|/u);
  assert.match(wrapper, /report\.source\.checkoutReverifiedClean = true/u);
  assert.match(
    wrapper,
    /if \(\( status == 0 \)\) &&[\s\S]*node "\$\{REPORT_PUBLISHER\}"/u,
  );
  assert.doesNotMatch(wrapper, /install -m 0600 "\$\{REPORT_FILE\}" "\$\{MERGIN_ACCEPTANCE_REPORT_PATH\}"/u);

  assert.match(exercise, /source = Object\.freeze\(\{/u);
  assert.match(exercise, /immutablePrivateSnapshot: true/u);
  assert.match(exercise, /checkoutReverifiedClean: false/u);
  assert.match(exercise, /evidence\.source\?\.commit, source\.commit/u);
  assert.match(exercise, /schemaVersion: 1,\n\s+source,/u);
});

test("an unguarded archived-stage invocation fails before Docker", () => {
  const result = spawnSync(fileURLToPath(wrapperPath), [], {
    encoding: "utf8",
    env: {
      PATH: process.env.PATH ?? "",
      TOPOMARE_MERGIN_ACCEPTANCE_INTERNAL_STAGE: "archived-v1",
    },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /archived acceptance received an invalid private root/u);
  assert.doesNotMatch(result.stderr, /Docker|Compose/u);
});

test("the exercise rejects an unbound source identity before network work", () => {
  const result = spawnSync(fileURLToPath(exercisePath), [], {
    encoding: "utf8",
    env: {
      PATH: process.env.PATH ?? "",
      MERGIN_ACCEPTANCE_URL: "http://127.0.0.1:9",
      MERGIN_ACCEPTANCE_NAMESPACE: "topomare",
      MERGIN_ACCEPTANCE_SCOUT_A_LOGIN: "scout-a",
      MERGIN_ACCEPTANCE_SCOUT_A_PASSWORD: "test-only-a",
      MERGIN_ACCEPTANCE_SCOUT_B_LOGIN: "scout-b",
      MERGIN_ACCEPTANCE_SCOUT_B_PASSWORD: "test-only-b",
      MERGIN_ACCEPTANCE_WORK_DIR: "/tmp/not-created-mergin-acceptance-work",
      MERGIN_ACCEPTANCE_REPORT_PATH: "/tmp/not-created-mergin-acceptance-report.json",
      MERGIN_ACCEPTANCE_SOURCE_COMMIT: "not-a-commit",
      MERGIN_ACCEPTANCE_SOURCE_TREE: "0".repeat(40),
      MERGIN_ACCEPTANCE_SOURCE_PACKAGE_LOCK_SHA256: "0".repeat(64),
    },
  });
  assert.equal(result.status, 1);
  assert.match(
    result.stderr,
    /MERGIN_ACCEPTANCE_SOURCE_COMMIT must be 40 lowercase hexadecimal characters/u,
  );
  assert.doesNotMatch(result.stderr, /ECONNREFUSED/u);
});
