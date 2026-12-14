import * as vscode from 'vscode';
import { mergedExcludes, readConfig } from '../config';
import { Logger } from '../logger';
import type { ImportSpec } from '../types';
import {
  getAdapterForRelPath,
  isIndexableRelPath,
  languageIdForRelPath,
  SUPPORTED_SOURCE_GLOB,
  type IndexedFileLite,
  type ResolutionContext
} from './languageAdapter';

const MAX_FILE_BYTES = 256 * 1024;
const INDEX_TTL_MS = 5 * 60 * 1000;

export interface IndexedFile extends IndexedFileLite {
  uri: vscode.Uri;
  imports: ImportSpec[];
  referencedTypes: string[];
  resolvedImports: Array<{ relPath: string; line: number }>;
}

export interface ProjectIndex {
  folderUri: string;
  files: ReadonlyMap<string, IndexedFile>;
  reverse: ReadonlyMap<string, ReadonlySet<string>>;
  javaClasses: ReadonlyMap<string, string>;
  incomplete: boolean;
  builtAt: number;
  importersOf(relPath: string): string[];
  directDependenciesOf(relPath: string): Array<{ relPath: string; line: number }>;
}

interface CachedIndex {
  index: ProjectIndex;
  builtAt: number;
}

function normalizeRelPath(value: string): string {
  return value.replace(/\\/g, '/').replace(/^\.\//, '');
}

function braceGlob(patterns: readonly string[]): string | undefined {
  const unique = [...new Set(patterns.filter(Boolean))];
  if (unique.length === 0) {
    return undefined;
  }
  return `{${unique.join(',')}}`;
}

function javaReferencedTypes(text: string): string[] {
  const found = new Set<string>();
  const pattern = /\b[A-Z][A-Za-z0-9_$]*\b/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null && found.size < 200) {
    found.add(match[0]);
  }
  return [...found];
}

function javaDeclaredTypes(text: string): Set<string> {
  const found = new Set<string>();
  const pattern = /\b(?:class|interface|enum|record)\s+([A-Za-z_$][\w$]*)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    found.add(match[1]);
  }
  return found;
}

async function mapLimit<T, R>(items: readonly T[], limit: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await worker(items[index]);
    }
  });
  await Promise.all(runners);
  return results;
}

export class WorkspaceIndexManager {
  private readonly cache = new Map<string, CachedIndex>();

  constructor(private readonly logger: Logger) {}

  async get(folder: vscode.WorkspaceFolder, token?: vscode.CancellationToken): Promise<ProjectIndex> {
    const key = folder.uri.toString();
    const cached = this.cache.get(key);
    if (cached && Date.now() - cached.builtAt < INDEX_TTL_MS) {
      return cached.index;
    }
    const index = await this.build(folder, token);
    this.cache.set(key, { index, builtAt: Date.now() });
    return index;
  }

  invalidate(uri: vscode.Uri): void {
    const folder = vscode.workspace.getWorkspaceFolder(uri);
    if (folder) {
      this.cache.delete(folder.uri.toString());
    }
  }

  clear(): void {
    this.cache.clear();
  }

