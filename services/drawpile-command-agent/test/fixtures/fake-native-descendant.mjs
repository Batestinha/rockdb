#!/usr/bin/env node
import { spawn } from "node:child_process";

const descendant = spawn(process.execPath, [
  "-e",
  "process.title='tm-native-child';setTimeout(() => {}, 10000)",
], {
  stdio: ["ignore", 1, 2],
});
descendant.unref();
process.stdout.write(
  JSON.stringify({
    schemaVersion: 1,
    operation: "provision",
    status: "succeeded",
    drawpileSessionUlid: "01j5a7b8c9d0e1f2g3h4jkmnpq",
    photoLayerId: 1,
  }),
  () => process.exit(0),
);
