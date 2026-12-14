import { strict as assert } from 'node:assert';
import { JavaAdapter } from '../../src/context/adapters/java';
import { PythonAdapter } from '../../src/context/adapters/python';
import { TsJsAdapter } from '../../src/context/adapters/tsjs';
import type { IndexedFileLite, ResolutionContext } from '../../src/context/languageAdapter';

function files(...paths: string[]): Map<string, IndexedFileLite> {
  return new Map(
    paths.map((relPath) => [
      relPath,
      {
        relPath,
        languageId: relPath.endsWith('.py') ? 'python' : relPath.endsWith('.java') ? 'java' : 'typescript'
      }
    ])
  );
}

describe('TypeScript/JavaScript adapter', () => {
  const adapter = new TsJsAdapter();

  it('extracts static, export-from, require, dynamic and side-effect imports', () => {
    const text = [
      "import def, { a, b as c } from './util';",
      "export * from '../other';",
      "const x = require('lib');",
      "const y = import('./dyn');",
      "import './side';"
    ].join('\n');
    const specs = adapter.extractImports(text);
    const modules = specs.map((spec) => spec.module);
    assert.deepEqual(modules, ['./util', '../other', 'lib', './dyn', './side']);
    assert.deepEqual(specs[0].symbols.sort(), ['a', 'b', 'def']);
    assert.equal(specs[0].line, 1);
    assert.equal(specs[1].kind, 'export-from');
    assert.equal(specs[2].kind, 'require');
    assert.equal(specs[3].kind, 'dynamic');
  });

  it('handles multiline imports and ignores non-reexport export statements', () => {
    const text = [
      'import {',
      '  first,',
      '  second',
      "} from './multi';",
      "export const label = 'not-an-import';",
      "export { something } from './real';"
    ].join('\n');
    const specs = adapter.extractImports(text);
    assert.deepEqual(specs.map((spec) => spec.module), ['./multi', './real']);
    assert.deepEqual(specs[0].symbols.sort(), ['first', 'second']);
    assert.equal(specs[0].line, 4);
    assert.equal(specs[1].kind, 'export-from');
  });

  it('resolves relative imports with extension and index fallbacks', () => {
    const context: ResolutionContext = { files: files('src/util.ts', 'src/helpers/index.ts') };
    const spec = { raw: '', module: './util', symbols: [], line: 1, character: 0, kind: 'import' as const };
    assert.equal(adapter.resolveImport(spec, 'src/main.ts', context), 'src/util.ts');
    const nested = { ...spec, module: './helpers' };
    assert.equal(adapter.resolveImport(nested, 'src/main.ts', context), 'src/helpers/index.ts');
  });

  it('builds a fallback outline with classes and methods', () => {
    const text = [
      'export class Service {',
      '  run(input: string): string {',
      '    return input;',
      '  }',
      '}',
      'export function helper() {',
      '  return 1;',
      '}'
    ].join('\n');
    const outline = adapter.fallbackOutline(text);
    assert.ok(outline.some((symbol) => symbol.name === 'Service' && symbol.kind === 'class'));
    assert.ok(outline.some((symbol) => symbol.name === 'run' && symbol.kind === 'method'));
    assert.ok(outline.some((symbol) => symbol.name === 'helper' && symbol.kind === 'function'));
  });
});