  private async build(folder: vscode.WorkspaceFolder, token?: vscode.CancellationToken): Promise<ProjectIndex> {
    const config = readConfig();
    const workspaceExcludes: string[] = [];
    const filesConfig = vscode.workspace.getConfiguration('files').get<Record<string, boolean>>('exclude', {});
    const searchConfig = vscode.workspace.getConfiguration('search').get<Record<string, boolean>>('exclude', {});
    for (const [pattern, enabled] of Object.entries(filesConfig)) {
      if (enabled) {
        workspaceExcludes.push(pattern);
      }
    }
    for (const [pattern, enabled] of Object.entries(searchConfig)) {
      if (enabled) {
        workspaceExcludes.push(pattern);
      }
    }

    const excludeGlob = braceGlob([...mergedExcludes(config), ...workspaceExcludes]);
    const uris = await vscode.workspace.findFiles(SUPPORTED_SOURCE_GLOB, excludeGlob, config.context.maxIndexedFiles, token);
    if (token?.isCancellationRequested) {
      throw new vscode.CancellationError();
    }

    const incomplete = uris.length >= config.context.maxIndexedFiles;
    const readResults = await mapLimit(uris, 12, async (uri) => {
      if (token?.isCancellationRequested) {
        throw new vscode.CancellationError();
      }
      const relPath = normalizeRelPath(vscode.workspace.asRelativePath(uri, false));
      const languageId = languageIdForRelPath(relPath);
      if (!languageId || !isIndexableRelPath(relPath)) {
        return undefined;
      }
      try {
        const stat = await vscode.workspace.fs.stat(uri);
        if (stat.type !== vscode.FileType.File || stat.size > MAX_FILE_BYTES) {
          return undefined;
        }
        const bytes = await vscode.workspace.fs.readFile(uri);
        if (bytes.includes(0)) {
          return undefined;
        }
        const text = Buffer.from(bytes).toString('utf8');
        const adapter = getAdapterForRelPath(relPath);
        const info = adapter.buildIndexInfo?.(text, relPath) ?? {};
        const file: IndexedFile = {
          relPath,
          uri,
          languageId,
          packageName: info.packageName,
          className: info.className,
          imports: adapter.extractImports(text),
          referencedTypes: languageId === 'java' ? javaReferencedTypes(text) : [],
          resolvedImports: []
        };
        return { file, text, adapter, declaredTypes: languageId === 'java' ? javaDeclaredTypes(text) : new Set<string>() };
      } catch (error) {
        if (error instanceof vscode.CancellationError) {
          throw error;
        }
        this.logger.warn(`索引文件失败: ${relPath}`);
        return undefined;
      }
    });

    const parsed = readResults.filter((value): value is NonNullable<typeof value> => value !== undefined);
    const files = new Map<string, IndexedFile>();
    for (const entry of parsed) {
      files.set(entry.file.relPath, entry.file);
    }

    const liteFiles = new Map<string, IndexedFileLite>();
    const javaClasses = new Map<string, string>();
    for (const file of files.values()) {
      liteFiles.set(file.relPath, file);
      if (file.languageId === 'java' && file.packageName && file.className) {
        javaClasses.set(`${file.packageName}.${file.className}`, file.relPath);
      } else if (file.languageId === 'java' && file.className) {
        javaClasses.set(file.className, file.relPath);
      }
    }

    const resolutionContext: ResolutionContext = { files: liteFiles, javaClasses };
    const reverse = new Map<string, Set<string>>();
    const addReverse = (target: string, importer: string) => {
      if (target === importer) {
        return;
      }
      let set = reverse.get(target);
      if (!set) {
        set = new Set<string>();
        reverse.set(target, set);
      }
      set.add(importer);
    };

    for (const entry of parsed) {
      const adapter = entry.adapter;
      for (const spec of entry.file.imports) {
        const resolved = adapter.resolveImport(spec, entry.file.relPath, resolutionContext);
        if (resolved && resolved !== entry.file.relPath && files.has(resolved)) {
          entry.file.resolvedImports.push({ relPath: resolved, line: spec.line });
          addReverse(resolved, entry.file.relPath);
        }
      }
    }

    const javaByQualifiedName = new Map<string, IndexedFile>();
    for (const entry of parsed) {
      const file = entry.file;
      if (file.languageId !== 'java' || !file.className) {
        continue;
      }
      const qualified = file.packageName ? `${file.packageName}.${file.className}` : file.className;
      javaByQualifiedName.set(qualified, file);
    }
    for (const entry of parsed) {
      const file = entry.file;
      if (file.languageId !== 'java' || !file.packageName) {
        continue;
      }
      for (const type of file.referencedTypes) {
        if (entry.declaredTypes.has(type)) {
          continue;
        }
        const target = javaByQualifiedName.get(`${file.packageName}.${type}`);
        if (target && target.relPath !== file.relPath) {
          addReverse(target.relPath, file.relPath);
        }
      }
    }

    this.logger.info(
      `工作区索引完成: ${folder.name}, ${files.size} 个文件${incomplete ? '（达到上限，可能不完整）' : ''}`
    );

    return {
      folderUri: folder.uri.toString(),
      files,
      reverse,
      javaClasses,
      incomplete,
      builtAt: Date.now(),
      importersOf(relPath: string): string[] {
        return [...(reverse.get(relPath) ?? new Set<string>())].sort();
      },
      directDependenciesOf(relPath: string): Array<{ relPath: string; line: number }> {
        return [...(files.get(relPath)?.resolvedImports ?? [])];
      }
    };
  }
}
