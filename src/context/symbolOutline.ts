import * as vscode from 'vscode';
import type { OutlineSymbol } from '../types';
import { getAdapterForLanguageId, type LanguageAdapter } from './languageAdapter';

const INTERESTING_KINDS: Record<vscode.SymbolKind, string> = {
  [vscode.SymbolKind.File]: 'file',
  [vscode.SymbolKind.Module]: 'module',
  [vscode.SymbolKind.Namespace]: 'namespace',
  [vscode.SymbolKind.Package]: 'package',
  [vscode.SymbolKind.Class]: 'class',
  [vscode.SymbolKind.Method]: 'method',
  [vscode.SymbolKind.Property]: 'property',
  [vscode.SymbolKind.Field]: 'field',
  [vscode.SymbolKind.Constructor]: 'constructor',
  [vscode.SymbolKind.Enum]: 'enum',
  [vscode.SymbolKind.Interface]: 'interface',
  [vscode.SymbolKind.Function]: 'function',
  [vscode.SymbolKind.Variable]: 'variable',
  [vscode.SymbolKind.Constant]: 'constant',
  [vscode.SymbolKind.String]: 'string',
  [vscode.SymbolKind.Number]: 'number',
  [vscode.SymbolKind.Boolean]: 'boolean',
  [vscode.SymbolKind.Array]: 'array',
  [vscode.SymbolKind.Object]: 'object',
  [vscode.SymbolKind.Key]: 'key',
  [vscode.SymbolKind.Null]: 'null',
  [vscode.SymbolKind.EnumMember]: 'enum-member',
  [vscode.SymbolKind.Struct]: 'struct',
  [vscode.SymbolKind.Event]: 'event',
  [vscode.SymbolKind.Operator]: 'operator',
  [vscode.SymbolKind.TypeParameter]: 'type-parameter'
};

const INCLUDED = new Set([
  'module',
  'namespace',
  'package',
  'class',
  'interface',
  'enum',
  'struct',
  'function',
  'method',
  'constructor',
  'type-parameter'
]);

function flattenDocumentSymbols(symbols: readonly vscode.DocumentSymbol[], depth = 0, output: OutlineSymbol[] = []): OutlineSymbol[] {
  for (const symbol of symbols) {
    const kind = INTERESTING_KINDS[symbol.kind];
    if (INCLUDED.has(kind)) {
      output.push({
        name: symbol.name,
        kind,
        startLine: symbol.range.start.line + 1,
        endLine: symbol.range.end.line + 1,
        depth,
        detail: symbol.detail || undefined
      });
    }
    if (symbol.children && symbol.children.length > 0 && depth < 6) {
      flattenDocumentSymbols(symbol.children, depth + 1, output);
    }
  }
  return output;
}

function flattenSymbolInformation(symbols: readonly vscode.SymbolInformation[]): OutlineSymbol[] {
  const output: OutlineSymbol[] = [];
  for (const symbol of symbols) {
    const kind = INTERESTING_KINDS[symbol.kind];
    if (!INCLUDED.has(kind)) {
      continue;
    }
    output.push({
      name: symbol.name,
      kind,
      startLine: symbol.location.range.start.line + 1,
      endLine: symbol.location.range.end.line + 1,
      depth: 0
    });
  }
  return output;
}

function limitAndSort(symbols: OutlineSymbol[]): OutlineSymbol[] {
  const seen = new Set<string>();
  return symbols
    .sort((a, b) => a.startLine - b.startLine || a.depth - b.depth)
    .filter((symbol) => {
      const key = `${symbol.name}:${symbol.startLine}:${symbol.kind}`;
      if (seen.has(key)) {
        return false;
      }
      seen.add(key);
      return true;
    })
    .slice(0, 150);
}

export async function getDocumentOutline(
  document: vscode.TextDocument,
  adapter: LanguageAdapter = getAdapterForLanguageId(document.languageId)
): Promise<{ symbols: OutlineSymbol[]; source: 'lsp' | 'fallback' }> {
  try {
    const raw = await vscode.commands.executeCommand<Array<vscode.DocumentSymbol | vscode.SymbolInformation>>(
      'vscode.executeDocumentSymbolProvider',
      document.uri
    );
    if (raw && raw.length > 0) {
      const symbols = raw.some((symbol) => 'children' in symbol)
        ? flattenDocumentSymbols(raw as vscode.DocumentSymbol[])
        : flattenSymbolInformation(raw as vscode.SymbolInformation[]);
      if (symbols.length > 0) {
        return { symbols: limitAndSort(symbols), source: 'lsp' };
      }
    }
  } catch {
    // Fall through to the language adapter.
  }
  return {
    symbols: limitAndSort(adapter.fallbackOutline(document.getText())),
    source: 'fallback'
  };
}

export function getFallbackOutline(text: string, languageId: string): OutlineSymbol[] {
  return limitAndSort(getAdapterForLanguageId(languageId).fallbackOutline(text));
}
