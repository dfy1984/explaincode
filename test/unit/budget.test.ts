import { strict as assert } from 'node:assert';
import {
  buildDependencyExcerpt,
  buildOverviewSegments,
  estimateTokens,
  segmentsToText,
  selectDependencies,
  splitTargetIntoChunks
} from '../../src/context/budget';
import type { OutlineSymbol } from '../../src/types';

describe('budget', () => {
  it('estimates tokens from characters', () => {
    assert.equal(estimateTokens('1234567'), 2);
    assert.equal(estimateTokens(''), 0);
  });

  it('selects full dependency files when budget allows', () => {
    const text = 'export const value = 1;\n';
    const result = selectDependencies(
      [
        {
          relPath: 'src/util.ts',
          fullText: text,
          contentHash: 'h',
          outline: [],
          symbolsUsed: ['value']
        }
      ],
      1000,
      8
    );
    assert.equal(result.selected.length, 1);
    assert.equal(result.selected[0].mode, 'full');
    assert.equal(result.truncated, false);
  });

  it('builds an excerpt for large dependency files', () => {
    const lines = Array.from({ length: 900 }, (_, index) => `line ${index + 1}`);
    const outline: OutlineSymbol[] = [{ name: 'target', kind: 'function', startLine: 700, endLine: 720, depth: 0 }];
    const excerpt = buildDependencyExcerpt(lines.join('\n'), outline, ['target'], 1200);
    assert.equal(excerpt.mode, 'excerpt');
    assert.ok(excerpt.segments.length > 1);
    assert.ok(excerpt.segments.some((segment) => segment.startLine === 700));
  });

  it('does not loop on a single extremely long dependency line', () => {
    const excerpt = buildDependencyExcerpt('x'.repeat(5000), [], [], 200);
    assert.equal(excerpt.mode, 'excerpt');
    assert.ok(segmentsToText(excerpt.segments).length <= 200);
  });

  it('splits large files into bounded chunks at symbol boundaries', () => {
    const lines = Array.from({ length: 1200 }, (_, index) => `line ${index + 1}`);
    const outline: OutlineSymbol[] = [
      { name: 'a', kind: 'function', startLine: 1, endLine: 100, depth: 0 },
      { name: 'b', kind: 'function', startLine: 400, endLine: 600, depth: 0 },
      { name: 'c', kind: 'function', startLine: 800, endLine: 1000, depth: 0 }
    ];
    const chunks = splitTargetIntoChunks(lines, outline, 500, 8);
    assert.ok(chunks);
    assert.ok(chunks.every((chunk) => chunk.endLine - chunk.startLine + 1 <= 500));
    assert.equal(chunks[0].startLine, 1);
    assert.equal(chunks[chunks.length - 1].endLine, 1200);
    assert.ok(chunks.some((chunk) => chunk.startLine === 400));
  });

  it('builds head/tail overview segments for large files', () => {
    const lines = Array.from({ length: 500 }, (_, index) => `line ${index + 1}`);
    const segments = buildOverviewSegments(lines);
    assert.equal(segments[0].startLine, 1);
    assert.equal(segments[segments.length - 1].startLine + segments[segments.length - 1].lines.length - 1, 500);
    assert.ok(segments[0].lines.length <= 120);
  });
});
