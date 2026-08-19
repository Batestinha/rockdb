import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmod,
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { publishReportExclusive } from "../publish-report.mjs";

const driverPath = new URL("../driver.mjs", import.meta.url);
const wrapperPath = new URL("../run.sh", import.meta.url);
const composePath = new URL("../compose.yaml", import.meta.url);
const bootstrapPath = new URL("../bootstrap-operator.py", import.meta.url);
const reportPublisherPath = new URL("../publish-report.mjs", import.meta.url);
const libraryPath = new URL("../../../../scripts/lib/mergin-provisioning.ts", import.meta.url);

test("the provisioning gate keeps CE audit and worker authorities separate", async () => {
  const source = await readFile(driverPath, "utf8");
  const library = await readFile(libraryPath, "utf8");
  assert.match(source, /MERGIN_GATE_CE_AUDIT_DATABASE_CREDENTIAL_FILE/u);
  assert.match(source, /MerginCe2025_7_3AuditDatabaseInventory/u);
  assert.match(library, /BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY/u);
  assert.match(library, /SELECT id AS upstream_user_id, username, email, active, is_admin[\s\S]*FROM public\."user"[\s\S]*ORDER BY lower\(username\), id/u);
  assert.match(library, /relation\.relkind IN \('r', 'p', 'v', 'm', 'f'\)/u);
  assert.match(library, /selected\.size !== allowed\.size/u);
  assert.match(source, /auditSnapshot\.allAccounts\.length, 1/u);
  assert.match(source, /allAccounts\.size, 3/u);
  assert.match(source, /MERGIN_GATE_WORKER_DATABASE_CREDENTIAL_FILE/u);
  assert.match(source, /current_user: "topomare_mergin_worker"/u);
  assert.match(
    source,
    /SELECT requested_version::text, outcome::text, error_kind, error_code/u,
  );
  assert.match(source, /baseline poll attempts: \$\{JSON\.stringify\(result\.attempts\)\}/u);
  assert.doesNotMatch(source, /SELECT 3::text AS expected_ce_user_count/u);
});

test("the provisioning gate proves reader least privilege", async () => {
  const source = await readFile(driverPath, "utf8");
  assert.match(source, /expectedStatus: 403,[\s\S]*label: "reader push denial"/u);
  assert.match(source, /immutableAuthors: \{ v1: v1\.author, v2: v2\.author \}/u);
  assert.doesNotMatch(source, /reader[^\n]*role:\s*"writer"/u);
});

