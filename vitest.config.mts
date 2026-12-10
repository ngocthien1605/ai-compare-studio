import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    // Integration tests start real child processes (mock CLIs); Windows process start-up can be slow under load.
    testTimeout: 60000,
    hookTimeout: 60000,
    environment: 'node',
  },
});
