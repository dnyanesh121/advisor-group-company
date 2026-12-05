'use strict';

module.exports = {
  collectCoverageFrom: ['src/**/*.js'],
  coverageThreshold: { global: { branches: 80, functions: 80, lines: 80, statements: 80 } },
  projects: [
    { displayName: 'unit', testEnvironment: 'node', testMatch: ['<rootDir>/tests/unit/**/*.test.js'] },
    { displayName: 'api', testEnvironment: 'node', testMatch: ['<rootDir>/tests/api/**/*.test.js'] },
    {
      displayName: 'integration',
      testEnvironment: 'node',
      testMatch: ['<rootDir>/tests/integration/**/*.test.js'],
      setupFiles: ['<rootDir>/tests/integration/setupEnv.js'],
    },
  ],
};
