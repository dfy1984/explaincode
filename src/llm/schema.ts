import path from 'node:path';
import { z } from 'zod';
import type {
  AnnotationsDraft,
  FullDraft,
  LineDraft,
  MethodDraft,
  OutlineSymbol,
  OverviewDraft,
  VariableDraft
} from '../types';

export const OverviewResponseSchema = z.object({
  fileOverview: z.string(),
  roleInProject: z.string(),
  dependencies: z.array(
    z.object({
      path: z.string(),
      summary: z.string(),
      usedFor: z.string()
    })
  ),
  usages: z.array(
    z.object({
      path: z.string(),
      symbols: z.array(z.string()),
      note: z.string()
    })
  )
});

export const AnnotationsResponseSchema = z.object({
  methods: z.array(
    z.object({
      name: z.string(),
      startLine: z.number().int(),
      endLine: z.number().int(),
      explanation: z.string()
    })
  ),
  lineAnnotations: z.array(
    z.object({
      line: z.number().int(),
      explanation: z.string()
    })
  ),
  variables: z.array(
    z.object({
      name: z.string(),
      line: z.number().int(),
      role: z.string()
    })
  )
});

export const FullResponseSchema = z.object({
  ...OverviewResponseSchema.shape,
  ...AnnotationsResponseSchema.shape
});

export type OverviewResponse = z.infer<typeof OverviewResponseSchema>;
export type AnnotationsResponse = z.infer<typeof AnnotationsResponseSchema>;
export type FullResponse = z.infer<typeof FullResponseSchema>;

export function toJsonSchema(schema: z.ZodType<unknown>): unknown {
  return z.toJSONSchema(schema);
}

export function parseJsonFromText(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const candidate = fenced ? fenced[1] : text;
  const first = candidate.indexOf('{');
  const last = candidate.lastIndexOf('}');
  if (first < 0 || last <= first) {
    throw new Error('LLM 输出中没有找到 JSON 对象');
  }
  return JSON.parse(candidate.slice(first, last + 1)) as unknown;
}

