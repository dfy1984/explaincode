import path from 'node:path';

export interface Position {
  line: number;
  character: number;
}

export function positionAt(text: string, index: number): Position {
  const before = text.slice(0, Math.max(index, 0));
  const lines = before.split(/\r?\n/);
  return {
    line: lines.length,
    character: lines[lines.length - 1].length
  };
}

export function normalizeRelPath(value: string): string {
  return value.replace(/\\/g, '/').replace(/^\.\//, '');
}

export function findBraceEndLine(lines: readonly string[], startIndex: number): number {
  let depth = 0;
  let started = false;
  let inBlockComment = false;
  let quote: string | undefined;
  let escaped = false;

  for (let index = startIndex; index < lines.length; index += 1) {
    const line = lines[index];
    let inLineComment = false;

    for (let offset = 0; offset < line.length; offset += 1) {
      const char = line[offset];
      const next = line[offset + 1];

      if (inLineComment) {
        break;
      }
      if (inBlockComment) {
        if (char === '*' && next === '/') {
          inBlockComment = false;
          offset += 1;
        }
        continue;
      }
      if (quote) {
        if (escaped) {
          escaped = false;
          continue;
        }
        if (char === '\\') {
          escaped = true;
          continue;
        }
        if (char === quote) {
          quote = undefined;
        }
        continue;
      }
      if (char === '/' && next === '/') {
        inLineComment = true;
        break;
      }
      if (char === '/' && next === '*') {
        inBlockComment = true;
        offset += 1;
        continue;
      }
      if (char === '"' || char === "'" || char === '`') {
        quote = char;
        continue;
      }
      if (char === '{') {
        depth += 1;
        started = true;
      } else if (char === '}') {
        depth -= 1;
        if (started && depth === 0) {
          return index + 1;
        }
      }
    }
  }

  return started ? lines.length : startIndex + 1;
}

export function indentWidth(line: string): number {
  const match = /^[ \t]*/.exec(line);
  if (!match) {
    return 0;
  }
  return match[0].replace(/\t/g, '    ').length;
}

export function findIndentEndLine(lines: readonly string[], startIndex: number): number {
  const indent = indentWidth(lines[startIndex] ?? '');
  let last = startIndex;
  for (let index = startIndex + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.trim().length === 0) {
      continue;
    }
    if (indentWidth(line) <= indent) {
      break;
    }
    last = index;
  }
  return last + 1;
}

export function stripLeadingDots(moduleName: string): { level: number; rest: string } {
  const match = /^(\.+)(.*)$/.exec(moduleName);
  if (!match) {
    return { level: 0, rest: moduleName };
  }
  return { level: match[1].length, rest: match[2] };
}

export function tryExtensions(
  base: string,
  extensions: readonly string[],
  files: ReadonlyMap<string, unknown>
): string | undefined {
  const normalized = normalizeRelPath(base);
  if (files.has(normalized)) {
    return normalized;
  }

  const withExtensions = new Set<string>();
  for (const extension of extensions) {
    withExtensions.add(`${normalized}${extension}`);
    withExtensions.add(path.posix.join(normalized, `index${extension}`));
  }

  if (normalized.endsWith('.js')) {
    withExtensions.add(`${normalized.slice(0, -3)}.ts`);
    withExtensions.add(`${normalized.slice(0, -3)}.tsx`);
    withExtensions.add(`${normalized.slice(0, -3)}.d.ts`);
  }
  if (normalized.endsWith('.jsx')) {
    withExtensions.add(`${normalized.slice(0, -4)}.tsx`);
  }

  for (const candidate of withExtensions) {
    if (files.has(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

export function findSuffixMatch(modulePath: string, files: ReadonlyMap<string, unknown>): string | undefined {
  const target = normalizeRelPath(modulePath);
  const suffix = `/${target}`;
  let best: string | undefined;
  for (const candidate of files.keys()) {
    if (candidate === target || candidate.endsWith(suffix)) {
      if (!best || candidate.length < best.length) {
        best = candidate;
      }
    }
  }
  return best;
}
