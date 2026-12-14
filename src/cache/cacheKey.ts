import { sha256 } from './hash';

export function cacheKey(folderUri: string, relPath: string): string {
  return sha256(`${folderUri}\u0000${relPath.replace(/\\/g, '/')}`);
}

export function cacheFileName(folderUri: string, relPath: string): string {
  return `${cacheKey(folderUri, relPath)}.json`;
}
