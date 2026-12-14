import { createHash } from 'node:crypto';

export function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function normalizeEol(value: string): string {
  return value.replace(/\r\n/g, '\n');
}

export function textHash(value: string): string {
  return sha256(normalizeEol(value));
}

export function splitLines(value: string): string[] {
  return normalizeEol(value).split('\n');
}

export function hashLines(lines: readonly string[]): string {
  return sha256(lines.join('\n'));
}

export function sampleLines(lines: readonly string[]): string {
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length > 0) {
      return trimmed.slice(0, 80);
    }
  }
  return '';
}
