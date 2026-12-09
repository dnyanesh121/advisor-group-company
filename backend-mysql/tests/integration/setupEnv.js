'use strict';

const { loadLocalEnvFile } = require('../../src/config/env');

process.env.NODE_ENV = 'test';
// Local runs read the git-ignored .env.test. CI provides variables directly.
loadLocalEnvFile('.env.test');
// Never a real SMS key in tests: tests inject fake transports explicitly.
delete process.env.FAST2SMS_API_KEY;

// Safety guard: integration tests drop and recreate tables. Refuse any database
// whose name does not clearly mark it as a disposable test database.
if (!/_test$/.test(process.env.DB_NAME || '')) {
  throw new Error('Integration tests require DB_NAME ending in "_test" (refusing to touch any other database)');
}