test("the provisioning gate driver resolves TypeScript source through TSX", async () => {
  const source = await readFile(driverPath, "utf8");
  assert.match(source, /^#!\/usr\/bin\/env -S node --import=tsx$/mu);
  const result = spawnSync(fileURLToPath(driverPath), ["preflight"], {
    cwd: fileURLToPath(new URL("../../../../", import.meta.url)),
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "" },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /MERGIN_GATE_OPERATOR_TOPOMARE_USER_ID is required/u);
  assert.doesNotMatch(result.stderr, /ERR_MODULE_NOT_FOUND/u);
});

test("the disposable wrapper wires the exact static policy and isolated lifecycle", async () => {
  const [wrapper, compose, bootstrap, reportPublisher] = await Promise.all([
    readFile(wrapperPath, "utf8"),
    readFile(composePath, "utf8"),
    readFile(bootstrapPath, "utf8"),
    readFile(reportPublisherPath, "utf8"),
  ]);
  const policyIndex = wrapper.indexOf('node --test "${policy_test}"');
  const firstMutationIndex = wrapper.indexOf("gate_compose run --rm --no-deps data-init");
  assert.ok(policyIndex >= 0 && firstMutationIndex > policyIndex);
  assert.match(wrapper, /"\$\{tsx\}" "\$\{driver_file\}" "\$\{mode\}"/u);
  assert.match(wrapper, /\^postgis\/postgis:[^\n]+@sha256:/u);
  assert.match(wrapper, /MERGIN_GATE_WORKER_DATABASE_CREDENTIAL_FILE/u);
  assert.match(wrapper, /MERGIN_GATE_CE_AUDIT_DATABASE_CREDENTIAL_FILE/u);
  assert.match(wrapper, /random_ce_password\(\)[\s\S]*printf 'Aa1!%s\\n'/u);
  assert.match(wrapper, /operator_password="\$\(random_hex\)"/u);
  for (const account of ["writer", "reader"]) {
    assert.match(wrapper, new RegExp(`${account}_password="\\$\\(random_ce_password\\)"`, "u"));
  }
  assert.match(wrapper, /gate_origin="http:\/\/127\.0\.0\.1:\$\{host_port\}"/u);
  assert.match(wrapper, /"\$\{gate_origin\}\/config"/u);
  assert.match(wrapper, /write_manifest "\$\{active_manifest\}" active active active/u);
  assert.match(wrapper, /write_manifest "\$\{revoked_manifest\}" active revoked active/u);
  assert.match(wrapper, /write_manifest "\$\{disabled_account_manifest\}" disabled revoked active/u);
  assert.match(wrapper, /write_manifest "\$\{disabled_project_manifest\}" disabled revoked disabled/u);
  assert.match(
    wrapper,
    /run_driver\(\) \{\n\s+local mode="\$1" label="\$2" partial\n\s+partial="\$\{evidence_dir\}\/\$\{label\}\.json\.partial"/u,
  );
  assert.match(
    wrapper,
    /capture_initial_counts\(\) \{\n\s+local output_path="\$1" partial\n\s+partial="\$\{output_path\}\.partial"/u,
  );
  const countCapture = wrapper.match(/capture_initial_counts\(\) \{[\s\S]*?\n\}/u)?.[0];
  assert.ok(countCapture);
  assert.match(countCapture, /docker container exec --interactive/u);
  assert.match(countCapture, /--set="provider_namespace=\$\{provider_namespace\}"/u);
  assert.match(countCapture, /--set="local_project_id=\$\{local_project_id\}"/u);
  assert.match(
    countCapture,
    /<<'SQL'[\s\S]*provider_namespace = :'provider_namespace'[\s\S]*project_id = :'local_project_id'/u,
  );
  assert.doesNotMatch(countCapture, /--command=|(?:^|\s)-c(?:\s|$)/u);
  assert.match(wrapper, /node "\$\{publish_report\}" "\$\{report_file\}" "\$\{report_path\}"/u);
  assert.match(wrapper, /git -C "\$\{checkout_root\}" archive --format=tar "\$\{commit_sha\}"/u);
  assert.match(
    wrapper,
    /tar --extract --same-permissions --file=- --directory="\$\{stage_one_snapshot\}"/u,
  );
  assert.doesNotMatch(wrapper, /cp[^\n]*checkout_root[^\n]*node_modules/u);
  assert.match(
    wrapper,
    /npm --prefix "\$\{stage_one_snapshot\}" ci \\\n+\s*--offline --ignore-scripts --no-audit --no-fund/u,
  );
  assert.match(
    wrapper,
    /\.\/node_modules\/\.bin\/tsc -p packages\/contracts\/tsconfig\.json --pretty false/u,
  );
  assert.match(wrapper, /offline dependency graph contains a link outside the archived snapshot/u);
  assert.match(wrapper, /chmod --recursive a-w "\$\{stage_one_snapshot\}"/u);
  assert.match(wrapper, /^set \+x$/mu);
  assert.match(wrapper, /exec env -i \\/u);
  assert.match(wrapper, /NPM_CONFIG_NODE_OPTIONS=''/u);
  assert.match(wrapper, /NPM_CONFIG_SCRIPT_SHELL=\/bin\/sh/u);
  assert.match(
    wrapper,
    /TOPOMARE_MERGIN_GATE_STAGE_NPM_GLOBALCONFIG="\$\{npm_global_config\}"/u,
  );
  assert.match(
    wrapper,
    /TOPOMARE_MERGIN_GATE_STAGE_NPM_USERCONFIG="\$\{npm_user_config\}"/u,
  );
  assert.match(wrapper, /TOPOMARE_MERGIN_GATE_INTERNAL_STAGE='archived-v1'/u);
  assert.match(wrapper, /npm-user\.conf/u);
  assert.match(wrapper, /npm-global\.conf/u);
  assert.match(wrapper, /archived gate npm config identity is invalid/u);
  for (const inherited of [
    "TEST_ROOT",
    "CHECKOUT_ROOT",
    "COMMIT_SHA",
    "COMMIT_TREE",
    "PACKAGE_LOCK_SHA256",
  ]) {
    assert.match(wrapper, new RegExp(`TOPOMARE_MERGIN_GATE_STAGE_${inherited}=`, "u"));
  }
  assert.match(wrapper, /archived gate cannot be invoked outside its exact private snapshot/u);
  assert.match(wrapper, /repo_root="\$\{source_snapshot\}"/u);
  assert.match(wrapper, /unset[\s\\\n]+BASH_ENV[\s\S]*NODE_OPTIONS NODE_PATH/u);
  const stageTwoIndex = wrapper.indexOf("[[ \"${internal_stage}\" == 'archived-v1' ]]");
  const snapshotCwdIndex = wrapper.indexOf('cd -- "${repo_root}"', stageTwoIndex);
  const stageTwoExternalCheckIndex = wrapper.indexOf("docker compose version", stageTwoIndex);
  assert.ok(
    stageTwoIndex >= 0 &&
      snapshotCwdIndex > stageTwoIndex &&
      stageTwoExternalCheckIndex > snapshotCwdIndex,
  );
  assert.equal(wrapper.match(/assert_checkout_unchanged \|\| die/gu)?.length, 1);
  assert.match(wrapper, /checkoutReverifiedClean: true/u);
  const archiveIndex = wrapper.indexOf('archive --format=tar "${commit_sha}"');
  const lockHashIndex = wrapper.indexOf('package_lock_sha256="$(sha256sum');
  const offlineInstallIndex = wrapper.indexOf('npm --prefix "${stage_one_snapshot}" ci');
  const contractsBuildIndex = wrapper.indexOf(
    "./node_modules/.bin/tsc -p packages/contracts/tsconfig.json --pretty false",
  );
  const unchangedLockIndex = wrapper.indexOf("offline dependency materialization changed");
  const linkCheckIndex = wrapper.indexOf("offline dependency graph contains a link");
  const freezeIndex = wrapper.indexOf('chmod --recursive a-w "${stage_one_snapshot}"');
  const execIndex = wrapper.indexOf("TOPOMARE_MERGIN_GATE_INTERNAL_STAGE='archived-v1'");
  assert.ok(
    archiveIndex >= 0 &&
      lockHashIndex > archiveIndex &&
      offlineInstallIndex > lockHashIndex &&
      contractsBuildIndex > offlineInstallIndex &&
      unchangedLockIndex > contractsBuildIndex &&
      linkCheckIndex > unchangedLockIndex &&
      freezeIndex > linkCheckIndex &&
      execIndex > freezeIndex,
  );
  const teardownIndex = wrapper.lastIndexOf("teardown_resources");
  const finalAttestationIndex = wrapper.lastIndexOf("assert_checkout_unchanged || die");
  const reportFinalizeIndex = wrapper.lastIndexOf('mv -- "${report_file}.partial"');
  assert.ok(
    teardownIndex >= 0 &&
      finalAttestationIndex > teardownIndex &&
      reportFinalizeIndex > finalAttestationIndex,
  );
  assert.match(wrapper, /topomare\.gate\.run/u);
  assert.doesNotMatch(wrapper, /down\s+--volumes|--remove-orphans/u);
  assert.match(compose, /internal: true/u);
  assert.match(compose, /pull_policy: never/u);
  assert.match(compose, /topomare\.gate\.run/u);
  assert.match(
    compose,
    /bootstrap-operator:[\s\S]*?PYTHONPATH: \/app[\s\S]*?bootstrap-operator\.py/u,
  );
  assert.match(
    compose,
    /redis:\n[\s\S]*?user: "999:999"[\s\S]*?cap_drop: \[ALL\][\s\S]*?security_opt: \["no-new-privileges:true"\]/u,
  );
  assert.match(compose, /python3 \/opt\/topomare\/bootstrap-operator\.py/u);
  assert.doesNotMatch(compose, /flask user create|operator_password=/u);
  assert.match(bootstrap, /PASSWORD_PATH\.read_bytes\(\)/u);
  assert.match(bootstrap, /passwd=password/u);
  assert.doesNotMatch(bootstrap, /sys\.argv/u);
  assert.match(reportPublisher, /constants\.O_CREAT/u);
  assert.match(reportPublisher, /constants\.O_EXCL/u);
  assert.match(reportPublisher, /constants\.O_NOFOLLOW/u);
  assert.match(reportPublisher, /fchmodSync\(destinationDescriptor, 0o600\)/u);
  assert.doesNotMatch(compose, /^\s*ports:/mu);
});

test("the live wrapper rejects an unguarded archived-stage invocation", async () => {
  const result = spawnSync(fileURLToPath(wrapperPath), [], {
    encoding: "utf8",
    env: {
      PATH: process.env.PATH ?? "",
      TOPOMARE_MERGIN_GATE_INTERNAL_STAGE: "archived-v1",
    },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /archived gate received an invalid private root/u);
  assert.doesNotMatch(result.stderr, /Docker|Compose/u);
});

test("retained reports are created once with mode 0600 and never overwrite", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "mergin-gate-report-test."));
  try {
    const source = join(workspace, "source.json");
    const replacement = join(workspace, "replacement.json");
    const destination = join(workspace, "report.json");
    const symlinkDestination = join(workspace, "report-link.json");
    const symlinkTarget = join(workspace, "symlink-target.json");
    await Promise.all([
      writeFile(source, '{"first":true}\n', { mode: 0o600 }),
      writeFile(replacement, '{"second":true}\n', { mode: 0o600 }),
      writeFile(symlinkTarget, "preserve\n", { mode: 0o600 }),
    ]);
    await Promise.all([chmod(source, 0o600), chmod(replacement, 0o600)]);

    publishReportExclusive(source, destination);
    assert.equal(await readFile(destination, "utf8"), '{"first":true}\n');
    assert.equal((await stat(destination)).mode & 0o777, 0o600);
    assert.throws(() => publishReportExclusive(replacement, destination), /publication failed/u);
    assert.equal(await readFile(destination, "utf8"), '{"first":true}\n');

    await symlink(symlinkTarget, symlinkDestination);
    assert.throws(
      () => publishReportExclusive(replacement, symlinkDestination),
      /publication failed/u,
    );
    assert.equal(await readFile(symlinkTarget, "utf8"), "preserve\n");
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
