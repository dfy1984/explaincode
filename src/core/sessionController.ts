import * as vscode from 'vscode';
import { CacheStore } from '../cache/cacheStore';
import { normalizeEol, splitLines, textHash } from '../cache/hash';
import { computeStaleness } from '../cache/staleness';
import { getFallbackOutline } from '../context/symbolOutline';
import { isSupportedDocument, readConfig } from '../config';
import { Logger } from '../logger';
import { Renderer } from '../render/renderer';
import type { CachedExplanation, LensState, StalenessReport } from '../types';

interface DocState {
  loaded: boolean;
  loading?: Promise<void>;
  cached?: CachedExplanation;
  shown: boolean;
  staleness?: StalenessReport;
  generating: boolean;
}

export interface TestStateSnapshot {
  hasCache: boolean;
  shown: boolean;
  generating: boolean;
  stale: boolean;
  overview?: string;
  annotationCount?: number;
}

export class SessionController {
  private readonly states = new Map<string, DocState>();
  private readonly inflight = new Map<string, Promise<CachedExplanation>>();
  private readonly changeEmitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changeEmitter.event;

  constructor(
    private readonly cacheStore: CacheStore,
    private readonly renderer: Renderer,
    private readonly logger: Logger
  ) {}

  private stateFor(uri: string): DocState {
    let state = this.states.get(uri);
    if (!state) {
      state = { loaded: false, shown: false, generating: false };
      this.states.set(uri, state);
    }
    return state;
  }

  private notify(): void {
    this.changeEmitter.fire();
  }

  private compute(document: vscode.TextDocument, cached: CachedExplanation): StalenessReport {
    const text = normalizeEol(document.getText());
    const outline = getFallbackOutline(text, document.languageId);
    return computeStaleness(cached, textHash(text), splitLines(text), outline);
  }

  async ensureLoaded(document: vscode.TextDocument): Promise<DocState> {
    const state = this.stateFor(document.uri.toString());
    if (state.loaded) {
      return state;
    }
    if (!state.loading) {
      state.loading = this.load(document, state);
    }
    await state.loading;
    return state;
  }

  private async load(document: vscode.TextDocument, state: DocState): Promise<void> {
    try {
      const cached = await this.cacheStore.read(document.uri);
      if (cached) {
        state.cached = cached;
        state.staleness = this.compute(document, cached);
        if (state.shown) {
          this.renderer.render(document, cached, state.staleness, true, readConfig());
        }
        this.notify();
      }
    } catch (error) {
      this.logger.error('读取解释缓存失败', error);
    } finally {
      state.loaded = true;
      state.loading = undefined;
    }
  }

  async getLensState(document: vscode.TextDocument): Promise<LensState> {
    const supported = isSupportedDocument(document);
    if (!supported) {
      return { hasCache: false, shown: false, stale: false, generating: false, supported: false };
    }
    const state = await this.ensureLoaded(document);
    return {
      hasCache: Boolean(state.cached),
      shown: state.shown,
      stale: state.staleness?.anyStale ?? false,
      generating: state.generating,
      supported: true,
      cacheGeneratedAt: state.cached?.generatedAt
    };
  }

  async showCached(document: vscode.TextDocument): Promise<boolean> {
    const state = await this.ensureLoaded(document);
    if (!state.cached) {
      return false;
    }
    state.staleness = this.compute(document, state.cached);
    state.shown = true;
    this.renderer.render(document, state.cached, state.staleness, true, readConfig());
    this.notify();
    return true;
  }

  hide(document: vscode.TextDocument): void {
    const state = this.stateFor(document.uri.toString());
    state.shown = false;
    this.renderer.clearForDocument(document);
    this.notify();
  }

  async toggle(document: vscode.TextDocument): Promise<boolean> {
    const state = await this.ensureLoaded(document);
    if (state.shown) {
      this.hide(document);
      return false;
    }
    return this.showCached(document);
  }

