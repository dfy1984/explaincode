import { minimatch } from 'minimatch';

export function isExcludedRelPath(relPath: string, patterns: readonly string[]): boolean {
  const normalized = relPath.replace(/\\/g, '/').replace(/^\.\//, '');
  return patterns.some((pattern) => {
    const candidate = pattern.startsWith('/') ? pattern.slice(1) : pattern;
    try {
      return minimatch(normalized, candidate, { dot: true });
    } catch {
      return false;
    }
  });
}
