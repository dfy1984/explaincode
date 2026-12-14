import { strict as assert } from 'node:assert';
import { makeAnchor } from '../../src/cache/anchors';
import { cacheFileName, cacheKey } from '../../src/cache/cacheKey';
import { parseCachedExplanation } from '../../src/cache/cacheSchema';
import { hashLines, normalizeEol, sha256, textHash } from '../../src/cache/hash';
import type { CachedExplanation } from '../../src/types';

function validCache(): CachedExplanation {
  const lines = ['line one', 'line two'];
  return {
    schemaVersion: 1,
    promptVersion: 1,
    generatedAt: new Date(0).toISOString(),
    provider: 'test',
    model: 'mock',
    language: 'zh-CN',
    target: {
      uri: 'file:///workspace/src/a.ts',
      relPath: 'src/a.ts',
      contentHash: textHash(lines.join('\n')),
      lineCount: 2
    },
    overview: 'overview',
    roleInProject: 'role',
    dependencies: [],
    usages: [],
    targetImports: [],
    annotations: [
      {
        id: 'line:1',
        kind: 'line',
        startLine: 1,
        endLine: 1,
        text: 'first',
        anchor: makeAnchor(lines, 1, 1)
      }
    ],
    contextMeta: {
      includedFiles: [],
      externalImports: [],
      truncated: false,
      indexIncomplete: false,
      outlineSource: 'fallback'
    }
  };
}

describe('cache primitives', () => {
  it('normalizes line endings and hashes consistently', () => {
    assert.equal(normalizeEol('a\r\nb'), 'a\nb');
    assert.equal(textHash('a\r\nb'), textHash('a\nb'));
    assert.equal(hashLines(['a', 'b']), sha256('a\nb'));
  });

  it('creates stable, path-specific cache keys', () => {
    const first = cacheKey('file:///workspace', 'src/a.ts');
    assert.equal(first, cacheKey('file:///workspace', 'src\\a.ts'));
    assert.notEqual(first, cacheKey('file:///workspace', 'src/b.ts'));
    assert.notEqual(first, cacheKey('file:///other', 'src/a.ts'));
    assert.equal(cacheFileName('file:///workspace', 'src/a.ts'), `${first}.json`);
  });

  it('parses valid caches and rejects incompatible schemas', () => {
    assert.ok(parseCachedExplanation(validCache()));
    assert.equal(parseCachedExplanation({ ...validCache(), schemaVersion: 2 }), undefined);
    assert.equal(parseCachedExplanation({ nope: true }), undefined);
  });

  it('captures stable anchors and a readable sample', () => {
    const anchor = makeAnchor(['   ', '  const value = 1;'], 1, 2);
    assert.equal(anchor.hash, hashLines(['   ', '  const value = 1;']));
    assert.equal(anchor.sample, 'const value = 1;');
  });
});
