import * as vscode from 'vscode';
import { readConfig } from '../config';
import { Logger } from '../logger';
import type { CachedExplanation } from '../types';
import { cacheFileName } from './cacheKey';
import { parseCachedExplanation } from './cacheSchema';

function normalizeRelPath(value: string): string {
  return value.replace(/\\/g, '/').replace(/^\.\//, '');
}

export class CacheStore {
  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly logger: Logger
  ) {}

  private storageRoot(): vscode.Uri {
    const base = this.context.storageUri ?? this.context.globalStorageUri;
    return vscode.Uri.joinPath(base, 'explaincode-cache', 'v1');
  }

  private workspaceRoot(folder: vscode.WorkspaceFolder): vscode.Uri {
    return vscode.Uri.joinPath(folder.uri, '.explaincode-cache', 'v1');
  }

  getRootFor(target: vscode.Uri): vscode.Uri {
    const config = readConfig();
    const folder = vscode.workspace.getWorkspaceFolder(target);
    if (config.cacheLocation === 'workspace' && folder) {
      return this.workspaceRoot(folder);
    }
    return this.storageRoot();
  }

  getPrimaryRoot(): vscode.Uri {
    const config = readConfig();
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (config.cacheLocation === 'workspace' && folder) {
      return this.workspaceRoot(folder);
    }
    return this.storageRoot();
  }

  async ensurePrimaryRoot(): Promise<vscode.Uri> {
    const root = this.getPrimaryRoot();
    await vscode.workspace.fs.createDirectory(root);
    return root;
  }

  private fileUri(target: vscode.Uri): vscode.Uri {
    const root = this.getRootFor(target);
    const folder = vscode.workspace.getWorkspaceFolder(target);
    const folderUri = folder?.uri.toString() ?? 'global';
    const relPath = folder ? vscode.workspace.asRelativePath(target, false) : target.fsPath || target.path;
    return vscode.Uri.joinPath(root, 'files', cacheFileName(folderUri, normalizeRelPath(relPath)));
  }

  getCacheFileUri(target: vscode.Uri): vscode.Uri {
    return this.fileUri(target);
  }

  async read(target: vscode.Uri): Promise<CachedExplanation | undefined> {
    const uri = this.fileUri(target);
    try {
      const bytes = await vscode.workspace.fs.readFile(uri);
      const parsed = JSON.parse(Buffer.from(bytes).toString('utf8')) as unknown;
      const cached = parseCachedExplanation(parsed);
      if (!cached) {
        this.logger.warn(`忽略损坏的缓存: ${uri.fsPath}`);
        await this.deleteUri(uri);
        return undefined;
      }
      return cached;
    } catch (error) {
      if (error instanceof vscode.FileSystemError && error.code === 'FileNotFound') {
        return undefined;
      }
      this.logger.warn(`读取缓存失败: ${uri.fsPath}`);
      return undefined;
    }
  }

  async write(target: vscode.Uri, explanation: CachedExplanation): Promise<void> {
    const root = this.getRootFor(target);
    const uri = this.fileUri(target);
    this.assertInside(root, uri);

    const filesDir = vscode.Uri.joinPath(root, 'files');
    await vscode.workspace.fs.createDirectory(filesDir);

    const folder = vscode.workspace.getWorkspaceFolder(target);
    if (readConfig().cacheLocation === 'workspace' && folder) {
      await this.ensureWorkspaceGitignore(folder);
    }

    const temp = uri.with({ path: `${uri.path}.${Date.now()}.tmp` });
    try {
      const data = Buffer.from(JSON.stringify(explanation, null, 2), 'utf8');
      await vscode.workspace.fs.writeFile(temp, data);
      await vscode.workspace.fs.rename(temp, uri, { overwrite: true });
    } catch (error) {
      try {
        await vscode.workspace.fs.delete(temp);
      } catch {
        // Ignore cleanup errors.
      }
      throw error;
    }
  }

  async delete(target: vscode.Uri): Promise<void> {
    await this.deleteUri(this.fileUri(target));
  }

  private async deleteUri(uri: vscode.Uri): Promise<void> {
    try {
      await vscode.workspace.fs.delete(uri, { useTrash: false });
    } catch (error) {
      if (error instanceof vscode.FileSystemError && error.code === 'FileNotFound') {
        return;
      }
      this.logger.warn(`删除缓存失败: ${uri.fsPath}`);
    }
  }

  async clearAll(): Promise<void> {
    const roots = new Map<string, vscode.Uri>();
    const base = this.context.storageUri ?? this.context.globalStorageUri;
    const storageCache = vscode.Uri.joinPath(base, 'explaincode-cache');
    roots.set(storageCache.toString(), storageCache);
    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      const uri = vscode.Uri.joinPath(folder.uri, '.explaincode-cache');
      roots.set(uri.toString(), uri);
    }
    for (const uri of roots.values()) {
      try {
        await vscode.workspace.fs.delete(uri, { recursive: true, useTrash: false });
      } catch (error) {
        if (!(error instanceof vscode.FileSystemError && error.code === 'FileNotFound')) {
          this.logger.warn(`清理缓存目录失败: ${uri.fsPath}`);
        }
      }
    }
  }

  private async ensureWorkspaceGitignore(folder: vscode.WorkspaceFolder): Promise<void> {
    const root = vscode.Uri.joinPath(folder.uri, '.explaincode-cache');
    const gitignore = vscode.Uri.joinPath(root, '.gitignore');
    try {
      await vscode.workspace.fs.stat(gitignore);
      return;
    } catch {
      // Create it below.
    }
    try {
      await vscode.workspace.fs.createDirectory(root);
      await vscode.workspace.fs.writeFile(gitignore, Buffer.from('*\n', 'utf8'));
    } catch {
      // Best effort only.
    }
  }

  private assertInside(root: vscode.Uri, uri: vscode.Uri): void {
    const rootPath = root.path.replace(/\/$/, '');
    if (!uri.path.startsWith(`${rootPath}/`)) {
      throw new Error(`拒绝写入缓存目录之外的路径: ${uri.fsPath}`);
    }
  }
}
