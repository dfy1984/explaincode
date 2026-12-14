import type { AnchorInfo, CachedAnnotation, CachedExplanation, OutlineSymbol, StaleItem, StalenessReport } from '../types';
import { hashLines, sampleLines } from './hash';

export const REANCHOR_WINDOW = 100;

export function makeAnchor(lines: readonly string[], startLine: number, endLine: number): AnchorInfo {
  const start = clampLine(startLine, lines.length);
  const end = clampLine(endLine, lines.length);
  const slice = lines.slice(start - 1, end);
  return {
    hash: hashLines(slice),
    sample: sampleLines(slice)
  };
}

export function clampLine(line: number, lineCount: number): number {
  if (!Number.isFinite(line)) {
    return 1;
  }
  return Math.min(Math.max(Math.trunc(line), 1), Math.max(lineCount, 1));
}

function anchorMatches(lines: readonly string[], startLine: number, endLine: number, hash: string): boolean {
  if (startLine < 1 || endLine > lines.length || endLine < startLine) {
    return false;
  }
  return hashLines(lines.slice(startLine - 1, endLine)) === hash;
}

function findNearby(lines: readonly string[], startLine: number, endLine: number, hash: string): { startLine: number; endLine: number } | undefined {
  const length = endLine - startLine + 1;
  if (length < 1) {
    return undefined;
  }
  const center = startLine;
  for (let distance = 1; distance <= REANCHOR_WINDOW; distance += 1) {
    for (const candidate of [center - distance, center + distance]) {
      const end = candidate + length - 1;
      if (candidate >= 1 && end <= lines.length && anchorMatches(lines, candidate, end, hash)) {
        return { startLine: candidate, endLine: end };
      }
    }
  }
  return undefined;
}

export function computeStaleness(
  cached: CachedExplanation,
  currentTextHash: string,
  currentLines: readonly string[],
  currentOutline: readonly OutlineSymbol[] = []
): StalenessReport {
  const fileChanged = cached.target.contentHash !== currentTextHash;
  const lineCount = currentLines.length;
  const outlineByName = new Map<string, OutlineSymbol>();
  for (const symbol of currentOutline) {
    if (!outlineByName.has(symbol.name)) {
      outlineByName.set(symbol.name, symbol);
    }
  }

  const items: StaleItem[] = cached.annotations.map((annotation) => {
    const oldStart = clampLine(annotation.startLine, lineCount);
    const oldEnd = clampLine(annotation.endLine, lineCount);

    if (anchorMatches(currentLines, oldStart, oldEnd, annotation.anchor.hash)) {
      return {
        id: annotation.id,
        startLine: oldStart,
        endLine: oldEnd,
        stale: false
      };
    }

    if (annotation.kind === 'method' && annotation.name) {
      const symbol = outlineByName.get(annotation.name);
      if (symbol) {
        const start = clampLine(symbol.startLine, lineCount);
        const end = clampLine(symbol.endLine, lineCount);
        if (anchorMatches(currentLines, start, end, annotation.anchor.hash)) {
          return {
            id: annotation.id,
            startLine: start,
            endLine: end,
            stale: false,
            reason: 'moved'
          };
        }
        return {
          id: annotation.id,
          startLine: start,
          endLine: end,
          stale: true,
          reason: 'changed'
        };
      }
    }

    const nearby = findNearby(currentLines, oldStart, oldEnd, annotation.anchor.hash);
    if (nearby) {
      return {
        id: annotation.id,
        startLine: nearby.startLine,
        endLine: nearby.endLine,
        stale: false,
        reason: 'moved'
      };
    }

    return {
      id: annotation.id,
      startLine: oldStart,
      endLine: oldEnd,
      stale: true,
      reason: 'lost'
    };
  });

  const lostCount = items.filter((item) => item.stale).length;
  return {
    fileChanged,
    anyStale: fileChanged || lostCount > 0,
    lostCount,
    items
  };
}

export function annotationsById(cached: CachedExplanation): Map<string, CachedAnnotation> {
  return new Map(cached.annotations.map((annotation) => [annotation.id, annotation]));
}
