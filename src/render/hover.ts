import * as vscode from 'vscode';
import type { CachedAnnotation, CachedDependency, CachedExplanation, StaleItem, StalenessReport } from '../types';
import { languageLabel } from '../config';

const ALLOWED_COMMANDS = ['explaincode.regenerate', 'explaincode.showReport'];

function commandLink(label: string, command: string, uri: string): string {
  const args = encodeURIComponent(JSON.stringify([uri]));
  return `[${label}](command:${command}?${args})`;
}

function staleLabel(item: StaleItem | undefined): string | undefined {
  if (!item?.stale) {
    return undefined;
  }
  if (item.reason === 'changed') {
    return '⚠ 对应代码已经变化，此解释可能过时';
  }
  if (item.reason === 'lost') {
    return '⚠ 无法在当前位置找到对应代码，解释可能已过时';
  }
  return undefined;
}

function baseMarkdown(): vscode.MarkdownString {
  const markdown = new vscode.MarkdownString();
  markdown.isTrusted = { enabledCommands: ALLOWED_COMMANDS };
  markdown.supportThemeIcons = true;
  return markdown;
}

export function buildHeaderHover(cached: CachedExplanation, staleness: StalenessReport): vscode.MarkdownString {
  const markdown = baseMarkdown();
  markdown.appendMarkdown(`**🧠 ExplainCode** · ${languageLabel(cached.language)}\n\n`);
  if (staleness.fileChanged || staleness.lostCount > 0) {
    markdown.appendMarkdown(
      `> ⚠ **代码已经变动**，以下解释由 ${new Date(cached.generatedAt).toLocaleString()} 的代码生成，可能已经过时。\n\n`
    );
    if (staleness.lostCount > 0) {
      markdown.appendMarkdown(`> ${staleness.lostCount} 处注解无法重新定位。\n\n`);
    }
  }
  markdown.appendMarkdown(`**文件目的**\n\n${cached.overview}\n\n`);
  markdown.appendMarkdown(`**在工程中的作用**\n\n${cached.roleInProject}\n\n`);

  if (cached.usages.length > 0) {
    markdown.appendMarkdown(`**被以下模块/文件使用**\n\n`);
    for (const usage of cached.usages.slice(0, 30)) {
      const symbols = usage.symbols.length > 0 ? `（${usage.symbols.join(', ')}）` : '';
      markdown.appendMarkdown(`- \`${usage.relPath}\`${symbols}${usage.note ? `：${usage.note}` : ''}\n`);
    }
    markdown.appendMarkdown('\n');
  }

  if (cached.dependencies.length > 0) {
    markdown.appendMarkdown(`**依赖的模块/文件**\n\n`);
    for (const dependency of cached.dependencies.slice(0, 30)) {
      markdown.appendMarkdown(`- \`${dependency.relPath}\`：${dependency.summary}\n`);
    }
    markdown.appendMarkdown('\n');
  }

  markdown.appendMarkdown('---\n');
  markdown.appendMarkdown(
    `缓存于 ${new Date(cached.generatedAt).toLocaleString()} · ${cached.provider} / ${cached.model}\n\n`
  );
  markdown.appendMarkdown(
    `${commandLink('$(refresh) 重新生成解释', 'explaincode.regenerate', cached.target.uri)} · ${commandLink(
      '$(output) 完整报告',
      'explaincode.showReport',
      cached.target.uri
    )}`
  );
  return markdown;
}

export function buildAnnotationHover(
  annotation: CachedAnnotation,
  staleItem: StaleItem | undefined,
  cached: CachedExplanation
): vscode.MarkdownString {
  const markdown = baseMarkdown();
  const kindLabel = annotation.kind === 'method' ? '方法/类型' : annotation.kind === 'variable' ? '变量' : '代码行';
  markdown.appendMarkdown(`**🧠 ${kindLabel}${annotation.name ? `：${annotation.name}` : ''}**\n\n`);
  markdown.appendMarkdown(`${annotation.text}\n\n`);
  markdown.appendMarkdown(`代码行：${annotation.startLine}${annotation.endLine !== annotation.startLine ? `-${annotation.endLine}` : ''}\n\n`);
  const warning = staleLabel(staleItem);
  if (warning) {
    markdown.appendMarkdown(`> ${warning}\n\n`);
  }
  if (staleItem?.reason === 'moved') {
    markdown.appendMarkdown(`> 代码位置已移动，已重新定位到当前行。\n\n`);
  }
  markdown.appendMarkdown(
    commandLink('$(refresh) 重新生成此文件的解释', 'explaincode.regenerate', cached.target.uri)
  );
  return markdown;
}

export function buildDependencyHover(dependency: CachedDependency): vscode.MarkdownString {
  const markdown = baseMarkdown();
  markdown.appendMarkdown(`**📦 依赖：\`${dependency.relPath}\`**\n\n`);
  markdown.appendMarkdown(`${dependency.summary}\n\n`);
  if (dependency.usedFor) {
    markdown.appendMarkdown(`**当前文件如何使用它**\n\n${dependency.usedFor}\n`);
  }
  return markdown;
}
