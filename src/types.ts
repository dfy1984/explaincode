export type DisplayPosition = 'above' | 'right' | 'hover-only';
export type AnnotationKind = 'method' | 'line' | 'variable';
export type CacheLocation = 'storage' | 'workspace';

export interface ImportSpec {
  raw: string;
  module: string;
  symbols: string[];
  /** 1-based line number. */
  line: number;
  /** 0-based character offset of the module string on the line. */
  character: number;
  kind: 'import' | 'from' | 'require' | 'dynamic' | 'export-from' | 'include';
}

export interface OutlineSymbol {
  name: string;
  kind: string;
  startLine: number;
  endLine: number;
  depth: number;
  detail?: string;
}

export interface ProjectManifest {
  path: string;
  excerpt: string;
}

export interface ProjectMeta {
  type: string;
  manifests: ProjectManifest[];
  readmeExcerpt?: string;
  entryHints: string[];
}

export interface TextSegment {
  startLine: number;
  lines: string[];
}

export interface DependencyContext {
  relPath: string;
  segments: TextSegment[];
  mode: 'full' | 'excerpt';
  contentHash: string;
  symbolsUsed: string[];
}

export interface ReverseDependencyContext {
  relPath: string;
  symbols: string[];
}

export interface TargetChunk {
  startLine: number;
  endLine: number;
  text: string;
}

export interface TargetContext {
  uri: string;
  relPath: string;
  languageId: string;
  text: string;
  lines: string[];
  contentHash: string;
  lineCount: number;
}

export interface ContextBundle {
  target: TargetContext;
  outline: OutlineSymbol[];
  outlineSource: 'lsp' | 'fallback';
  imports: ImportSpec[];
  targetImports: Array<{ relPath: string; line: number }>;
  dependencies: DependencyContext[];
  reverseDependencies: ReverseDependencyContext[];
  externalImports: string[];
  projectMeta: ProjectMeta;
  chunks?: TargetChunk[];
  budget: {
    estimatedInputTokens: number;
    truncated: boolean;
    indexIncomplete: boolean;
  };
}

export interface AnchorInfo {
  hash: string;
  sample: string;
}

export interface CachedAnnotation {
  id: string;
  kind: AnnotationKind;
  name?: string;
  /** 1-based start line. */
  startLine: number;
  /** 1-based end line. */
  endLine: number;
  text: string;
  anchor: AnchorInfo;
}

export interface CachedDependency {
  relPath: string;
  summary: string;
  usedFor: string;
  contentHash?: string;
}

export interface CachedUsage {
  relPath: string;
  symbols: string[];
  note: string;
}

export interface CachedTargetImport {
  relPath: string;
  line: number;
}

export interface CachedExplanation {
  schemaVersion: 1;
  promptVersion: number;
  generatedAt: string;
  provider: string;
  model: string;
  language: string;
  target: {
    uri: string;
    relPath: string;
    folderUri?: string;
    contentHash: string;
    lineCount: number;
  };
  overview: string;
  roleInProject: string;
  dependencies: CachedDependency[];
  usages: CachedUsage[];
  targetImports: CachedTargetImport[];
  annotations: CachedAnnotation[];
  contextMeta: {
    includedFiles: string[];
    externalImports: string[];
    truncated: boolean;
    indexIncomplete: boolean;
    outlineSource: 'lsp' | 'fallback';
  };
}

export type StaleReason = 'changed' | 'moved' | 'lost';

export interface StaleItem {
  id: string;
  startLine: number;
  endLine: number;
  stale: boolean;
  reason?: StaleReason;
}

export interface StalenessReport {
  fileChanged: boolean;
  anyStale: boolean;
  lostCount: number;
  items: StaleItem[];
}

export interface MethodDraft {
  name: string;
  startLine: number;
  endLine: number;
  explanation: string;
}

export interface LineDraft {
  line: number;
  explanation: string;
}

export interface VariableDraft {
  name: string;
  line: number;
  role: string;
}

export interface OverviewDraft {
  fileOverview: string;
  roleInProject: string;
  dependencies: Array<{ path: string; summary: string; usedFor: string }>;
  usages: Array<{ path: string; symbols: string[]; note: string }>;
}

export interface AnnotationsDraft {
  methods: MethodDraft[];
  lineAnnotations: LineDraft[];
  variables: VariableDraft[];
}

export interface FullDraft extends OverviewDraft, AnnotationsDraft {}

export interface LensState {
  hasCache: boolean;
  shown: boolean;
  stale: boolean;
  generating: boolean;
  supported: boolean;
  cacheGeneratedAt?: string;
}

export interface ExplainCodeConfig {
  language: string;
  languageIds: string[];
  llm: {
    baseUrl: string;
    model: string;
    temperature: number;
    maxOutputTokens: number;
  };
  context: {
    maxInputTokens: number;
    maxDependencyFiles: number;
    maxIndexedFiles: number;
    includeReverseDependencies: boolean;
    sendDependencyContent: boolean;
    excludes: string[];
  };
  display: {
    methods: DisplayPosition;
    lines: DisplayPosition;
    variables: DisplayPosition;
    maxInlineChars: number;
    showDependencySummaries: boolean;
  };
  generation: {
    maxLineAnnotations: number;
  };
  cacheLocation: CacheLocation;
}
