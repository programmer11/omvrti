import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    environment: 'node',
    env: { DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgres://localhost:5432/omvrti_test', LOG_LEVEL: 'silent', NODE_ENV: 'test' },
    fileParallelism: false,
  },
});
