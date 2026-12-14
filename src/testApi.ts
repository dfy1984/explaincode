import * as vscode from 'vscode';
import { CacheStore } from './cache/cacheStore';
import { setSkipPrivacyForTests } from './commands';
import { SessionController, type TestStateSnapshot } from './core/sessionController';
import { GenerationService } from './llm/generationService';
import type { LlmProvider } from './llm/provider';
import type { CachedExplanation } from './types';

export interface ExplainCodeTestApi {
  setProviderOverride(provider: LlmProvider | undefined): void;
  setSkipPrivacy(value: boolean): void;
  reset(): Promise<void>;
  dropState(uri: string): void;
  getState(uri: string): TestStateSnapshot | undefined;
  getCachedExplanation(uri: string): CachedExplanation | undefined;
  readCache(uri: string): Promise<CachedExplanation | undefined>;
  getCacheFileUri(uri: string): string;
  getCacheRoot(): string;
}

export function createTestApi(
  session: SessionController,
  generation: GenerationService,
  cacheStore: CacheStore
): ExplainCodeTestApi {
  return {
    setProviderOverride(provider: LlmProvider | undefined): void {
      generation.setProviderOverride(provider);
    },
    setSkipPrivacy(value: boolean): void {
      setSkipPrivacyForTests(value);
    },
    async reset(): Promise<void> {
      session.reset();
      await cacheStore.clearAll();
    },
    dropState(uri: string): void {
      session.dropState(uri);
    },
    getState(uri: string): TestStateSnapshot | undefined {
      return session.getTestState(uri);
    },
    getCachedExplanation(uri: string): CachedExplanation | undefined {
      return session.getCachedExplanation(uri);
    },
    readCache(uri: string): Promise<CachedExplanation | undefined> {
      return cacheStore.read(vscode.Uri.parse(uri));
    },
    getCacheFileUri(uri: string): string {
      return cacheStore.getCacheFileUri(vscode.Uri.parse(uri)).fsPath;
    },
    getCacheRoot(): string {
      return cacheStore.getPrimaryRoot().fsPath;
    }
  };
}
