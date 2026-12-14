import { strict as assert } from 'node:assert';
import { computeStaleness, makeAnchor } from '../../src/cache/anchors';
import { splitLines, textHash } from '../../src/cache/hash';
import type { CachedExplanation, OutlineSymbol } from '../../src/types';

function createCache(lines: readonly string[]): CachedExplanation {
  return {
    schemaVersion: 1,
    promptVersion: 1,
    generatedAt: new Date(0).toISOString(),
    provider: 'test',
    model: 'mock',
    language: 'zh-CN',
    target: {
      uri: 'file:///workspace/src/main.ts',
      relPath: 'src/main.ts',
      contentHash: textHash(lines.join('\n')),
      lineCount: lines.length
    },
    overview: '测试文件',
    roleInProject: '测试角色',
    dependencies: [],
    usages: [],
    targetImports: [],
    annotations: [
      {
        id: 'method:foo:2',
        kind: 'method',
        name: 'foo',
        startLine: 2,
        endLine: 4,
        text: '执行 foo',
        anchor: makeAnchor(lines, 2, 4)
      },
      {
        id: 'line:3',
        kind: 'line',
        startLine: 3,
        endLine: 3,
        text: '关键行',
        anchor: makeAnchor(lines, 3, 3)
      },
      {
        id: 'variable:x:2',
        kind: 'variable',
        name: 'x',
        startLine: 2,
        endLine: 2,
        text: '保存状态',
        anchor: makeAnchor(lines, 2, 2)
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

const outline: OutlineSymbol[] = [{ name: 'foo', kind: 'function', startLine: 2, endLine: 4, depth: 0 }];

function check(current: readonly string[], symbols: OutlineSymbol[] = outline) {
  const cache = createCache(['function foo() {', '  const x = 1;', '  return x;', '}']);
  const text = current.join('\n');
  return computeStaleness(cache, textHash(text), splitLines(text), symbols);
}

describe('staleness', () => {
  it('treats unchanged code as fresh', () => {
    const result = check(['function foo() {', '  const x = 1;', '  return x;', '}']);
    assert.equal(result.fileChanged, false);
    assert.equal(result.anyStale, false);
    assert.equal(result.lostCount, 0);
  });

  it('marks a changed method stale but keeps annotations visible', () => {
    const result = check(['function foo() {', '  const x = 2;', '  return x;', '}']);
    assert.equal(result.fileChanged, true);
    assert.equal(result.anyStale, true);
    const method = result.items.find((item) => item.id === 'method:foo:2');
    assert.equal(method?.stale, true);
    assert.equal(result.items.length, 3);
  });

  it('relocates moved annotations by anchor hash and method outline', () => {
    const moved = ['', 'function foo() {', '  const x = 1;', '  return x;', '}'];
    const movedOutline: OutlineSymbol[] = [{ name: 'foo', kind: 'function', startLine: 3, endLine: 5, depth: 0 }];
    const result = check(moved, movedOutline);
    assert.equal(result.fileChanged, true);
    const method = result.items.find((item) => item.id === 'method:foo:2');
    assert.equal(method?.startLine, 3);
    assert.equal(method?.stale, false);
    assert.equal(method?.reason, 'moved');
    const line = result.items.find((item) => item.id === 'line:3');
    assert.equal(line?.startLine, 4);
    assert.equal(line?.stale, false);
  });

  it('marks lost annotations stale and clamps display lines', () => {
    const deleted = ['function bar() {', '  return 1;', '}'];
    const result = check(deleted, []);
    assert.equal(result.fileChanged, true);
    assert.ok(result.lostCount >= 1);
    const method = result.items.find((item) => item.id === 'method:foo:2');
    assert.equal(method?.stale, true);
    assert.equal(method?.reason, 'lost');
    assert.ok((method?.startLine ?? 0) <= deleted.length);
  });
});
