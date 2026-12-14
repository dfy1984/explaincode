import * as vscode from 'vscode';
import { mergedExcludes } from '../config';
import { Logger } from '../logger';
import type {
  ContextBundle,
  DependencyContext,
  ExplainCodeConfig,
  ImportSpec,
  OutlineSymbol,
  ReverseDependencyContext,
  TargetChunk,
  TextSegment
} from '../types';
import { textHash } from '../cache/hash';
import {
  buildOverviewSegments,
  estimateTokens,
  segmentsToText,
  selectDependencies,
  shouldChunkTarget,
  splitTargetIntoChunks,
  type DependencyCandidate
} from './budget';
import { getAdapterForLanguageId, getAdapterForRelPath, isIndexableRelPath } from './languageAdapter';
import { isExcludedRelPath } from './pathFilter';
import { collectProjectMeta } from './projectMeta';
import { getDocumentOutline } from './symbolOutline';
import { WorkspaceIndexManager, type ProjectIndex } from './workspaceIndex';

const MAX_DEPENDENCY_BYTES = 256 * 1024;
const DEFINITION_TIMEOUT_MS = 1500;
const REFERENCE_TIMEOUT_MS = 1200;

function normalizeRelPath(value: string): string {
  return value.replace(/\\/g, '/').replace(/^\.\//, '');
}

function segmentText(segments: readonly TextSegment[]): string {
  return segmentsToText(segments);
}

function withTimeout<T>(promise: Thenable<T>, milliseconds: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), milliseconds);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(undefined);
      }
    );
  });
}

function locationsFromDefinition(result: unknown): vscode.Uri[] {
  if (!result) {
    return [];
  }
  const items = Array.isArray(result) ? result : [result];
  const uris: vscode.Uri[] = [];
  for (const item of items) {
    if (item instanceof vscode.Location) {
      uris.push(item.uri);
    } else if (item && typeof item === 'object' && 'targetUri' in item) {
      const targetUri = (item as { targetUri?: vscode.Uri }).targetUri;
      if (targetUri) {
        uris.push(targetUri);
      }
    }
  }
  return uris;
}

function isInsideFolder(uri: vscode.Uri, folder: vscode.WorkspaceFolder): boolean {
  const root = folder.uri.path.replace(/\/$/, '');
  return uri.scheme === folder.uri.scheme && uri.path.startsWith(`${root}/`);
}

function relPathFor(uri: vscode.Uri): string {
  return normalizeRelPath(vscode.workspace.asRelativePath(uri, false));
}

