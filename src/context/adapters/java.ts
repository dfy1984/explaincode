import type { ImportSpec, OutlineSymbol } from '../../types';
import type { LanguageAdapter, ResolutionContext } from '../languageAdapter';
import { findBraceEndLine, indentWidth, positionAt } from './util';

const EXTERNAL_PREFIXES = ['java.', 'javax.', 'jakarta.', 'sun.', 'jdk.', 'com.sun.'];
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
  'throw',
  'assert',
  'synchronized'
]);

export class JavaAdapter implements LanguageAdapter {
  readonly id = 'java';
  readonly extensions = ['.java'];
  readonly languageIds = ['java'];

  extractImports(text: string): ImportSpec[] {
    const specs: ImportSpec[] = [];
    const seen = new Set<string>();
    const pattern = /^[ \t]*import\s+(static\s+)?([\w.*]+)\s*;/gm;
    let match: RegExpExecArray | null;

    while ((match = pattern.exec(text)) !== null) {
      const moduleValue = match[2];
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
        symbols: moduleValue.split('.').filter(Boolean).slice(-1),
        line: position.line,
        character: position.character,
        kind: 'import'
      });
    }
    return specs;
  }

  buildIndexInfo(text: string, relPath: string): { packageName?: string; className?: string } {
    const packageMatch = /^[ \t]*package\s+([\w.]+)\s*;/m.exec(text);
    const classMatch =
      /(?:^|\n)[ \t]*(?:(?:public|protected|private|final|abstract|sealed|non-sealed)\s+)*(?:class|interface|enum|record)\s+([A-Za-z_$][\w$]*)/.exec(
        text
      );
    const fileName = relPath.split('/').pop()?.replace(/\.java$/, '');
    return {
      packageName: packageMatch?.[1],
      className: classMatch?.[1] ?? fileName
    };
  }

  resolveImport(spec: ImportSpec, _fromRelPath: string, context: ResolutionContext): string | undefined {
    if (!context.javaClasses || spec.module.endsWith('.*')) {
      return undefined;
    }
    if (EXTERNAL_PREFIXES.some((prefix) => spec.module.startsWith(prefix))) {
      return undefined;
    }

    const candidates = [spec.module];
    let current = spec.module;
    while (current.includes('.')) {
      current = current.slice(0, current.lastIndexOf('.'));
      candidates.push(current);
    }
    for (const candidate of candidates) {
      const resolved = context.javaClasses.get(candidate);
      if (resolved) {
        return resolved;
      }
    }
    return undefined;
  }

  fallbackOutline(text: string): OutlineSymbol[] {
    const lines = text.replace(/\r\n/g, '\n').split('\n');
    const symbols: OutlineSymbol[] = [];
    const seen = new Set<string>();
    const push = (symbol: OutlineSymbol) => {
      if (!symbol.name) {
        return;
      }
      const key = `${symbol.name}:${symbol.startLine}`;
      if (!seen.has(key)) {
        seen.add(key);
        symbols.push(symbol);
      }
    };

    const types =
      /^([ \t]*)(?:(?:public|protected|private|final|abstract|sealed|non-sealed|static)\s+)*(class|interface|enum|record)\s+([A-Za-z_$][\w$]*)/gm;
    let match: RegExpExecArray | null;
    while ((match = types.exec(text)) !== null) {
      const startLine = text.slice(0, match.index).split('\n').length;
      push({
        name: match[3],
        kind: match[2],
        startLine,
        endLine: findBraceEndLine(lines, startLine - 1),
        depth: Math.min(4, Math.floor(indentWidth(match[1]) / 4))
      });
    }

    const constructors =
      /^([ \t]+)(?:public|protected|private)\s+([A-Za-z_$][\w$]*)\s*\([^;{}]*\)\s*(?:throws\s+[^{]+)?\{/gm;
    while ((match = constructors.exec(text)) !== null) {
      const startLine = text.slice(0, match.index).split('\n').length;
      push({
        name: match[2],
        kind: 'constructor',
        startLine,
        endLine: findBraceEndLine(lines, startLine - 1),
        depth: Math.min(4, Math.floor(indentWidth(match[1]) / 4))
      });
    }

    const methods =
      /^([ \t]+)(?:(?:public|protected|private|static|final|abstract|synchronized|native|default|strictfp)\s+)*(?:<[^>\n]+>\s*)?([A-Za-z_$][\w$<>\[\],.? ]*?)\s+([A-Za-z_$][\w$]*)\s*\([^;{}]*\)\s*(?:throws\s+[^{]+)?\{/gm;
    while ((match = methods.exec(text)) !== null) {
      const name = match[3];
      if (CONTROL_KEYWORDS.has(name)) {
        continue;
      }
      const startLine = text.slice(0, match.index).split('\n').length;
      push({
        name,
        kind: 'method',
        startLine,
        endLine: findBraceEndLine(lines, startLine - 1),
        depth: Math.min(4, Math.floor(indentWidth(match[1]) / 4)),
        detail: match[2].trim()
      });
    }

    return symbols.sort((a, b) => a.startLine - b.startLine || b.endLine - a.endLine);
  }
}