  isShown(document: vscode.TextDocument): boolean {
    return this.stateFor(document.uri.toString()).shown;
  }

  isGenerating(document: vscode.TextDocument): boolean {
    return this.stateFor(document.uri.toString()).generating;
  }

  async getReportData(
    document: vscode.TextDocument
  ): Promise<{ cached: CachedExplanation; staleness: StalenessReport } | undefined> {
    const state = await this.ensureLoaded(document);
    if (!state.cached) {
      return undefined;
    }
    state.staleness = this.compute(document, state.cached);
    return { cached: state.cached, staleness: state.staleness };
  }

  async refreshStaleness(document: vscode.TextDocument): Promise<void> {
    const state = this.states.get(document.uri.toString());
    if (!state?.cached) {
      return;
    }
    state.staleness = this.compute(document, state.cached);
    if (state.shown) {
      this.renderer.render(document, state.cached, state.staleness, true, readConfig());
    }
    this.notify();
  }

  setGenerating(document: vscode.TextDocument, generating: boolean): void {
    const state = this.stateFor(document.uri.toString());
    state.generating = generating;
    this.notify();
  }

  generateExclusive(
    document: vscode.TextDocument,
    task: () => Promise<CachedExplanation>
  ): Promise<CachedExplanation> {
    const uri = document.uri.toString();
    const existing = this.inflight.get(uri);
    if (existing) {
      return existing;
    }
    this.setGenerating(document, true);
    const promise = task()
      .finally(() => {
        this.inflight.delete(uri);
        this.setGenerating(document, false);
      });
    this.inflight.set(uri, promise);
    return promise;
  }

  applyGenerated(document: vscode.TextDocument, cached: CachedExplanation): void {
    const state = this.stateFor(document.uri.toString());
    state.loaded = true;
    state.cached = cached;
    state.shown = true;
    state.staleness = this.compute(document, cached);
    this.renderer.render(document, cached, state.staleness, true, readConfig());
    this.notify();
  }

  forget(document: vscode.TextDocument): void {
    const state = this.stateFor(document.uri.toString());
    state.cached = undefined;
    state.staleness = undefined;
    state.shown = false;
    state.loaded = true;
    this.renderer.clearForDocument(document);
    this.notify();
  }

  dropState(uri: string): void {
    this.states.delete(uri);
    this.notify();
  }

  refreshVisible(): void {
    const config = readConfig();
    let visibleCount = 0;
    for (const editor of vscode.window.visibleTextEditors) {
      const state = this.states.get(editor.document.uri.toString());
      if (state?.cached && state.shown) {
        visibleCount += 1;
        const staleness = this.compute(editor.document, state.cached);
        state.staleness = staleness;
        this.renderer.render(editor.document, state.cached, staleness, true, config);
      }
    }
    if (visibleCount > 0) {
      this.notify();
    }
  }

  refreshAllLoaded(): void {
    for (const editor of vscode.window.visibleTextEditors) {
      const state = this.states.get(editor.document.uri.toString());
      if (state?.cached && state.shown) {
        state.staleness = this.compute(editor.document, state.cached);
        this.renderer.render(editor.document, state.cached, state.staleness, true, readConfig());
      }
    }
    this.notify();
  }

  reset(): void {
    this.states.clear();
    this.inflight.clear();
    this.renderer.clearAll();
    this.notify();
  }

  getTestState(uri: string): TestStateSnapshot | undefined {
    const state = this.states.get(uri);
    if (!state) {
      return undefined;
    }
    return {
      hasCache: Boolean(state.cached),
      shown: state.shown,
      generating: state.generating,
      stale: state.staleness?.anyStale ?? false,
      overview: state.cached?.overview,
      annotationCount: state.cached?.annotations.length
    };
  }

  getCachedExplanation(uri: string): CachedExplanation | undefined {
    return this.states.get(uri)?.cached;
  }

  dispose(): void {
    this.changeEmitter.dispose();
  }
}
