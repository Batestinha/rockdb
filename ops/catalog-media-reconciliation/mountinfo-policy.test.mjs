import assert from "node:assert/strict";
import { mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { assertMountAwarePathsDisjoint } from "./mountinfo-policy.mjs";

async function fixtureDirectories() {
  const parent = await mkdtemp(join(tmpdir(), "topomare-mountinfo-policy-"));
  const left = join(parent, "left");
  const right = join(parent, "right");
  await Promise.all([mkdir(left), mkdir(right)]);
  return { left, right };
}

test("accepts disjoint paths through the filesystem root mount entry", async () => {
  const { left, right } = await fixtureDirectories();
  await assert.doesNotReject(assertMountAwarePathsDisjoint(
    [left, right],
    "1 0 0:1 / / rw - ext4 /dev/root rw",
  ));
});

test("rejects lexically distinct bind aliases of one backing ancestry", async () => {
  const { left, right } = await fixtureDirectories();
  const mountInfo = [
    "1 0 0:1 / / rw - ext4 /dev/root rw",
    `2 1 0:9 /backing/tree ${left} rw - ext4 /dev/data rw`,
    `3 1 0:9 /backing/tree/receipt ${right} rw - ext4 /dev/data rw`,
  ].join("\n");
  await assert.rejects(
    assertMountAwarePathsDisjoint([left, right], mountInfo),
    /bind paths alias the same backing tree/u,
  );
});

test("rejects an alias of a child mount nested below another bind", async () => {
  const { left, right } = await fixtureDirectories();
  const mountInfo = [
    "1 0 0:1 / / rw - ext4 /dev/root rw",
    `2 1 0:10 /child-filesystem ${join(left, "mounted-child")} rw - ext4 /dev/child rw`,
    `3 1 0:10 /child-filesystem ${right} rw - ext4 /dev/child rw`,
  ].join("\n");
  await assert.rejects(
    assertMountAwarePathsDisjoint([left, right], mountInfo),
    /bind paths alias the same backing tree/u,
  );
});

test("fails closed when no unique deepest mountinfo entry resolves a path", async () => {
  const { left } = await fixtureDirectories();
  const ambiguousMountInfo = [
    "1 0 0:1 / / rw - ext4 /dev/root rw",
    `2 1 0:9 /first ${left} rw - ext4 /dev/data rw`,
    `3 1 0:10 /second ${left} rw - ext4 /dev/other rw`,
  ].join("\n");
  await assert.rejects(
    assertMountAwarePathsDisjoint([left], ambiguousMountInfo),
    /no unique deepest mountinfo entry/u,
  );
  await assert.rejects(
    assertMountAwarePathsDisjoint([left], "1 0 0:1 / /unrelated rw - ext4 /dev/root rw"),
    /no unique deepest mountinfo entry/u,
  );
});
