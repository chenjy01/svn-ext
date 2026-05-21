import * as vscode from 'vscode';
import * as path from 'path';
import { exec } from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);

export enum SvnStatus {
    Modified = 'M',
    Added = 'A',
    Deleted = 'D',
    Conflicted = 'C',
    Ignored = 'I',
    Unversioned = '?',
    Normal = ' '
}

export interface SvnFileStatus {
    readonly path: string;
    readonly status: SvnStatus;
    readonly relativePath: string;
}

const IGNORE_PATTERNS = [
    '**/node_modules/**',
    '**/.git/**',
    '**/.svn/**',
    '**/out/**',
    '**/dist/**',
    '**/*.log'
];

const COMMAND_TIMEOUT = {
    INFO: 3000,
    STATUS: 10000,
    FILE_STATUS: 3000
} as const;

const REFRESH_COOLDOWN = 30000; // 30秒

export class SvnStatusProvider implements vscode.Disposable {
    private readonly _statusCache = new Map<string, SvnFileStatus>();
    private readonly _onDidChangeStatus = new vscode.EventEmitter<vscode.Uri[]>();
    private readonly _svnWorkspaces = new Set<string>();
    
    private _isRefreshing = false;
    private _lastFullRefresh = 0;

    public readonly onDidChangeStatus = this._onDidChangeStatus.event;

    constructor() {
        this.initializeSvnWorkspaces();
    }

    private async initializeSvnWorkspaces(): Promise<void> {
        const workspaceFolders = vscode.workspace.workspaceFolders;
        if (!workspaceFolders) return;

        const promises = workspaceFolders.map(async folder => {
            try {
                const { stdout } = await execAsync('svn info', { 
                    cwd: folder.uri.fsPath,
                    timeout: COMMAND_TIMEOUT.INFO
                });
                
                if (stdout.includes('Repository Root')) {
                    this._svnWorkspaces.add(folder.uri.fsPath);
                }
            } catch {
                // 不是SVN工作副本，忽略
            }
        });

        await Promise.allSettled(promises);

        if (this._svnWorkspaces.size > 0) {
            this.refresh();
        }
    }

    public async refresh(): Promise<void> {
        if (this._isRefreshing || !this.shouldRefreshFull()) {
            return;
        }

        this._isRefreshing = true;
        this._lastFullRefresh = Date.now();
        
        try {
            const oldCache = new Map(this._statusCache);
            await this.updateAllStatus();
            
            const changedFiles = this.getChangedFiles(oldCache, this._statusCache);
            if (changedFiles.length > 0) {
                this._onDidChangeStatus.fire(changedFiles);
            }
        } catch (error) {
            console.error('刷新SVN状态时出错:', error);
        } finally {
            this._isRefreshing = false;
        }
    }

