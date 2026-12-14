import path from 'node:path';
import type { ImportSpec, OutlineSymbol } from '../../types';
import type { LanguageAdapter, ResolutionContext } from '../languageAdapter';
import {
  findIndentEndLine,
  findSuffixMatch,
  indentWidth,
  normalizeRelPath,
  positionAt,
  stripLeadingDots,
  tryExtensions
} from './util';

const PYTHON_EXTENSIONS = ['.py'];

function parseImportedSymbols(raw: string): string[] {
  const cleaned = raw.replace(/[()]/g, '');
  return cleaned
    .split(',')
    .map((part) => part.trim().replace(/\\$/, '').trim())
    .filter(Boolean)
    .map((part) => part.split(/\s+as\s+/)[0].trim())
    .filter((part) => /^[A-Za-z_]\w*$/.test(part));
}

export class PythonAdapter implements LanguageAdapter {
  readonly id = 'python';
  readonly extensions = ['.py'];
  readonly languageIds = ['python'];

  extractImports(text: string): ImportSpec[] {
    const specs: ImportSpec[] = [];
    const seen = new Set<string>();

    const importPattern = /^([ \t]*)import\s+([^\n#]+)/gm;
    let match: RegExpExecArray | null;
    while ((match = importPattern.exec(text)) !== null) {
      const content = match[2];
      const baseIndex = match.index + match[0].indexOf(content);
      let searchFrom = 0;
      for (const part of content.split(',')) {
        const trimmed = part.trim();
        if (!trimmed) {
          searchFrom += part.length + 1;
          continue;
        }
        const moduleValue = trimmed.split(/\s+as\s+/)[0].trim();
        const offset = content.indexOf(trimmed, searchFrom);
        searchFrom = offset + trimmed.length + 1;
        if (!moduleValue) {
          continue;
        }
        const position = positionAt(text, baseIndex + offset);
        const key = `${position.line}:${moduleValue}`;
        if (seen.has(key)) {
          continue;
        }
        seen.add(key);
        specs.push({
          raw: match[0].trim(),
          module: moduleValue,
          symbols: [],
          line: position.line,
          character: position.character,
          kind: 'import'
        });
      }
    }

    const fromPattern = /^([ \t]*)from\s+([.\w]+)\s+import\s+([^\n#]+)/gm;
    while ((match = fromPattern.exec(text)) !== null) {
      const moduleValue = match[2];
      if (!moduleValue) {
        continue;
      }
      const moduleIndex = match.index + match[0].indexOf(moduleValue);
      const position = positionAt(text, moduleIndex);
      const key = `${position.line}:${moduleValue}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      specs.push({
        raw: match[0].trim(),
        module: moduleValue,
        symbols: parseImportedSymbols(match[3]),
        line: position.line,
        character: position.character,
        kind: 'from'
      });
    }

    return specs.sort((a, b) => a.line - b.line || a.character - b.character);
  }

  resolveImport(spec: ImportSpec, fromRelPath: string, context: ResolutionContext): string | undefined {
    const { level, rest } = stripLeadingDots(spec.module);
    if (level > 0) {
      let base = path.posix.dirname(fromRelPath);
      for (let index = 1; index < level; index += 1) {
        base = path.posix.dirname(base);
      }
      if (rest) {
        const joined = normalizeRelPath(path.posix.join(base, rest.replace(/\./g, '/')));
        const resolved = tryExtensions(joined, PYTHON_EXTENSIONS, context.files);
        if (resolved) {
          return resolved;
        }
      } else {
        for (const symbol of spec.symbols) {
          const candidate = normalizeRelPath(path.posix.join(base, `${symbol}.py`));
          if (context.files.has(candidate)) {
            return candidate;
          }
        }
        const packageInit = normalizeRelPath(path.posix.join(base, '__init__.py'));
        if (context.files.has(packageInit)) {
          return packageInit;
        }
      }
      return undefined;
    }

    const modulePath = spec.module.replace(/\./g, '/');
    if (spec.kind === 'from') {
      for (const symbol of spec.symbols) {
        const submodule = normalizeRelPath(path.posix.join(modulePath, `${symbol}.py`));
        const resolved = context.files.has(submodule)
          ? submodule
          : findSuffixMatch(submodule, context.files);
        if (resolved) {
          return resolved;
        }
      }
    }
    const direct = tryExtensions(modulePath, PYTHON_EXTENSIONS, context.files);
    if (direct) {
      return direct;
    }
    return findSuffixMatch(`${modulePath}.py`, context.files) ?? findSuffixMatch(`${modulePath}/__init__.py`, context.files);
  }

  fallbackOutline(text: string): OutlineSymbol[] {
    const lines = text.replace(/\r\n/g, '\n').split('\n');
    const symbols: OutlineSymbol[] = [];
    const seen = new Set<string>();
    const pattern = /^([ \t]*)(async\s+)?(def|class)\s+([A-Za-z_]\w*)/gm;
    let match: RegExpExecArray | null;

    while ((match = pattern.exec(text)) !== null) {
      const startLine = text.slice(0, match.index).split('\n').length;
      const endLine = findIndentEndLine(lines, startLine - 1);
      const key = `${match[4]}:${startLine}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      symbols.push({
        name: match[4],
        kind: match[3] === 'class' ? 'class' : 'function',
        startLine,
        endLine,
        depth: Math.min(4, Math.floor(indentWidth(match[1]) / 4))
      });
    }

    return symbols.sort((a, b) => a.startLine - b.startLine || b.endLine - a.endLine);
  }
}
