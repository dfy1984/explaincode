import * as vscode from 'vscode';
import { languageLabel, readConfig } from '../config';
import { SessionController } from '../core/sessionController';
import type { LensState } from '../types';

export class ExplainCodeLensProvider implements vscode.CodeLensProvider, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this.emitter.event;

  constructor(private readonly session: SessionController) {}

  refresh(): void {
    this.emitter.fire();
  }

  async provideCodeLenses(document: vscode.TextDocument): Promise<vscode.CodeLens[]> {
    const state = await this.session.getLensState(document);
    if (!state.supported) {
      return [];
    }
    const range = new vscode.Range(0, 0, 0, 0);
    const uri = document.uri.toString();
    const lens = (title: string, command?: string): vscode.CodeLens =>
      command ? new vscode.CodeLens(range, { title, command, arguments: [uri] }) : new vscode.CodeLens(range);

    if (state.generating) {
      return [lens('$(sync~spin) ExplainCode：正在收集上下文并生成解释…')];
    }

    const language = languageLabel(readConfig().language);
    const lenses: vscode.CodeLens[] = [];
    if (!state.hasCache) {
      lenses.push(lens(`$(sparkle) ExplainCode：用${language}解释此文件`, 'explaincode.showOrGenerate'));
      return lenses;
    }

    if (state.stale) {
      lenses.push(lens('$(warning) 代码已变动，当前显示的是旧解释'));
    }
    lenses.push(
      lens(state.shown ? '$(eye-closed) 隐藏解释' : '$(book) 显示缓存的解释', 'explaincode.toggle')
    );
    lenses.push(lens('$(refresh) 重新生成解释', 'explaincode.regenerate'));
    lenses.push(lens('$(output) 完整报告', 'explaincode.showReport'));
    return lenses;
  }

  dispose(): void {
    this.emitter.dispose();
  }
}

export function statusText(state: LensState): string {
  if (state.generating) {
    return '$(sync~spin) ExplainCode：生成中';
  }
  if (!state.hasCache) {
    return '$(book) ExplainCode';
  }
  if (state.stale) {
    return '$(warning) ExplainCode：解释已过时';
  }
  return state.shown ? '$(eye-closed) ExplainCode：解释已显示' : '$(book) ExplainCode：有缓存';
}
