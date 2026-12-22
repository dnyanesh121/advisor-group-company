import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AMFI_ARN, isValidArn, amfiDistributorStatement } from '../src/config/regulatory.js';
import { DISCLAIMER_MF } from '../src/js/Faqdata.js';

test('ARN format: ARN- followed by digits only', () => {
  for (const ok of ['ARN-1', 'ARN-123456', 'ARN-1234567890']) assert.equal(isValidArn(ok), true, ok);
  for (const bad of ['', 'ARN-[XXXX]', 'ARN-XXXX', 'ARN-', 'arn-123', 'ARN 123', 'ARN-12345678901', ' ARN-1', null, undefined, 123]) {
    assert.equal(isValidArn(bad), false, String(bad));
  }
});

test('configured ARN is either empty (not yet supplied) or well-formed', () => {
  assert.ok(AMFI_ARN === '' || isValidArn(AMFI_ARN));
});

test('distributor statement: with a valid ARN it is shown; otherwise omitted, never a placeholder', () => {
  assert.equal(amfiDistributorStatement('ARN-123456'), 'First Advisors is an AMFI-registered mutual fund distributor (ARN-123456).');
  assert.equal(amfiDistributorStatement(''), 'First Advisors is an AMFI-registered mutual fund distributor.');
  assert.equal(amfiDistributorStatement('ARN-[XXXX]'), 'First Advisors is an AMFI-registered mutual fund distributor.');
  assert.ok(DISCLAIMER_MF.endsWith(amfiDistributorStatement()));
  assert.ok(DISCLAIMER_MF.startsWith('Mutual fund investments are subject to market risks.'));
});

test('no placeholder text such as [XXXX] ships in the website source', () => {
  const found = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (['.js', '.jsx', '.html', '.css'].includes(extname(name)) && /\[X{2,}\]/i.test(readFileSync(full, 'utf8'))) found.push(full);
    }
  };
  walk(fileURLToPath(new URL('../src', import.meta.url)));
  walk(fileURLToPath(new URL('../public', import.meta.url)));
  assert.deepEqual(found, []);
});