function signatureOnlyText(lines: readonly string[], outline: readonly OutlineSymbol[]): string {
  const parts = lines.filter((line) =>
    /^\s*(?:package|import|from|using|#include|require)\b/.test(line)
  );
  for (const symbol of outline.slice(0, 120)) {
    const line = lines[symbol.startLine - 1];
    if (line && !parts.includes(line)) {
      parts.push(line);
    }
  }
  return parts.join('\n');
}

async function readWorkspaceText(uri: vscode.Uri): Promise<{ text: string; hash: string } | undefined> {
  try {
    const stat = await vscode.workspace.fs.stat(uri);
    if (stat.type !== vscode.FileType.File || stat.size > MAX_DEPENDENCY_BYTES) {
      return undefined;
    }
    const bytes = await vscode.workspace.fs.readFile(uri);
    if (bytes.includes(0)) {
      return undefined;
    }
    const text = Buffer.from(bytes).toString('utf8');
    return { text, hash: textHash(text) };
  } catch {
    return undefined;
  }
}

export class ContextHarness {
  constructor(
    private readonly indexManager: WorkspaceIndexManager,
    private readonly logger: Logger
  ) {}

  async build(
    document: vscode.TextDocument,
    config: ExplainCodeConfig,
    token: vscode.CancellationToken
  ): Promise<ContextBundle> {
    const rawText = document.getText();
    const normalizedText = rawText.replace(/\r\n/g, '\n');
    const lines = normalizedText.split('\n');
    const contentHash = textHash(rawText);
    const folder = vscode.workspace.getWorkspaceFolder(document.uri);
    const relPath = folder ? relPathFor(document.uri) : document.uri.fsPath || document.uri.path;
    const adapter = getAdapterForLanguageId(document.languageId);
    const excludePatterns = mergedExcludes(config);

    const [outlineResult, projectMeta] = await Promise.all([
      getDocumentOutline(document, adapter),
      collectProjectMeta(document)
    ]);
    if (token.isCancellationRequested) {
      throw new vscode.CancellationError();
    }

    const imports = adapter.extractImports(normalizedText);
    const index = folder ? await this.indexManager.get(folder, token) : undefined;
    if (token.isCancellationRequested) {
      throw new vscode.CancellationError();
    }

    const resolvedImports = new Map<string, { line: number; symbols: Set<string> }>();
    const externalImports = new Set<string>();

    for (const spec of imports) {
      const resolvedUri = await this.resolveDefinition(document, spec, folder, excludePatterns);
      let targetPath: string | undefined;
      if (resolvedUri) {
        targetPath = folder ? relPathFor(resolvedUri) : undefined;
      }
      if (!targetPath && index) {
        targetPath = adapter.resolveImport(spec, relPath, {
          files: index.files,
          javaClasses: index.javaClasses
        });
      }
      if (
        targetPath &&
        isIndexableRelPath(targetPath) &&
        targetPath !== relPath &&
        !isExcludedRelPath(targetPath, excludePatterns)
      ) {
        const existing = resolvedImports.get(targetPath) ?? { line: spec.line, symbols: new Set<string>() };
        existing.line = Math.min(existing.line, spec.line);
        for (const symbol of spec.symbols) {
          existing.symbols.add(symbol);
        }
        resolvedImports.set(targetPath, existing);
      } else if (!spec.module.startsWith('.') && !spec.module.startsWith('/')) {
        externalImports.add(spec.module);
      }
    }

    // Java files often use types from the same package without an import.
    if (document.languageId === 'java' && index) {
      const targetInfo = index.files.get(relPath);
      const packageName =
        targetInfo?.packageName ?? adapter.buildIndexInfo?.(normalizedText, relPath)?.packageName;
      if (packageName) {
        const ownTypes = new Set<string>();
        const declared = /\b(?:class|interface|enum|record)\s+([A-Za-z_$][\w$]*)/g;
        let declaredMatch: RegExpExecArray | null;
        while ((declaredMatch = declared.exec(normalizedText)) !== null) {
          ownTypes.add(declaredMatch[1]);
        }
        const typePattern = /\b[A-Z][A-Za-z0-9_$]*\b/g;
        let typeMatch: RegExpExecArray | null;
        let added = 0;
        while ((typeMatch = typePattern.exec(normalizedText)) !== null && added < 12) {
          const name = typeMatch[0];
          if (ownTypes.has(name)) {
            continue;
          }
          const dependency = index.javaClasses.get(`${packageName}.${name}`);
          if (
            !dependency ||
            dependency === relPath ||
            resolvedImports.has(dependency) ||
            isExcludedRelPath(dependency, excludePatterns)
          ) {
            continue;
          }
          const line = normalizedText.slice(0, typeMatch.index).split('\n').length;
          resolvedImports.set(dependency, { line, symbols: new Set([name]) });
          added += 1;
        }
      }
    }

    const candidates: DependencyCandidate[] = [];
    const targetImports: Array<{ relPath: string; line: number }> = [];
    let dependencyIndex = 0;
    for (const [depRelPath, info] of resolvedImports) {
      if (dependencyIndex >= config.context.maxDependencyFiles) {
        break;
      }
      if (!folder || isExcludedRelPath(depRelPath, excludePatterns)) {
        continue;
      }
      const depUri = vscode.Uri.joinPath(folder.uri, ...depRelPath.split('/'));
      const read = await readWorkspaceText(depUri);
      if (!read) {
        continue;
      }
      const depAdapter = getAdapterForRelPath(depRelPath);
      const depOutline = depAdapter.fallbackOutline(read.text);
      const content = config.context.sendDependencyContent
        ? read.text
        : signatureOnlyText(read.text.replace(/\r\n/g, '\n').split('\n'), depOutline);
      candidates.push({
        relPath: depRelPath,
        fullText: content,
        contentHash: read.hash,
        outline: depOutline,
        symbolsUsed: [...info.symbols]
      });
      targetImports.push({ relPath: depRelPath, line: info.line });
      dependencyIndex += 1;
    }

    const reverseDependencies = config.context.includeReverseDependencies && folder && index
      ? await this.collectReverseDependencies(
          document,
          outlineResult.symbols,
          folder,
          index,
          relPath,
          excludePatterns,
          token
        )
      : [];

    const targetTextTokens = estimateTokens(normalizedText);
    const shouldChunk = shouldChunkTarget(normalizedText, config.context.maxInputTokens);
    const chunks: TargetChunk[] | undefined = shouldChunk
      ? splitTargetIntoChunks(lines, outlineResult.symbols)
      : undefined;
    const overviewSegments = chunks ? buildOverviewSegments(lines) : undefined;

    const outlineText = outlineResult.symbols
      .map((symbol) => `${symbol.name} ${symbol.kind} ${symbol.startLine}-${symbol.endLine}`)
      .join('\n');
    const reverseText = reverseDependencies.map((dep) => `${dep.relPath}: ${dep.symbols.join(',')}`).join('\n');
    const metaText = JSON.stringify(projectMeta);
    const reserve =
      estimateTokens(outlineText) + estimateTokens(reverseText) + estimateTokens(metaText) + 1400;
    const chunkTokens = chunks && chunks.length > 0
      ? Math.max(...chunks.map((chunk) => estimateTokens(chunk.text)))
      : 0;
    const targetBudget = chunks ? Math.max(chunkTokens, estimateTokens(segmentText(overviewSegments ?? []))) : targetTextTokens;
    const dependencyBudget = Math.max(0, config.context.maxInputTokens - reserve - targetBudget - 600);
    const selection = selectDependencies(
      candidates,
      dependencyBudget,
      config.context.maxDependencyFiles
    );

    const dependencies: DependencyContext[] = selection.selected.map((dependency) => ({
      relPath: dependency.relPath,
      segments: dependency.segments,
      mode: dependency.mode,
      contentHash: dependency.contentHash,
      symbolsUsed: dependency.symbolsUsed
    }));

    let truncated = selection.truncated || resolvedImports.size > dependencies.length;
    if (chunks) {
      const covered = chunks.reduce((sum, chunk) => sum + (chunk.endLine - chunk.startLine + 1), 0);
      truncated = truncated || covered < lines.length;
    }

    const estimatedInputTokens =
      reserve + targetBudget + dependencies.reduce((sum, dep) => sum + estimateTokens(segmentsToText(dep.segments)), 0);

    this.logger.info(
      `上下文收集: ${relPath}, 大纲=${outlineResult.source}, 依赖=${dependencies.length}/${candidates.length}, ` +
        `反向依赖=${reverseDependencies.length}, 估算输入≈${estimatedInputTokens} tokens${chunks ? `, 分块=${chunks.length}` : ''}`
    );

    return {
      target: {
        uri: document.uri.toString(),
        relPath,
        languageId: document.languageId,
        text: rawText,
        lines,
        contentHash,
        lineCount: document.lineCount
      },
      outline: outlineResult.symbols,
      outlineSource: outlineResult.source,
      imports,
      targetImports,
      dependencies,
      reverseDependencies,
      externalImports: [...externalImports].slice(0, 40),
      projectMeta,
      chunks,
      budget: {
        estimatedInputTokens,
        truncated,
        indexIncomplete: index?.incomplete ?? false
      }
    };
  }

  private async resolveDefinition(
    document: vscode.TextDocument,
    spec: ImportSpec,
    folder: vscode.WorkspaceFolder | undefined,
    excludePatterns: readonly string[]
  ): Promise<vscode.Uri | undefined> {
    if (!folder) {
      return undefined;
    }
    const line = document.lineAt(Math.min(Math.max(spec.line - 1, 0), document.lineCount - 1));
    const position = new vscode.Position(line.lineNumber, Math.min(spec.character, line.text.length));
    try {
      const result = await withTimeout(
        vscode.commands.executeCommand<unknown>('vscode.executeDefinitionProvider', document.uri, position),
        DEFINITION_TIMEOUT_MS
      );
      for (const uri of locationsFromDefinition(result)) {
        if (uri.scheme !== 'file' || !isInsideFolder(uri, folder)) {
          continue;
        }
        const relPath = relPathFor(uri);
        if (
          relPath !== relPathFor(document.uri) &&
          isIndexableRelPath(relPath) &&
          !isExcludedRelPath(relPath, excludePatterns)
        ) {
          return uri;
        }
      }
    } catch {
      return undefined;
    }
    return undefined;
  }

  private async collectReverseDependencies(
    document: vscode.TextDocument,
    outline: readonly OutlineSymbol[],
    folder: vscode.WorkspaceFolder,
    index: ProjectIndex,
    targetRelPath: string,
    excludePatterns: readonly string[],
    token: vscode.CancellationToken
  ): Promise<ReverseDependencyContext[]> {
    const result = new Map<string, Set<string>>();
    for (const importer of index.importersOf(targetRelPath)) {
      if (importer !== targetRelPath && !isExcludedRelPath(importer, excludePatterns)) {
        result.set(importer, new Set<string>());
      }
    }

    const symbols = outline
      .filter((symbol) => ['class', 'interface', 'enum', 'struct', 'function', 'method'].includes(symbol.kind))
      .slice(0, 10);

    for (const symbol of symbols) {
      if (token.isCancellationRequested) {
        throw new vscode.CancellationError();
      }
      const line = document.lineAt(Math.min(Math.max(symbol.startLine - 1, 0), document.lineCount - 1));
      const indexInLine = line.text.indexOf(symbol.name);
      if (indexInLine < 0) {
        continue;
      }
      try {
        const references = await withTimeout(
          vscode.commands.executeCommand<vscode.Location[]>(
            'vscode.executeReferenceProvider',
            document.uri,
            new vscode.Position(line.lineNumber, indexInLine)
          ),
          REFERENCE_TIMEOUT_MS
        );
        if (!references) {
          continue;
        }
        for (const location of references) {
          if (location.uri.scheme !== 'file' || !isInsideFolder(location.uri, folder)) {
            continue;
          }
          const relPath = relPathFor(location.uri);
          if (relPath === targetRelPath || isExcludedRelPath(relPath, excludePatterns)) {
            continue;
          }
          const set = result.get(relPath) ?? new Set<string>();
          set.add(symbol.name);
          result.set(relPath, set);
        }
      } catch {
        // Reference providers are optional; the import graph still works.
      }
    }

    return [...result.entries()]
      .map(([relPath, symbolSet]) => ({ relPath, symbols: [...symbolSet].sort() }))
      .sort((a, b) => a.relPath.localeCompare(b.relPath))
      .slice(0, 40);
  }
}
