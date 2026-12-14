import path from 'node:path';
import type { ImportSpec, OutlineSymbol } from '../../types';
import type { LanguageAdapter, ResolutionContext } from '../languageAdapter';
import { findBraceEndLine, indentWidth, positionAt, tryExtensions } from './util';

const GENERIC_EXTENSIONS = ['.ts', '.js', '.py', '.java', '.go', '.rs', '.c', '.h', '.cpp', '.hpp', '.cs', '.rb', '.php'];

export class GenericAdapter implements LanguageAdapter {
  readonly id = 'generic';
  readonly extensions: string[] = [];
  readonly languageIds: string[] = [];

  extractImports(text: string): ImportSpec[] {
    const specs: ImportSpec[] = [];
    const pattern = /(?:import\s+[^;\n]*?from\s*["']([^"']+)["']|require\s*\(\s*["']([^"']+)["']\s*\)|#include\s*[<"]([^>"]+)[>"]|^\s*import\s+["']([^"']+)["'])/gm;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      const moduleValue = match[1] ?? match[2] ?? match[3] ?? match[4];
      if (!moduleValue) {
        continue;
      }
      const moduleIndex = match.index + match[0].indexOf(moduleValue);
      const position = positionAt(text, moduleIndex);
      specs.push({
        raw: match[0].trim(),
        module: moduleValue,
        symbols: [],
        line: position.line,
        character: position.character,
        kind: match[3] ? 'include' : 'import'
      });
    }
    return specs;
  }

  resolveImport(spec: ImportSpec, fromRelPath: string, context: ResolutionContext): string | undefined {
    if (!spec.module.startsWith('.')) {
      return undefined;
    }
    const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromRelPath), spec.module));
    return tryExtensions(base, GENERIC_EXTENSIONS, context.files);
  }

  fallbackOutline(text: string): OutlineSymbol[] {
    const lines = text.replace(/\r\n/g, '\n').split('\n');
    const symbols: OutlineSymbol[] = [];
    const seen = new Set<string>();
    const pattern = /^([ \t]*)(?:(?:export|public|private|protected|static|async|def|fn|func|function)\s+)*(class|interface|struct|enum|function|def|fn|func)\s+([A-Za-z_$][\w$]*)/gm;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      const startLine = text.slice(0, match.index).split('\n').length;
      const key = `${match[3]}:${startLine}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      symbols.push({
        name: match[3],
        kind: match[2],
        startLine,
        endLine: findBraceEndLine(lines, startLine - 1),
        depth: Math.min(4, Math.floor(indentWidth(match[1]) / 4))
      });
    }
    return symbols;
  }
}
