import path from 'node:path';
import type { ImportSpec, OutlineSymbol } from '../types';
import { GenericAdapter } from './adapters/generic';
import { JavaAdapter } from './adapters/java';
import { PythonAdapter } from './adapters/python';
import { TsJsAdapter } from './adapters/tsjs';

export interface IndexedFileLite {
  relPath: string;
  languageId: string;
  packageName?: string;
  className?: string;
}

export interface ResolutionContext {
  files: ReadonlyMap<string, IndexedFileLite>;
  javaClasses?: ReadonlyMap<string, string>;
}

export interface LanguageAdapter {
  readonly id: string;
  readonly extensions: string[];
  readonly languageIds: string[];
  extractImports(text: string): ImportSpec[];
  fallbackOutline(text: string): OutlineSymbol[];
  resolveImport(spec: ImportSpec, fromRelPath: string, context: ResolutionContext): string | undefined;
  buildIndexInfo?(text: string, relPath: string): { packageName?: string; className?: string };
}

const tsjs = new TsJsAdapter();
const python = new PythonAdapter();
const java = new JavaAdapter();
const generic = new GenericAdapter();

export const SUPPORTED_SOURCE_GLOB = '**/*.{ts,tsx,js,jsx,mjs,cjs,py,java}';

const EXTENSION_LANGUAGE: Record<string, string> = {
  '.ts': 'typescript',
  '.mts': 'typescript',
  '.cts': 'typescript',
  '.tsx': 'typescriptreact',
  '.js': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.jsx': 'javascriptreact',
  '.py': 'python',
  '.java': 'java'
};

export function getAdapterForLanguageId(languageId: string): LanguageAdapter {
  if (tsjs.languageIds.includes(languageId)) {
    return tsjs;
  }
  if (python.languageIds.includes(languageId)) {
    return python;
  }
  if (java.languageIds.includes(languageId)) {
    return java;
  }
  return generic;
}

export function getAdapterForRelPath(relPath: string): LanguageAdapter {
  const extension = path.posix.extname(relPath).toLowerCase();
  if (extension === '.py') {
    return python;
  }
  if (extension === '.java') {
    return java;
  }
  if (extension in EXTENSION_LANGUAGE) {
    return tsjs;
  }
  return generic;
}

export function languageIdForRelPath(relPath: string): string | undefined {
  return EXTENSION_LANGUAGE[path.posix.extname(relPath).toLowerCase()];
}

export function isIndexableRelPath(relPath: string): boolean {
  return languageIdForRelPath(relPath) !== undefined;
}
