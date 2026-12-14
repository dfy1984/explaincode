import path from 'node:path';
import type { ImportSpec, OutlineSymbol } from '../../types';
import type { LanguageAdapter, ResolutionContext } from '../languageAdapter';
import { findBraceEndLine, indentWidth, positionAt, tryExtensions } from './util';

const TS_EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.d.ts'];

const CONTROL_KEYWORDS = new Set([
  'if',
  'for',
  'while',
  'switch',
  'catch',
  'return',
  'new',
  'else',
  'do',
  'try',
  'with',
  'function'
]);

function extractSymbols(statement: string, moduleValue: string): string[] {
  const moduleIndex = statement.indexOf(moduleValue);
  const prefix = moduleIndex >= 0 ? statement.slice(0, moduleIndex) : statement;
  const symbols = new Set<string>();

  const named = /\{([^}]*)\}/.exec(prefix);
  if (named) {
    for (const part of named[1].split(',')) {
      const cleaned = part.replace(/\btype\s+/g, '').trim();
      if (!cleaned) {
        continue;
      }
      const pieces = cleaned.split(/\s+as\s+/);
      const name = pieces[0].trim();
      if (name) {
        symbols.add(name);
      }
    }
  }

  const namespace = /\*\s+as\s+([A-Za-z_$][\w$]*)/.exec(prefix);
  if (namespace) {
    symbols.add(namespace[1]);
  }

  const defaultImport = /\bimport\s+(?:type\s+)?([A-Za-z_$][\w$]*)\s*(?:,|\s+from|\s*$)/.exec(prefix);
  if (defaultImport) {
    symbols.add(defaultImport[1]);
  }

  return [...symbols].filter((name) => name !== 'from' && name !== 'type');
}

function collectStatementImports(text: string): ImportSpec[] {
  const specs: ImportSpec[] = [];
  const starts = /(?:^|\n)[ \t]*(?:import|export)\b/g;
  let match: RegExpExecArray | null;

  while ((match = starts.exec(text)) !== null) {
    const start = match.index + (match[0].startsWith('\n') ? 1 : 0);
    const rest = text.slice(start);
    const semicolon = rest.indexOf(';');
    const end = semicolon >= 0 ? Math.min(semicolon + 1, 2000) : Math.min(rest.length, 2000);
    const statement = rest.slice(0, end);

    const keyword = /^\s*(import|export)\b/.exec(statement)?.[1];
    const fromMatch = /\bfrom\s*["']([^"']+)["']/.exec(statement);
    if (keyword === 'export' && !fromMatch) {
      continue;
    }
    const moduleMatch = fromMatch ?? /["']([^"']+)["']/.exec(statement);
    if (!moduleMatch) {
      continue;
    }
    const moduleValue = moduleMatch[1];
    const moduleOffset = moduleMatch.index + moduleMatch[0].indexOf(moduleValue);
    const position = positionAt(text, start + moduleOffset);
    const kind: ImportSpec['kind'] = keyword === 'export' ? 'export-from' : 'import';

    specs.push({
      raw: statement.trim(),
      module: moduleValue,
      symbols: extractSymbols(statement, moduleValue),
      line: position.line,
      character: position.character,
      kind
    });
  }

  return specs;
}

function collectRuntimeImports(text: string): ImportSpec[] {
  const specs: ImportSpec[] = [];
  const pattern = /(?:import\s*\(\s*["']([^"']+)["']\s*\)|require\s*\(\s*["']([^"']+)["']\s*\))/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const moduleValue = match[1] ?? match[2];
    if (!moduleValue) {
      continue;
    }
    const moduleIndex = match.index + match[0].indexOf(moduleValue);
    const position = positionAt(text, moduleIndex);
    specs.push({
      raw: match[0],
      module: moduleValue,
      symbols: [],
      line: position.line,
      character: position.character,
      kind: match[1] ? 'dynamic' : 'require'
    });
  }
  return specs;
}

function dedupe(specs: ImportSpec[]): ImportSpec[] {
  const seen = new Set<string>();
  const result: ImportSpec[] = [];
  for (const spec of specs) {
    const key = `${spec.line}:${spec.module}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    result.push(spec);
  }
  return result.sort((a, b) => a.line - b.line || a.character - b.character);
}

export class TsJsAdapter implements LanguageAdapter {
  readonly id = 'tsjs';
  readonly extensions = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'];
  readonly languageIds = ['typescript', 'typescriptreact', 'javascript', 'javascriptreact'];

  extractImports(text: string): ImportSpec[] {
    return dedupe([...collectStatementImports(text), ...collectRuntimeImports(text)]);
  }

  resolveImport(spec: ImportSpec, fromRelPath: string, context: ResolutionContext): string | undefined {
    if (!spec.module.startsWith('.')) {
      return undefined;
    }
    const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromRelPath), spec.module));
    return tryExtensions(base, TS_EXTENSIONS, context.files);
  }

  fallbackOutline(text: string): OutlineSymbol[] {
    const lines = text.replace(/\r\n/g, '\n').split('\n');
    const symbols: OutlineSymbol[] = [];
    const seen = new Set<string>();
    const push = (symbol: OutlineSymbol) => {
      const key = `${symbol.name}:${symbol.startLine}`;
      if (!seen.has(key) && symbol.name && symbol.startLine >= 1) {
        seen.add(key);
        symbols.push(symbol);
      }
    };

    const declarations =
      /^([ \t]*)(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(class|interface|enum|namespace|module|function)\s+([A-Za-z_$][\w$]*)/gm;
    let match: RegExpExecArray | null;
    while ((match = declarations.exec(text)) !== null) {
      const startLine = text.slice(0, match.index).split('\n').length;
      if (match[2] === 'function' && !/\{/.test(lines[startLine - 1] ?? '')) {
        const end = findBraceEndLine(lines, startLine - 1);
        push({
          name: match[3],
          kind: match[2],
          startLine,
          endLine: end,
          depth: 0
        });
        continue;
      }
      push({
        name: match[3],
        kind: match[2],
        startLine,
        endLine: findBraceEndLine(lines, startLine - 1),
        depth: 0
      });
    }

    const arrows =
      /^([ \t]*)(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/gm;
    while ((match = arrows.exec(text)) !== null) {
      const startLine = text.slice(0, match.index).split('\n').length;
      push({
        name: match[2],
        kind: 'function',
        startLine,
        endLine: findBraceEndLine(lines, startLine - 1),
        depth: Math.floor(indentWidth(match[1]) / 2)
      });
    }

    const methods =
      /^([ \t]+)(?:(?:public|private|protected|static|async|readonly|override|get|set|abstract)\s+)*([A-Za-z_$][\w$]*)\s*\([^;{}]*\)\s*(?::\s*[^{]+)?\{/gm;
    while ((match = methods.exec(text)) !== null) {
      const name = match[2];
      if (CONTROL_KEYWORDS.has(name)) {
        continue;
      }
      const startLine = text.slice(0, match.index).split('\n').length;
      push({
        name,
        kind: name === 'constructor' ? 'constructor' : 'method',
        startLine,
        endLine: findBraceEndLine(lines, startLine - 1),
        depth: Math.min(4, Math.floor(indentWidth(match[1]) / 2))
      });
    }

    return symbols.sort((a, b) => a.startLine - b.startLine || b.endLine - a.endLine);
  }
}
