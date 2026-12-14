import * as vscode from 'vscode';
import { SessionController } from '../core/sessionController';
import type { LensState } from '../types';
import { statusText } from './codeLens';

export class StatusBar {
  private readonly item: vscode.StatusBarItem;

  constructor(private readonly session: SessionController) {
    this.item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 90);
    this.item.command = 'explaincode.toggle';
  }

  async update(): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      this.item.hide();
      return;
    }
    const state = await this.session.getLensState(editor.document);
    if (!state.supported) {
      this.item.hide();
      return;
    }
    this.item.text = statusText(state);
    this.item.tooltip = this.tooltip(state);
    this.item.show();
  }

  private tooltip(state: LensState): string {
    if (state.generating) {
      return 'ExplainCode 正在生成解释';
    }
    if (!state.hasCache) {
      return '点击生成解释（会调用 LLM）';
    }
    if (state.stale) {
      return '代码已变动，点击查看旧解释或使用“重新生成解释”';
    }
    return state.shown ? '点击隐藏解释' : '点击显示已缓存的解释（不会调用 LLM）';
  }

  dispose(): void {
    this.item.dispose();
  }
}
