#!/usr/bin/env node

import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const MAX_REPORT_BYTES = 64 * 1024 * 1024;

export function publishReportExclusive(sourcePath, destinationPath) {
  if (!isAbsolute(sourcePath) || !isAbsolute(destinationPath)) {
    throw new Error("report paths must be absolute");
  }

  let sourceDescriptor;
  let report;
  try {
    sourceDescriptor = openSync(
      sourcePath,
      constants.O_RDONLY | constants.O_NOFOLLOW,
    );
    const source = fstatSync(sourceDescriptor);
    if (
      !source.isFile() ||
      (source.mode & 0o777) !== 0o600 ||
      source.size < 1 ||
      source.size > MAX_REPORT_BYTES
    ) {
      throw new Error("source report identity is invalid");
    }
    report = readFileSync(sourceDescriptor);
  } finally {
    if (sourceDescriptor !== undefined) closeSync(sourceDescriptor);
  }

  let destinationDescriptor;
  let createdIdentity;
  try {
    destinationDescriptor = openSync(
      destinationPath,
      constants.O_WRONLY |
        constants.O_CREAT |
        constants.O_EXCL |
        constants.O_NOFOLLOW,
      0o600,
    );
    createdIdentity = fstatSync(destinationDescriptor);
    fchmodSync(destinationDescriptor, 0o600);
    writeFileSync(destinationDescriptor, report);
    fsyncSync(destinationDescriptor);
    const published = fstatSync(destinationDescriptor);
    if (!published.isFile() || (published.mode & 0o777) !== 0o600) {
      throw new Error("published report identity is invalid");
    }
  } catch {
    if (destinationDescriptor !== undefined) {
      try {
        closeSync(destinationDescriptor);
      } catch {
        // The exact created inode is checked before cleanup below.
      }
      destinationDescriptor = undefined;
    }
    if (createdIdentity !== undefined) {
      try {
        const current = lstatSync(destinationPath);
        if (
          current.isFile() &&
          current.dev === createdIdentity.dev &&
          current.ino === createdIdentity.ino
        ) {
          unlinkSync(destinationPath);
        }
      } catch {
        // A failed best-effort cleanup must not replace the publication failure.
      }
    }
    throw new Error("exclusive report publication failed");
  } finally {
    if (destinationDescriptor !== undefined) closeSync(destinationDescriptor);
  }
}

const invokedPath = process.argv[1];
if (
  invokedPath !== undefined &&
  pathToFileURL(resolve(invokedPath)).href === import.meta.url
) {
  if (process.argv.length !== 4) {
    process.stderr.write("usage: publish-report.mjs SOURCE DESTINATION\n");
    process.exitCode = 64;
  } else {
    try {
      publishReportExclusive(process.argv[2], process.argv[3]);
    } catch {
      process.stderr.write("exclusive report publication failed\n");
      process.exitCode = 1;
    }
  }
}
