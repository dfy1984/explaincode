import * as vscode from 'vscode';
import type { ExplainCodeConfig } from './types';

export const DEFAULT_EXCLUDES = [
  '**/node_modules/**',
  '**/.git/**',
  '**/dist/**',
  '**/build/**',
  '**/out/**',
  '**/target/**',
  '**/vendor/**',
  '**/.venv/**',
  '**/venv/**',
  '**/__pycache__/**',
  '**/.explaincode-cache/**',
  '**/*.min.*',
  '**/*.map',
  '**/*.lock',
  '**/package-lock.json',
  '**/pnpm-lock.yaml',
  '**/yarn.lock',
  '**/.env*',
  '**/*.pem',
  '**/*.key',
  '**/id_rsa*',
  '**/id_ed25519*'
];

export function readConfig(): ExplainCodeConfig {
  const config = vscode.workspace.getConfiguration('explaincode');
  return {
    language: config.get<string>('language', 'zh-CN'),
    languageIds: config.get<string[]>('languageIds', [
      'typescript',
      'typescriptreact',
      'javascript',
      'javascriptreact',
      'python',
      'java'
    ]),
    llm: {
      baseUrl: config.get<string>('llm.baseUrl', '').trim(),
      model: config.get<string>('llm.model', '').trim(),
      temperature: config.get<number>('llm.temperature', 0.2),
      maxOutputTokens: config.get<number>('llm.maxOutputTokens', 8192)
    },
    context: {
      maxInputTokens: config.get<number>('context.maxInputTokens', 48000),
      maxDependencyFiles: config.get<number>('context.maxDependencyFiles', 8),
      maxIndexedFiles: config.get<number>('context.maxIndexedFiles', 3000),
      includeReverseDependencies: config.get<boolean>('context.includeReverseDependencies', true),
      sendDependencyContent: config.get<boolean>('context.sendDependencyContent', true),
      excludes: config.get<string[]>('context.exclude', [])
    },
    display: {
      methods: config.get<'above' | 'right' | 'hover-only'>('display.methods', 'above'),
      lines: config.get<'above' | 'right' | 'hover-only'>('display.lines', 'right'),
      variables: config.get<'above' | 'right' | 'hover-only'>('display.variables', 'right'),
      maxInlineChars: config.get<number>('display.maxInlineChars', 120),
      showDependencySummaries: config.get<boolean>('display.showDependencySummaries', true)
    },
    generation: {
      maxLineAnnotations: config.get<number>('generation.maxLineAnnotations', 80)
    },
    cacheLocation: config.get<'storage' | 'workspace'>('cache.location', 'storage')
  };
}

export function isSupportedDocument(document: vscode.TextDocument, config = readConfig()): boolean {
  if (document.uri.scheme !== 'file') {
    return false;
  }
  if (!config.languageIds.includes(document.languageId)) {
    return false;
  }
  return document.lineCount > 0 && document.lineCount <= 30000;
}

export { isLocalUrl, languageLabel } from './language';

export function mergedExcludes(config = readConfig()): string[] {
  return [...new Set([...DEFAULT_EXCLUDES, ...config.context.excludes])];
}
