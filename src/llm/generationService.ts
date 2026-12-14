import * as vscode from 'vscode';
import { CacheStore } from '../cache/cacheStore';
import { makeAnchor } from '../cache/anchors';
import { textHash } from '../cache/hash';
import { isLocalUrl, readConfig } from '../config';
import { ContextHarness } from '../context/contextHarness';
import { Logger } from '../logger';
import type {
  AnnotationsDraft,
  CachedAnnotation,
  CachedExplanation,
  ContextBundle,
  ExplainCodeConfig,
  OverviewDraft
} from '../types';
import { OpenAiCompatibleProvider } from './openaiCompatible';
import { buildSystemPrompt, buildUserPrompt, PROMPT_VERSION } from './prompts';
import {
  AnnotationsResponseSchema,
  FullResponseSchema,
  mergeAnnotations,
  normalizeAnnotations,
  normalizeFull,
  normalizeOverview,
  OverviewResponseSchema
} from './schema';
import { ConfigurationError, type LlmProvider, type LlmUsage } from './provider';

export const API_KEY_SECRET = 'explaincode.apiKey.openaiCompatible';

export interface GenerationHooks {
  onProgress?: (message: string) => void;
  beforeLlm?: (bundle: ContextBundle) => Promise<void>;
}

function addUsage(total: LlmUsage, next: LlmUsage | undefined): void {
  if (!next) {
    return;
  }
  total.inputTokens = (total.inputTokens ?? 0) + (next.inputTokens ?? 0);
  total.outputTokens = (total.outputTokens ?? 0) + (next.outputTokens ?? 0);
}

function uniqueId(base: string, used: Set<string>): string {
  let id = base;
  let counter = 2;
  while (used.has(id)) {
    id = `${base}#${counter}`;
    counter += 1;
  }
  used.add(id);
  return id;
}

function buildCachedAnnotations(draft: AnnotationsDraft, lines: readonly string[]): CachedAnnotation[] {
  const annotations: CachedAnnotation[] = [];
  const used = new Set<string>();

  for (const method of draft.methods) {
    annotations.push({
      id: uniqueId(`method:${method.name}:${method.startLine}`, used),
      kind: 'method',
      name: method.name,
      startLine: method.startLine,
      endLine: method.endLine,
      text: method.explanation,
      anchor: makeAnchor(lines, method.startLine, method.endLine)
    });
  }
  for (const line of draft.lineAnnotations) {
    annotations.push({
      id: uniqueId(`line:${line.line}`, used),
      kind: 'line',
      startLine: line.line,
      endLine: line.line,
      text: line.explanation,
      anchor: makeAnchor(lines, line.line, line.line)
    });
  }
  for (const variable of draft.variables) {
    annotations.push({
      id: uniqueId(`variable:${variable.name}:${variable.line}`, used),
      kind: 'variable',
      name: variable.name,
      startLine: variable.line,
      endLine: variable.line,
      text: variable.role,
      anchor: makeAnchor(lines, variable.line, variable.line)
    });
  }

  return annotations.slice(0, 200);
}

