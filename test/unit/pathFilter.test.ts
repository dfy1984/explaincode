import { strict as assert } from 'node:assert';
import { isExcludedRelPath } from '../../src/context/pathFilter';

const patterns = [
  '**/node_modules/**',
  '**/.env*',
  '**/*.min.*',
  '**/package-lock.json',
  '**/dist/**'
];

describe('path filter', () => {
  it('excludes vendor, secret, minified and build paths', () => {
    assert.equal(isExcludedRelPath('node_modules/pkg/index.ts', patterns), true);
    assert.equal(isExcludedRelPath('src/node_modules/pkg/index.ts', patterns), true);
    assert.equal(isExcludedRelPath('.env', patterns), true);
    assert.equal(isExcludedRelPath('config/.env.local', patterns), true);
    assert.equal(isExcludedRelPath('public/app.min.js', patterns), true);
    assert.equal(isExcludedRelPath('package-lock.json', patterns), true);
    assert.equal(isExcludedRelPath('dist/out.js', patterns), true);
  });

  it('keeps normal workspace files', () => {
    assert.equal(isExcludedRelPath('src/main.ts', patterns), false);
    assert.equal(isExcludedRelPath('py/app/service.py', patterns), false);
    assert.equal(isExcludedRelPath('src/node_modules.ts', patterns), false);
  });
});
