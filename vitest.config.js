import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    // Local snapshots, video workspaces and isolated installs are never test inputs.
    exclude: [...configDefaults.exclude, '**/.tmp-otaku-sync/**', '**/.otaku-backups/**', '**/.otaku-work.lock/**'],
  },
});
