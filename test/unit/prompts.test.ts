import { strict as assert } from 'node:assert';
import { buildSystemPrompt, buildUserPrompt } from '../../src/llm/prompts';
import { textHash } from '../../src/cache/hash';
import type { ContextBundle } from '../../src/types';

function bundle(): ContextBundle {
  const lines = ['import { greet } from "./util";', 'export function run() {', '  const value = greet();', '  return value;', '}'];
  return {
    target: {
      uri: 'file:///workspace/src/main.ts',
      relPath: 'src/main.ts',
      languageId: 'typescript',
      text: lines.join('\n'),
      lines,
      contentHash: textHash(lines.join('\n')),
      lineCount: lines.length
    },
    outline: [
      { name: 'run', kind: 'function', startLine: 2, endLine: 5, depth: 0 }
    ],
    outlineSource: 'lsp',
    imports: [],
    targetImports: [{ relPath: 'src/util.ts', line: 1 }],
    dependencies: [
      {
        relPath: 'src/util.ts',
        mode: 'full',
        contentHash: 'abc',
        symbolsUsed: ['greet'],
        segments: [{ startLine: 1, lines: ['export function greet() {', '  return "hello";', '}'] }]
      }
    ],
    reverseDependencies: [{ relPath: 'src/index.ts', symbols: ['run'] }],
    externalImports: [],
    projectMeta: {
      type: 'TypeScript/JavaScript',
      manifests: [{ path: 'package.json', excerpt: '{"name":"demo"}' }],
      readmeExcerpt: '# Demo',
      entryHints: ['main: src/index.ts']
    },
    budget: {
      estimatedInputTokens: 100,
      truncated: false,
      indexIncomplete: false
    }
  };
}

describe('prompts', () => {
  it('builds a native-language system prompt with data boundaries', () => {
    const system = buildSystemPrompt('zh-CN');
    assert.match(system, /简体中文/);
    assert.match(system, /XML/);
    assert.match(system, /JSON/);
  });

  it('builds a full prompt with all context sections', () => {
    const prompt = buildUserPrompt(bundle(), 'full');
    assert.match(prompt, /<project_meta type="TypeScript\/JavaScript">/);
    assert.match(prompt, /<target_file path="src\/main.ts"/);
    assert.match(prompt, /2 \| export function run/);
    assert.match(prompt, /<dependency path="src\/util.ts"/);
    assert.match(prompt, /<reverse_dependencies>/);
    assert.match(prompt, /fileOverview/);
    assert.match(prompt, /lineAnnotations/);
  });

  it('uses overview and chunk modes for large files', () => {
    const overview = buildUserPrompt(bundle(), 'overview');
    assert.match(overview, /本次只生成文件级理解/);
    assert.doesNotMatch(overview, /lineAnnotations 只标注/);

    const annotations = buildUserPrompt(bundle(), 'annotations', {
      startLine: 2,
      endLine: 5,
      text: 'export function run() {\n  const value = greet();\n  return value;\n}'
    });
    assert.match(annotations, /本次只分析第 2-5 行/);
    assert.match(annotations, /2 \| export function run/);
    assert.match(annotations, /methods/);
  });
});
