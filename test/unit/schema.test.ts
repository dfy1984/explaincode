import { strict as assert } from 'node:assert';
import {
  FullResponseSchema,
  mergeAnnotations,
  normalizeAnnotations,
  normalizeFull,
  parseJsonFromText,
  toJsonSchema
} from '../../src/llm/schema';
import type { OutlineSymbol } from '../../src/types';

const lines = ['function foo() {', '  const x = 1;', '  return x;', '}', 'function bar() {', '  return 2;', '}'];
const outline: OutlineSymbol[] = [
  { name: 'foo', kind: 'function', startLine: 1, endLine: 4, depth: 0 },
  { name: 'bar', kind: 'function', startLine: 5, endLine: 7, depth: 0 }
];

describe('response normalization', () => {
  it('snaps method ranges to the outline and drops invalid lines', () => {
    const result = normalizeAnnotations(
      {
        methods: [{ name: 'foo', startLine: 2, endLine: 9, explanation: '执行 foo' }],
        lineAnnotations: [
          { line: 2, explanation: '状态' },
          { line: 999, explanation: '越界' },
          { line: 2, explanation: '重复' }
        ],
        variables: [{ name: 'x', line: 2, role: '保存状态' }]
      },
      lines,
      outline,
      80
    );
    assert.equal(result.methods[0].startLine, 1);
    assert.equal(result.methods[0].endLine, 4);
    assert.equal(result.lineAnnotations.length, 1);
    assert.equal(result.lineAnnotations[0].explanation, '状态 重复');
    assert.equal(result.variables[0].name, 'x');
  });

  it('filters dependencies and usages to paths actually provided', () => {
    const result = normalizeFull(
      {
        fileOverview: '文件目的',
        roleInProject: '工程角色',
        dependencies: [
          { path: './src/util.ts', summary: '工具', usedFor: '调用函数' },
          { path: 'src/fake.ts', summary: '伪造', usedFor: '无' }
        ],
        usages: [
          { path: 'src/index.ts', symbols: ['foo'], note: '入口' },
          { path: 'src/unknown.ts', symbols: [], note: '未知' }
        ],
        methods: [{ name: 'bar', startLine: 5, endLine: 7, explanation: '执行 bar' }],
        lineAnnotations: [{ line: 6, explanation: '返回常量' }],
        variables: []
      },
      lines,
      outline,
      new Set(['src/util.ts']),
      new Set(['src/index.ts']),
      80
    );
    assert.equal(result.dependencies.length, 1);
    assert.equal(result.dependencies[0].path, 'src/util.ts');
    assert.equal(result.usages.length, 1);
    assert.equal(result.methods[0].name, 'bar');
    assert.equal(result.lineAnnotations[0].line, 6);
  });

  it('converts the full schema to JSON schema without errors', () => {
    const jsonSchema = toJsonSchema(FullResponseSchema) as { type?: string };
    assert.equal(jsonSchema.type, 'object');
  });

  it('parses fenced JSON and prose-wrapped JSON', () => {
    assert.deepEqual(parseJsonFromText('```json\n{"a":1}\n```'), { a: 1 });
    assert.deepEqual(parseJsonFromText('结果如下：{"a":2} 结束'), { a: 2 });
    assert.throws(() => parseJsonFromText('no json'));
  });

  it('merges chunk annotation drafts without duplicate methods', () => {
    const merged = mergeAnnotations(
      [
        {
          methods: [{ name: 'foo', startLine: 1, endLine: 4, explanation: 'a' }],
          lineAnnotations: [{ line: 2, explanation: 'first' }],
          variables: []
        },
        {
          methods: [{ name: 'foo', startLine: 1, endLine: 4, explanation: 'b' }],
          lineAnnotations: [{ line: 2, explanation: 'second' }],
          variables: []
        }
      ],
      80
    );
    assert.equal(merged.methods.length, 1);
    assert.equal(merged.lineAnnotations[0].explanation, 'first second');
  });
});