export function normalizePath(value: string): string {
  return path.posix.normalize(value.replace(/\\/g, '/').replace(/^\.\//, ''));
}

export function matchKnownPath(value: string, known: ReadonlySet<string>): string | undefined {
  const normalized = normalizePath(value);
  if (known.has(normalized)) {
    return normalized;
  }
  const suffix = `/${normalized}`;
  for (const candidate of known) {
    if (candidate.endsWith(suffix)) {
      return candidate;
    }
  }
  return undefined;
}

const clean = (value: string): string => value.replace(/\r\n/g, '\n').trim();

export function normalizeOverview(
  raw: OverviewResponse,
  allowedDependencies: ReadonlySet<string>,
  allowedUsages: ReadonlySet<string>
): OverviewDraft {
  const dependencies = raw.dependencies
    .map((dependency) => {
      const matched = matchKnownPath(dependency.path, allowedDependencies);
      if (!matched || !clean(dependency.summary)) {
        return undefined;
      }
      return {
        path: matched,
        summary: clean(dependency.summary),
        usedFor: clean(dependency.usedFor)
      };
    })
    .filter((value): value is { path: string; summary: string; usedFor: string } => value !== undefined);

  const usages = raw.usages
    .map((usage) => {
      const matched = matchKnownPath(usage.path, allowedUsages);
      if (!matched) {
        return undefined;
      }
      return {
        path: matched,
        symbols: usage.symbols.map((symbol) => symbol.trim()).filter(Boolean),
        note: clean(usage.note)
      };
    })
    .filter((value): value is { path: string; symbols: string[]; note: string } => value !== undefined);

  const uniqueDependencies = new Map<string, (typeof dependencies)[number]>();
  for (const dependency of dependencies) {
    if (!uniqueDependencies.has(dependency.path)) {
      uniqueDependencies.set(dependency.path, dependency);
    }
  }

  const uniqueUsages = new Map<string, (typeof usages)[number]>();
  for (const usage of usages) {
    const existing = uniqueUsages.get(usage.path);
    if (existing) {
      existing.symbols = [...new Set([...existing.symbols, ...usage.symbols])];
      if (!existing.note) {
        existing.note = usage.note;
      }
    } else {
      uniqueUsages.set(usage.path, usage);
    }
  }

  return {
    fileOverview: clean(raw.fileOverview),
    roleInProject: clean(raw.roleInProject),
    dependencies: [...uniqueDependencies.values()],
    usages: [...uniqueUsages.values()]
  };
}

function snapMethod(method: MethodDraft, outline: readonly OutlineSymbol[], lineCount: number, range?: { startLine: number; endLine: number }): MethodDraft | undefined {
  const name = clean(method.name);
  const explanation = clean(method.explanation);
  if (!name || !explanation) {
    return undefined;
  }

  const byName = outline.find((symbol) => symbol.name === name);
  let startLine = Math.trunc(method.startLine);
  let endLine = Math.trunc(method.endLine);

  if (byName && Math.abs(startLine - byName.startLine) <= 5) {
    startLine = byName.startLine;
    endLine = byName.endLine;
  } else {
    const byLine = outline.find((symbol) => Math.abs(symbol.startLine - startLine) <= 2);
    if (byLine) {
      startLine = byLine.startLine;
      endLine = byLine.endLine;
    }
  }

  if (!Number.isFinite(startLine) || !Number.isFinite(endLine)) {
    return undefined;
  }
  startLine = Math.min(Math.max(startLine, 1), lineCount);
  endLine = Math.min(Math.max(endLine, startLine), lineCount);

  if (range) {
    if (startLine < range.startLine || startLine > range.endLine) {
      return undefined;
    }
    endLine = Math.min(endLine, range.endLine);
  }

  return { name, startLine, endLine, explanation };
}

export function normalizeAnnotations(
  raw: AnnotationsResponse,
  lines: readonly string[],
  outline: readonly OutlineSymbol[],
  maxLineAnnotations: number,
  range?: { startLine: number; endLine: number }
): AnnotationsDraft {
  const lineCount = Math.max(lines.length, 1);
  const methodMap = new Map<string, MethodDraft>();
  for (const method of raw.methods) {
    const normalized = snapMethod(method, outline, lineCount, range);
    if (!normalized) {
      continue;
    }
    const key = `${normalized.name}:${normalized.startLine}`;
    if (!methodMap.has(key)) {
      methodMap.set(key, normalized);
    }
  }

  const lineMap = new Map<number, string>();
  for (const annotation of raw.lineAnnotations) {
    const line = Math.trunc(annotation.line);
    const explanation = clean(annotation.explanation);
    if (!Number.isFinite(line) || line < 1 || line > lineCount || !explanation) {
      continue;
    }
    if (range && (line < range.startLine || line > range.endLine)) {
      continue;
    }
    if (!(lines[line - 1] ?? '').trim()) {
      continue;
    }
    const existing = lineMap.get(line);
    lineMap.set(line, existing ? `${existing} ${explanation}` : explanation);
  }

  const variableMap = new Map<string, VariableDraft>();
  for (const variable of raw.variables) {
    const name = clean(variable.name);
    const role = clean(variable.role);
    const line = Math.trunc(variable.line);
    if (!name || !role || !Number.isFinite(line) || line < 1 || line > lineCount) {
      continue;
    }
    if (range && (line < range.startLine || line > range.endLine)) {
      continue;
    }
    const key = `${name}:${line}`;
    if (!variableMap.has(key)) {
      variableMap.set(key, { name, line, role });
    }
  }

  const methods = [...methodMap.values()].sort((a, b) => a.startLine - b.startLine);
  const lineAnnotations: LineDraft[] = [...lineMap.entries()]
    .map(([line, explanation]) => ({ line, explanation }))
    .sort((a, b) => a.line - b.line)
    .slice(0, maxLineAnnotations);
  const variables = [...variableMap.values()]
    .sort((a, b) => a.line - b.line)
    .slice(0, 40);

  return { methods, lineAnnotations, variables };
}

export function normalizeFull(
  raw: FullResponse,
  lines: readonly string[],
  outline: readonly OutlineSymbol[],
  allowedDependencies: ReadonlySet<string>,
  allowedUsages: ReadonlySet<string>,
  maxLineAnnotations: number
): FullDraft {
  return {
    ...normalizeOverview(raw, allowedDependencies, allowedUsages),
    ...normalizeAnnotations(raw, lines, outline, maxLineAnnotations)
  };
}

export function mergeAnnotations(drafts: readonly AnnotationsDraft[], maxLineAnnotations: number): AnnotationsDraft {
  const methods = new Map<string, AnnotationsDraft['methods'][number]>();
  const lines = new Map<number, string>();
  const variables = new Map<string, AnnotationsDraft['variables'][number]>();

  for (const draft of drafts) {
    for (const method of draft.methods) {
      const key = `${method.name}:${method.startLine}`;
      if (!methods.has(key)) {
        methods.set(key, method);
      }
    }
    for (const annotation of draft.lineAnnotations) {
      const existing = lines.get(annotation.line);
      lines.set(annotation.line, existing ? `${existing} ${annotation.explanation}` : annotation.explanation);
    }
    for (const variable of draft.variables) {
      const key = `${variable.name}:${variable.line}`;
      if (!variables.has(key)) {
        variables.set(key, variable);
      }
    }
  }

  return {
    methods: [...methods.values()].sort((a, b) => a.startLine - b.startLine),
    lineAnnotations: [...lines.entries()]
      .map(([line, explanation]) => ({ line, explanation }))
      .sort((a, b) => a.line - b.line)
      .slice(0, maxLineAnnotations),
    variables: [...variables.values()].sort((a, b) => a.line - b.line).slice(0, 40)
  };
}