export class GenerationService {
  private providerOverride: LlmProvider | undefined;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly harness: ContextHarness,
    private readonly cacheStore: CacheStore,
    private readonly logger: Logger
  ) {}

  setProviderOverride(provider: LlmProvider | undefined): void {
    this.providerOverride = provider;
  }

  async validateConfiguration(): Promise<void> {
    await this.createProvider(readConfig());
  }

  private async createProvider(config: ExplainCodeConfig): Promise<LlmProvider> {
    if (this.providerOverride) {
      return this.providerOverride;
    }
    if (!config.llm.baseUrl || !config.llm.model) {
      throw new ConfigurationError('请先配置 OpenAI 兼容接口地址和模型名称。');
    }
    const apiKey = await this.context.secrets.get(API_KEY_SECRET);
    if (!apiKey && !isLocalUrl(config.llm.baseUrl)) {
      throw new ConfigurationError('尚未设置 API Key。');
    }
    return new OpenAiCompatibleProvider({
      baseUrl: config.llm.baseUrl,
      model: config.llm.model,
      apiKey,
      temperature: config.llm.temperature,
      maxOutputTokens: config.llm.maxOutputTokens
    });
  }

  async generate(
    document: vscode.TextDocument,
    config: ExplainCodeConfig,
    token: vscode.CancellationToken,
    hooks: GenerationHooks = {}
  ): Promise<{ cached: CachedExplanation; bundle: ContextBundle }> {
    hooks.onProgress?.('正在收集项目上下文…');
    const bundle = await this.harness.build(document, config, token);
    if (token.isCancellationRequested) {
      throw new vscode.CancellationError();
    }

    await hooks.beforeLlm?.(bundle);
    const provider = await this.createProvider(config);
    const system = buildSystemPrompt(config.language);
    const allowedDependencies = new Set(bundle.dependencies.map((dependency) => dependency.relPath));
    const allowedUsages = new Set(bundle.reverseDependencies.map((dependency) => dependency.relPath));
    const usage: LlmUsage = {};
    let responseModel = config.llm.model;

    let overview: OverviewDraft;
    let annotations: AnnotationsDraft;

    if (bundle.chunks && bundle.chunks.length > 0) {
      hooks.onProgress?.('正在调用 LLM（文件级概览）…');
      const overviewResult = await provider.generate(
        {
          system,
          prompt: buildUserPrompt(bundle, 'overview'),
          schema: OverviewResponseSchema,
          schemaName: 'explaincode_overview'
        },
        token
      );
      addUsage(usage, overviewResult.usage);
      responseModel = overviewResult.model;
      overview = normalizeOverview(overviewResult.data, allowedDependencies, allowedUsages);

      const drafts: AnnotationsDraft[] = [];
      for (let index = 0; index < bundle.chunks.length; index += 1) {
        if (token.isCancellationRequested) {
          throw new vscode.CancellationError();
        }
        const chunk = bundle.chunks[index];
        hooks.onProgress?.(`正在分析第 ${index + 1}/${bundle.chunks.length} 段…`);
        const result = await provider.generate(
          {
            system,
            prompt: buildUserPrompt(bundle, 'annotations', chunk),
            schema: AnnotationsResponseSchema,
            schemaName: 'explaincode_annotations'
          },
          token
        );
        addUsage(usage, result.usage);
        responseModel = result.model;
        drafts.push(
          normalizeAnnotations(
            result.data,
            bundle.target.lines,
            bundle.outline,
            config.generation.maxLineAnnotations,
            { startLine: chunk.startLine, endLine: chunk.endLine }
          )
        );
      }
      annotations = mergeAnnotations(drafts, config.generation.maxLineAnnotations);
    } else {
      hooks.onProgress?.('正在调用 LLM…');
      const result = await provider.generate(
        {
          system,
          prompt: buildUserPrompt(bundle, 'full'),
          schema: FullResponseSchema,
          schemaName: 'explaincode_full'
        },
        token
      );
      addUsage(usage, result.usage);
      responseModel = result.model;
      const full = normalizeFull(
        result.data,
        bundle.target.lines,
        bundle.outline,
        allowedDependencies,
        allowedUsages,
        config.generation.maxLineAnnotations
      );
      overview = {
        fileOverview: full.fileOverview,
        roleInProject: full.roleInProject,
        dependencies: full.dependencies,
        usages: full.usages
      };
      annotations = {
        methods: full.methods,
        lineAnnotations: full.lineAnnotations,
        variables: full.variables
      };
    }

    if (token.isCancellationRequested) {
      throw new vscode.CancellationError();
    }
    hooks.onProgress?.('正在校验并写入缓存…');

    const folder = vscode.workspace.getWorkspaceFolder(document.uri);
    const dependencyHashes = new Map(
      bundle.dependencies.map((dependency) => [dependency.relPath, dependency.contentHash])
    );
    const cached: CachedExplanation = {
      schemaVersion: 1,
      promptVersion: PROMPT_VERSION,
      generatedAt: new Date().toISOString(),
      provider: provider.id,
      model: responseModel,
      language: config.language,
      target: {
        uri: document.uri.toString(),
        relPath: bundle.target.relPath,
        folderUri: folder?.uri.toString(),
        contentHash: textHash(bundle.target.text),
        lineCount: bundle.target.lineCount
      },
      overview: overview.fileOverview,
      roleInProject: overview.roleInProject,
      dependencies: overview.dependencies.map((dependency) => ({
        relPath: dependency.path,
        summary: dependency.summary,
        usedFor: dependency.usedFor,
        contentHash: dependencyHashes.get(dependency.path)
      })),
      usages: overview.usages.map((usageItem) => ({
        relPath: usageItem.path,
        symbols: usageItem.symbols,
        note: usageItem.note
      })),
      targetImports: bundle.targetImports,
      annotations: buildCachedAnnotations(annotations, bundle.target.lines),
      contextMeta: {
        includedFiles: bundle.dependencies.map((dependency) => dependency.relPath),
        externalImports: bundle.externalImports,
        truncated: bundle.budget.truncated,
        indexIncomplete: bundle.budget.indexIncomplete,
        outlineSource: bundle.outlineSource
      }
    };

    await this.cacheStore.write(document.uri, cached);
    this.logger.info(
      `解释已缓存: ${bundle.target.relPath}, 注解=${cached.annotations.length}, ` +
        `输入≈${usage.inputTokens ?? '?'} tokens, 输出≈${usage.outputTokens ?? '?'} tokens`
    );
    return { cached, bundle };
  }
}
