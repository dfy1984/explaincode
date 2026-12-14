import type * as vscode from 'vscode';
import type { z } from 'zod';

export interface LlmUsage {
  inputTokens?: number;
  outputTokens?: number;
}

export interface LlmRequest<T> {
  system: string;
  prompt: string;
  schema: z.ZodType<T>;
  schemaName: string;
}

export interface LlmResult<T> {
  data: T;
  provider: string;
  model: string;
  usage?: LlmUsage;
}

export interface LlmProvider {
  readonly id: string;
  describe(): string;
  generate<T>(request: LlmRequest<T>, token: vscode.CancellationToken): Promise<LlmResult<T>>;
}

export class ConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigurationError';
  }
}

export class LlmError extends Error {
  constructor(message: string, readonly original?: unknown) {
    super(message);
    this.name = 'LlmError';
  }
}
