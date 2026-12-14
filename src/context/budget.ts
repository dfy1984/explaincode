import type { OutlineSymbol, TargetChunk, TextSegment } from '../types';

export interface DependencyCandidate {
  relPath: string;
  fullText: string;
  contentHash: string;
  outline: OutlineSymbol[];
  symbolsUsed: string[];
}

export interface SelectedDependency {
  relPath: string;
  segments: TextSegment[];
  mode: 'full' | 'excerpt';
  contentHash: string;
  symbolsUsed: string[];
}

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3.5);
}

export function segmentsToText(segments: readonly TextSegment[]): string {
  return segments.map((segment) => segment.lines.join('\n')).join('\n');
}

export function mergeSegments(segments: TextSegment[]): TextSegment[] {
  const sorted = [...segments].filter((segment) => segment.lines.length > 0).sort((a, b) => a.startLine - b.startLine);
  const merged: TextSegment[] = [];
  for (const segment of sorted) {
    const previous = merged[merged.length - 1];
    if (previous) {
      const previousEnd = previous.startLine + previous.lines.length - 1;
      if (segment.startLine <= previousEnd + 1) {
        if (segment.startLine + segment.lines.length - 1 > previousEnd) {
          const extraFrom = previousEnd - segment.startLine + 1;
          previous.lines.push(...segment.lines.slice(Math.max(extraFrom, 0)));
        }
        continue;
      }
    }
    merged.push({ startLine: segment.startLine, lines: [...segment.lines] });
  }
  return merged;
}

function segmentFromLines(lines: readonly string[], startLine: number, count: number): TextSegment {
  const start = Math.min(Math.max(startLine, 1), lines.length);
  const end = Math.min(start + count - 1, lines.length);
  return { startLine: start, lines: lines.slice(start - 1, end) };
}

export function buildDependencyExcerpt(
  fullText: string,
  outline: readonly OutlineSymbol[],
  symbolsUsed: readonly string[],
  maxChars: number
): { segments: TextSegment[]; mode: 'full' | 'excerpt' } {
  const lines = fullText.replace(/\r\n/g, '\n').split('\n');
  const fullSegment = [{ startLine: 1, lines }];
  if (lines.length <= 400 && fullText.length <= maxChars) {
    return { segments: fullSegment, mode: 'full' };
  }

  const segments: TextSegment[] = [];
  segments.push(segmentFromLines(lines, 1, 50));

  const wanted = new Set(symbolsUsed);
  for (const symbol of outline) {
    const width = wanted.has(symbol.name) ? Math.min(symbol.endLine - symbol.startLine + 1, 60) : 1;
    segments.push(segmentFromLines(lines, symbol.startLine, width));
  }

  const merged = mergeSegments(segments);
  while (merged.length > 0 && segmentsToText(merged).length > maxChars) {
    const largest = merged.reduce((best, segment, index) =>
      segment.lines.length > merged[best].lines.length ? index : best, 0);
    if (merged[largest].lines.length > 1) {
      merged[largest] = {
        startLine: merged[largest].startLine,
        lines: merged[largest].lines.slice(0, Math.max(1, Math.floor(merged[largest].lines.length * 0.6)))
      };
    } else if (merged.length > 1) {
      merged.splice(largest, 1);
    } else {
      const line = merged[largest].lines[0] ?? '';
      merged[largest] = {
        startLine: merged[largest].startLine,
        lines: [line.slice(0, Math.max(1, maxChars))]
      };
      break;
    }
  }
  return { segments: merged, mode: 'excerpt' };
}

export function selectDependencies(
  candidates: readonly DependencyCandidate[],
  budgetTokens: number,
  maxFiles: number,
  perFileMaxChars = 12000
): { selected: SelectedDependency[]; truncated: boolean } {
  let remaining = Math.max(0, budgetTokens);
  let truncated = false;
  const selected: SelectedDependency[] = [];

  for (const candidate of candidates) {
    if (selected.length >= maxFiles || remaining <= 0) {
      truncated = true;
      break;
    }
    const lines = candidate.fullText.replace(/\r\n/g, '\n').split('\n');
    const fullTokens = estimateTokens(candidate.fullText);
    if (lines.length <= 400 && fullTokens <= remaining) {
      selected.push({
        relPath: candidate.relPath,
        segments: [{ startLine: 1, lines }],
        mode: 'full',
        contentHash: candidate.contentHash,
        symbolsUsed: candidate.symbolsUsed
      });
      remaining -= fullTokens;
      continue;
    }

    const maxChars = Math.min(perFileMaxChars, Math.max(400, Math.floor(remaining * 3.5)));
    const excerpt = buildDependencyExcerpt(candidate.fullText, candidate.outline, candidate.symbolsUsed, maxChars);
    const tokens = estimateTokens(segmentsToText(excerpt.segments));
    if (tokens > remaining) {
      truncated = true;
      continue;
    }
    selected.push({
      relPath: candidate.relPath,
      segments: excerpt.segments,
      mode: excerpt.mode,
      contentHash: candidate.contentHash,
      symbolsUsed: candidate.symbolsUsed
    });
    remaining -= tokens;
    truncated = truncated || excerpt.mode !== 'full';
  }

  return { selected, truncated };
}

export function buildOverviewSegments(lines: readonly string[]): TextSegment[] {
  if (lines.length <= 180) {
    return [{ startLine: 1, lines: [...lines] }];
  }
  return mergeSegments([
    segmentFromLines(lines, 1, 120),
    segmentFromLines(lines, lines.length - 40, 41)
  ]);
}

export function splitTargetIntoChunks(
  lines: readonly string[],
  outline: readonly OutlineSymbol[],
  maxLines = 500,
  maxChunks = 8
): TargetChunk[] | undefined {
  if (lines.length <= maxLines) {
    return undefined;
  }

  const boundaries = outline
    .filter((symbol) => symbol.depth === 0)
    .map((symbol) => symbol.startLine)
    .filter((line) => line > 1)
    .sort((a, b) => a - b);

  const ranges: Array<{ startLine: number; endLine: number }> = [];
  let start = 1;
  while (start <= lines.length) {
    const naturalEnd = Math.min(start + maxLines - 1, lines.length);
    let end = naturalEnd;
    if (naturalEnd < lines.length) {
      let boundary: number | undefined;
      for (const candidate of boundaries) {
        if (candidate > start && candidate <= naturalEnd + 1) {
          boundary = candidate;
        }
      }
      if (boundary && boundary - 1 >= start) {
        end = boundary - 1;
      }
    }
    ranges.push({ startLine: start, endLine: end });
    start = end + 1;
  }

  const limited = ranges.slice(0, maxChunks);
  return limited.map((range) => ({
    startLine: range.startLine,
    endLine: range.endLine,
    text: lines.slice(range.startLine - 1, range.endLine).join('\n')
  }));
}

export function shouldChunkTarget(text: string, maxInputTokens: number): boolean {
  return estimateTokens(text) > maxInputTokens * 0.5;
}
