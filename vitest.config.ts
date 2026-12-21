import {defineConfig} from 'vitest/config';

// The release checks also run web tests from the repository root.
export default defineConfig({
  test: {server: {deps: {inline: [/@topomare\/(?:rockexplorer|ui|rockdb-web-ui)\//]}}},
});
