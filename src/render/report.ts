import * as vscode from 'vscode';
import { sha256 } from '../cache/hash';
import { languageLabel } from '../config';
import type { CachedExplanation, StalenessReport } from '../types';

export const REPORT_SCHEME = 'explaincode-report';

export class ReportContentProvider implements vscode.TextDocumentContentProvider {
  private readonly contents = new Map<string, string>();

  provideTextDocumentContent(uri: vscode.Uri): string {
    return this.contents.get(uri.toString()) ?? '';
  }

  set(uri: vscode.Uri, content: string): void {
    this.contents.set(uri.toString(), content);
  }
}

function linesLabel(startLine: number, endLine: number): string {
  return startLine === endLine ? `第 ${startLine} 行` : `第 ${startLine}-${endLine} 行`;
}

function reportUri(cached: CachedExplanation, staleness: StalenessReport): vscode.Uri {
  const key = sha256(
    `${cached.target.uri}\u0000${cached.generatedAt}\u0000${staleness.fileChanged}\u0000${staleness.lostCount}`
  ).slice(0, 24);
  return vscode.Uri.parse(`${REPORT_SCHEME}:/report/${key}.md`);
}

export function buildReport(cached: CachedExplanation, staleness: StalenessReport): string {
  const parts: string[] = [];
  parts.push(`# ExplainCode 报告：\`${cached.target.relPath}\``);
  parts.push('');
  if (staleness.fileChanged || staleness.lostCount > 0) {
    parts.push('> ⚠ **代码已经变动**：本报告基于旧版本代码生成，解释可能已经过时。');
    parts.push(`> 缓存时间：${new Date(cached.generatedAt).toLocaleString()}；失效注解：${staleness.lostCount} 处。`);
    parts.push('> 使用命令 “ExplainCode: 重新生成当前文件解释” 刷新。');
    parts.push('');
  }
  parts.push(`- 文件：\`${cached.target.relPath}\``);
  parts.push(`- 缓存时间：${new Date(cached.generatedAt).toLocaleString()}`);
  parts.push(`- 模型：${cached.provider} / ${cached.model}`);
  parts.push(`- 输出语言：${languageLabel(cached.language)}`);
  parts.push(`- 文件行数：${cached.target.lineCount}`);
  parts.push('');

  parts.push('## 文件目的');
  parts.push('');
  parts.push(cached.overview);
  parts.push('');

  parts.push('## 在工程中的作用');
  parts.push('');
  parts.push(cached.roleInProject);
  parts.push('');

  if (cached.usages.length > 0) {
    parts.push('## 被哪些模块/文件使用');
    parts.push('');
    for (const usage of cached.usages) {
      const symbols = usage.symbols.length > 0 ? `（${usage.symbols.join(', ')}）` : '';
      parts.push(`- \`${usage.relPath}\`${symbols}${usage.note ? `：${usage.note}` : ''}`);
    }
    parts.push('');
  }

  if (cached.dependencies.length > 0) {
    parts.push('## 依赖的模块/文件');
    parts.push('');
    for (const dependency of cached.dependencies) {
      parts.push(`- \`${dependency.relPath}\`：${dependency.summary}`);
      if (dependency.usedFor) {
        parts.push(`  - 本文件如何使用：${dependency.usedFor}`);
      }
    }
    parts.push('');
  }

  const methods = cached.annotations.filter((annotation) => annotation.kind === 'method');
  if (methods.length > 0) {
    parts.push('## 方法/类型');
    parts.push('');
    for (const method of methods) {
      const stale = staleness.items.find((item) => item.id === method.id)?.stale ? ' ⚠' : '';
      parts.push(`### \`${method.name ?? '(匿名)'}\` — ${linesLabel(method.startLine, method.endLine)}${stale}`);
      parts.push('');
      parts.push(method.text);
      parts.push('');
    }
  }

  const lineAnnotations = cached.annotations.filter((annotation) => annotation.kind === 'line');
  if (lineAnnotations.length > 0) {
    parts.push('## 重要代码行');
    parts.push('');
    for (const annotation of lineAnnotations) {
      const stale = staleness.items.find((item) => item.id === annotation.id)?.stale ? ' ⚠' : '';
      parts.push(`- **第 ${annotation.startLine} 行**${stale}：${annotation.text}`);
    }
    parts.push('');
  }

  const variables = cached.annotations.filter((annotation) => annotation.kind === 'variable');
  if (variables.length > 0) {
    parts.push('## 重要变量');
    parts.push('');
    for (const variable of variables) {
      const stale = staleness.items.find((item) => item.id === variable.id)?.stale ? ' ⚠' : '';
      parts.push(`- **\`${variable.name ?? ''}\`**（第 ${variable.startLine} 行）${stale}：${variable.text}`);
    }
    parts.push('');
  }

  parts.push('## 上下文信息');
  parts.push('');
  parts.push(`- 发送了内容的依赖文件：${cached.contextMeta.includedFiles.join(', ') || '（无）'}`);
  parts.push(`- 外部依赖：${cached.contextMeta.externalImports.join(', ') || '（无）'}`);
  parts.push(`- 上下文被裁剪：${cached.contextMeta.truncated ? '是' : '否'}`);
  parts.push(`- 工作区索引不完整：${cached.contextMeta.indexIncomplete ? '是（项目较大，反向依赖可能不完整）' : '否'}`);
  parts.push(`- 符号大纲来源：${cached.contextMeta.outlineSource === 'lsp' ? '语言服务' : '降级解析'}`);
  parts.push('');
  return parts.join('\n');
}

export async function showReport(
  provider: ReportContentProvider,
  cached: CachedExplanation,
  staleness: StalenessReport
): Promise<vscode.Uri> {
  const uri = reportUri(cached, staleness);
  provider.set(uri, buildReport(cached, staleness));
  try {
    await vscode.commands.executeCommand('markdown.showPreview', uri);
  } catch {
    const document = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(document, { preview: true, viewColumn: vscode.ViewColumn.Beside });
  }
  return uri;
}