    public async refreshFile(filePath: string): Promise<void> {
        if (this._isRefreshing || this.shouldIgnoreFile(filePath)) {
            return;
        }

        try {
            const workspaceFolder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(filePath));
            if (!workspaceFolder || !this._svnWorkspaces.has(workspaceFolder.uri.fsPath)) {
                return;
            }

            const oldStatus = this._statusCache.get(filePath);
            await this.updateFileStatus(filePath, workspaceFolder.uri.fsPath);
            const newStatus = this._statusCache.get(filePath);

            if (this.statusChanged(oldStatus, newStatus)) {
                this._onDidChangeStatus.fire([vscode.Uri.file(filePath)]);
            }
        } catch (error) {
            console.warn(`刷新文件 ${filePath} 的SVN状态失败:`, error);
        }
    }

    public getStatus(filePath: string): SvnFileStatus | undefined {
        return this._statusCache.get(filePath);
    }

    public getAllStatuses(): ReadonlyMap<string, SvnFileStatus> {
        return this._statusCache;
    }

    private shouldIgnoreFile(filePath: string): boolean {
        const normalizedPath = filePath.replace(/\\/g, '/');
        return IGNORE_PATTERNS.some(pattern => {
            const regex = new RegExp(pattern.replace(/\*\*/g, '.*').replace(/\*/g, '[^/]*'));
            return regex.test(normalizedPath);
        });
    }

    private shouldRefreshFull(): boolean {
        return Date.now() - this._lastFullRefresh > REFRESH_COOLDOWN;
    }

    private statusChanged(oldStatus?: SvnFileStatus, newStatus?: SvnFileStatus): boolean {
        if (!oldStatus && !newStatus) return false;
        if (!oldStatus || !newStatus) return true;
        return oldStatus.status !== newStatus.status;
    }

    private async updateFileStatus(filePath: string, workspacePath: string): Promise<void> {
        try {
            const relativePath = path.relative(workspacePath, filePath);
            const { stdout } = await execAsync(`svn status "${relativePath}"`, { 
                cwd: workspacePath,
                timeout: COMMAND_TIMEOUT.FILE_STATUS
            });

            this._statusCache.delete(filePath);

            if (stdout.trim()) {
                this.parseSvnStatus(stdout, workspacePath);
            }
        } catch {
            this._statusCache.delete(filePath);
        }
    }

    private getChangedFiles(oldCache: Map<string, SvnFileStatus>, newCache: Map<string, SvnFileStatus>): vscode.Uri[] {
        const changedFiles: vscode.Uri[] = [];
        const allPaths = new Set([...oldCache.keys(), ...newCache.keys()]);

        for (const filePath of allPaths) {
            const oldStatus = oldCache.get(filePath);
            const newStatus = newCache.get(filePath);

            if (this.statusChanged(oldStatus, newStatus)) {
                changedFiles.push(vscode.Uri.file(filePath));
            }
        }

        return changedFiles;
    }

    private async updateAllStatus(): Promise<void> {
        const workspaceFolders = vscode.workspace.workspaceFolders;
        if (!workspaceFolders) return;

        this._statusCache.clear();

        const promises = workspaceFolders.map(folder => 
            this.updateWorkspaceStatus(folder.uri.fsPath)
        );

        await Promise.allSettled(promises);
    }

    private async updateWorkspaceStatus(workspacePath: string): Promise<void> {
        try {
            // 检查是否为SVN工作副本
            const { stdout: infoOutput } = await execAsync('svn info', { 
                cwd: workspacePath,
                timeout: COMMAND_TIMEOUT.INFO
            });
            
            if (!infoOutput.includes('Repository Root')) {
                return;
            }

            // 获取SVN状态
            const { stdout } = await execAsync('svn status', { 
                cwd: workspacePath,
                timeout: COMMAND_TIMEOUT.STATUS
            });

            this.parseSvnStatus(stdout, workspacePath);
        } catch (error: any) {
            if (!error.message?.includes('is not a working copy')) {
                console.warn('获取SVN状态失败:', error.message);
            }
        }
    }

    private parseSvnStatus(output: string, workspacePath: string): void {
        const lines = output.split('\n').filter(line => line.trim() && line.length >= 8);
        
        for (const line of lines) {
            const statusChar = line.charAt(0);
            const propStatusChar = line.charAt(1);
            const relativePath = line.substring(8).trim();
            const fullPath = path.join(workspacePath, relativePath);

            const status = this.parseStatusChar(statusChar, propStatusChar);
            if (status === null) continue;

            this._statusCache.set(fullPath, {
                path: fullPath,
                status,
                relativePath
            });
        }
    }

    private parseStatusChar(statusChar: string, propStatusChar: string): SvnStatus | null {
        switch (statusChar) {
            case 'M': return SvnStatus.Modified;
            case 'A': return SvnStatus.Added;
            case 'D': return SvnStatus.Deleted;
            case 'C': return SvnStatus.Conflicted;
            case 'I': return SvnStatus.Ignored;
            case '?': return SvnStatus.Unversioned;
            default:
                // 检查属性状态
                return propStatusChar === 'M' ? SvnStatus.Modified : null;
        }
    }

    public dispose(): void {
        this._onDidChangeStatus.dispose();
    }
}