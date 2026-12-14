import { z } from 'zod';
import type { CachedExplanation } from '../types';

const AnchorSchema = z.object({
  hash: z.string(),
  sample: z.string()
});

const AnnotationSchema = z.object({
  id: z.string(),
  kind: z.enum(['method', 'line', 'variable']),
  name: z.string().optional(),
  startLine: z.number().int(),
  endLine: z.number().int(),
  text: z.string(),
  anchor: AnchorSchema
});

export const CachedExplanationSchema = z.object({
  schemaVersion: z.literal(1),
  promptVersion: z.number().int(),
  generatedAt: z.string(),
  provider: z.string(),
  model: z.string(),
  language: z.string(),
  target: z.object({
    uri: z.string(),
    relPath: z.string(),
    folderUri: z.string().optional(),
    contentHash: z.string(),
    lineCount: z.number().int()
  }),
  overview: z.string(),
  roleInProject: z.string(),
  dependencies: z.array(
    z.object({
      relPath: z.string(),
      summary: z.string(),
      usedFor: z.string(),
      contentHash: z.string().optional()
    })
  ),
  usages: z.array(
    z.object({
      relPath: z.string(),
      symbols: z.array(z.string()),
      note: z.string()
    })
  ),
  targetImports: z.array(
    z.object({
      relPath: z.string(),
      line: z.number().int()
    })
  ),
  annotations: z.array(AnnotationSchema),
  contextMeta: z.object({
    includedFiles: z.array(z.string()),
    externalImports: z.array(z.string()),
    truncated: z.boolean(),
    indexIncomplete: z.boolean(),
    outlineSource: z.enum(['lsp', 'fallback'])
  })
});

export function parseCachedExplanation(value: unknown): CachedExplanation | undefined {
  const result = CachedExplanationSchema.safeParse(value);
  return result.success ? (result.data as CachedExplanation) : undefined;
}
