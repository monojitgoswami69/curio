import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { getPostgresSslConfig } from '../src/lib/server/db';

describe('PostgreSQL TLS configuration', () => {
  test('disables TLS only for supported local development hosts', () => {
    for (const host of ['localhost', '127.0.0.1', 'db', 'postgres']) {
      assert.equal(getPostgresSslConfig(`postgresql://user:pass@${host}:5432/app`), false);
    }
    assert.equal(getPostgresSslConfig('postgresql://user:pass@[::1]:5432/app'), false);
  });

  test('verifies certificates for non-Neon remote PostgreSQL providers', () => {
    assert.deepEqual(
      getPostgresSslConfig('postgresql://user:pass@db.example.org:5432/app'),
      { rejectUnauthorized: true }
    );
  });

  test('does not downgrade TLS for absent or malformed connection strings', () => {
    assert.deepEqual(getPostgresSslConfig(''), { rejectUnauthorized: true });
    assert.deepEqual(getPostgresSslConfig('not-a-database-url'), { rejectUnauthorized: true });
  });
});
