import { constants as fsConstants } from "node:fs";
import { lstat, open, readFile, realpath } from "node:fs/promises";
import { isAbsolute, join, normalize, relative, sep } from "node:path";

function pathContains(ancestor, path) {
  return ancestor === sep ? path.startsWith(sep) :
    path === ancestor || path.startsWith(`${ancestor}${sep}`);
}

function pathsOverlap(left, right) {
  return pathContains(left, right) || pathContains(right, left);
}

function decodeMountInfoPath(value, requireAbsolute) {
  const decoded = value.replace(/\\(040|011|012|134)/gu, (_match, octal) =>
    String.fromCodePoint(Number.parseInt(octal, 8)));
  if (decoded.includes("\\") || (requireAbsolute && !isAbsolute(decoded)) ||
      normalize(decoded) !== decoded) {
    throw new Error("mountinfo contains a non-canonical path");
  }
  return decoded;
}

function parseLinuxMountInfo(value) {
  if (Buffer.byteLength(value, "utf8") > 4 * 1024 * 1024) {
    throw new Error("mountinfo exceeds its bounded size");
  }
  const entries = value.trimEnd().split("\n").filter(Boolean).map((line) => {
    const fields = line.split(" ");
    const separator = fields.indexOf("-");
    if (separator < 6 || fields.length < separator + 4 || !/^[1-9][0-9]*$/u.test(fields[0]) ||
        !/^[0-9]+:[0-9]+$/u.test(fields[2])) {
      throw new Error("mountinfo contains a malformed entry");
    }
    return {
      mountId: fields[0],
      device: fields[2],
      root: decodeMountInfoPath(fields[3], false),
      mountPoint: decodeMountInfoPath(fields[4], true),
    };
  });
  if (entries.length === 0 || new Set(entries.map((entry) => entry.mountId)).size !== entries.length) {
    throw new Error("mountinfo is empty or has duplicate mount IDs");
  }
  return entries;
}

function backingIdentityForPath(path, entries) {
  const candidates = entries.filter((entry) => pathContains(entry.mountPoint, path));
  const maximum = Math.max(...candidates.map((entry) => entry.mountPoint.length), -1);
  const deepest = candidates.filter((entry) => entry.mountPoint.length === maximum);
  if (deepest.length !== 1) throw new Error(`path has no unique deepest mountinfo entry: ${path}`);
  const mount = deepest[0];
  const suffix = relative(mount.mountPoint, path);
  if (suffix.startsWith(`..${sep}`) || suffix === "..") {
    throw new Error(`path escapes its mountinfo entry: ${path}`);
  }
  const backingPath = suffix === "" ? mount.root : normalize(join(mount.root, suffix));
  if (!isAbsolute(backingPath) || !pathContains(mount.root, backingPath)) {
    throw new Error(`path has an invalid mountinfo backing identity: ${path}`);
  }
  const namespaceAliases = entries.filter((entry) =>
    entry.device === mount.device && pathContains(entry.root, backingPath)).map((entry) => {
    const alias = normalize(join(entry.mountPoint, relative(entry.root, backingPath)));
    if (!isAbsolute(alias) || !pathContains(entry.mountPoint, alias)) {
      throw new Error(`mountinfo produces an invalid namespace alias for: ${path}`);
    }
    return alias;
  });
  if (namespaceAliases.length === 0) {
    throw new Error(`path has no mountinfo namespace alias: ${path}`);
  }
  return [...new Set(namespaceAliases)].sort();
}

export async function assertMountAwarePathsDisjoint(paths, suppliedMountInfo) {
  const entries = parseLinuxMountInfo(
    suppliedMountInfo ?? await readFile("/proc/self/mountinfo", "utf8"),
  );
  const identities = await Promise.all(paths.map(async (path) => {
    if (typeof path !== "string" || !isAbsolute(path) || normalize(path) !== path ||
        await realpath(path) !== path) {
      throw new Error(`bind path is not canonical: ${path}`);
    }
    const before = await lstat(path, { bigint: true });
    if (before.isSymbolicLink() || (!before.isFile() && !before.isDirectory())) {
      throw new Error(`bind path is not a regular file or directory: ${path}`);
    }
    const handle = await open(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW |
      (before.isDirectory() ? fsConstants.O_DIRECTORY : 0));
    try {
      const after = await handle.stat({ bigint: true });
      if (before.dev !== after.dev || before.ino !== after.ino ||
          before.isDirectory() !== after.isDirectory() || before.isFile() !== after.isFile()) {
        throw new Error(`bind path changed while its mount identity was inspected: ${path}`);
      }
      return {
        path,
        descriptorDevice: after.dev.toString(),
        descriptorInode: after.ino.toString(),
        namespaceAliases: backingIdentityForPath(path, entries),
      };
    } finally {
      await handle.close();
    }
  }));
  for (let index = 0; index < identities.length; index += 1) {
    for (let other = index + 1; other < identities.length; other += 1) {
      const left = identities[index];
      const right = identities[other];
      if ((left.descriptorDevice === right.descriptorDevice &&
           left.descriptorInode === right.descriptorInode) ||
          left.namespaceAliases.some((leftAlias) =>
            right.namespaceAliases.some((rightAlias) => pathsOverlap(leftAlias, rightAlias)))) {
        throw new Error(`bind paths alias the same backing tree: ${left.path} and ${right.path}`);
      }
    }
  }
}