describe('Python adapter', () => {
  const adapter = new PythonAdapter();

  it('extracts import and from-import statements', () => {
    const text = ['import os, app.core as core', 'from .service import greet, Other', 'from ..pkg.mod import value'].join('\n');
    const specs = adapter.extractImports(text);
    assert.deepEqual(specs.map((spec) => spec.module), ['os', 'app.core', '.service', '..pkg.mod']);
    const service = specs.find((spec) => spec.module === '.service');
    assert.deepEqual(service?.symbols, ['greet', 'Other']);
  });

  it('resolves relative and absolute module paths', () => {
    const context: ResolutionContext = { files: files('app/main.py', 'app/service.py', 'pkg/__init__.py', 'pkg/mod.py') };
    const relative = {
      raw: '',
      module: '.service',
      symbols: ['greet'],
      line: 1,
      character: 0,
      kind: 'from' as const
    };
    assert.equal(adapter.resolveImport(relative, 'app/main.py', context), 'app/service.py');
    const absolute = { ...relative, module: 'pkg.mod' };
    assert.equal(adapter.resolveImport(absolute, 'app/main.py', context), 'pkg/mod.py');

    const fromPackage = { ...relative, module: 'pkg', symbols: ['mod'] };
    assert.equal(adapter.resolveImport(fromPackage, 'app/main.py', context), 'pkg/mod.py');

    const fromRelativePackage = { ...relative, module: '.', symbols: ['service'] };
    assert.equal(adapter.resolveImport(fromRelativePackage, 'app/main.py', context), 'app/service.py');
  });

  it('builds an indentation-aware outline', () => {
    const text = ['class Greeter:', '    def hello(self, name):', '        return name', '', 'def top():', '    pass'].join('\n');
    const outline = adapter.fallbackOutline(text);
    const greeter = outline.find((symbol) => symbol.name === 'Greeter');
    const hello = outline.find((symbol) => symbol.name === 'hello');
    const top = outline.find((symbol) => symbol.name === 'top');
    assert.equal(greeter?.kind, 'class');
    assert.equal(hello?.startLine, 2);
    assert.equal(top?.startLine, 5);
    assert.equal(greeter?.endLine, 3);
  });
});

describe('Java adapter', () => {
  const adapter = new JavaAdapter();

  it('extracts package, imports and resolves FQCNs', () => {
    const text = [
      'package com.example.app;',
      'import com.example.util.Helper;',
      'import java.util.List;',
      'import static com.example.util.Util.make;',
      'public class App {}'
    ].join('\n');
    const info = adapter.buildIndexInfo(text, 'src/main/java/com/example/app/App.java');
    assert.equal(info.packageName, 'com.example.app');
    assert.equal(info.className, 'App');
    const specs = adapter.extractImports(text);
    assert.deepEqual(specs.map((spec) => spec.module), [
      'com.example.util.Helper',
      'java.util.List',
      'com.example.util.Util.make'
    ]);
    const context: ResolutionContext = {
      files: files('src/main/java/com/example/util/Helper.java', 'src/main/java/com/example/util/Util.java'),
      javaClasses: new Map([
        ['com.example.util.Helper', 'src/main/java/com/example/util/Helper.java'],
        ['com.example.util.Util', 'src/main/java/com/example/util/Util.java']
      ])
    };
    assert.equal(
      adapter.resolveImport(specs[0], 'src/main/java/com/example/app/App.java', context),
      'src/main/java/com/example/util/Helper.java'
    );
    assert.equal(
      adapter.resolveImport(specs[2], 'src/main/java/com/example/app/App.java', context),
      'src/main/java/com/example/util/Util.java'
    );
    assert.equal(adapter.resolveImport(specs[1], 'src/main/java/com/example/app/App.java', context), undefined);
  });

  it('builds a fallback outline with types, methods and constructors', () => {
    const text = [
      'package com.example;',
      'public class Service {',
      '  private final String name;',
      '  public Service(String name) {',
      '    this.name = name;',
      '  }',
      '  public String greet(String who) {',
      '    return who + name;',
      '  }',
      '}'
    ].join('\n');
    const outline = adapter.fallbackOutline(text);
    assert.ok(outline.some((symbol) => symbol.name === 'Service' && symbol.kind === 'class'));
    assert.ok(outline.some((symbol) => symbol.name === 'Service' && symbol.kind === 'constructor'));
    assert.ok(outline.some((symbol) => symbol.name === 'greet' && symbol.kind === 'method'));
  });
});
