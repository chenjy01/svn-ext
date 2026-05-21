import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { SvnStatusProvider, SvnStatus } from './svnStatusProvider';

interface DecorationConfig {
    badge: string;
    tooltip: string;
    color: vscode.ThemeColor;
}

const DECORATION_MAP: Record<SvnStatus, DecorationConfig> = {
    [SvnStatus.Modified]: {
        badge: 'M',
        tooltip: 'SVN: 已修改',
        color: new vscode.ThemeColor('svnDecorator.modifiedResourceForeground')
    },
    [SvnStatus.Added]: {
        badge: 'A',
        tooltip: 'SVN: 新增',
        color: new vscode.ThemeColor('svnDecorator.addedResourceForeground')
    },
    [SvnStatus.Deleted]: {
        badge: 'D',
        tooltip: 'SVN: 已删除',
        color: new vscode.ThemeColor('svnDecorator.deletedResourceForeground')
    },
    [SvnStatus.Conflicted]: {
        badge: 'C',
        tooltip: 'SVN: 冲突',
        color: new vscode.ThemeColor('svnDecorator.conflictedResourceForeground')
    },
    [SvnStatus.Ignored]: {
        badge: 'I',
        tooltip: 'SVN: 已忽略',
        color: new vscode.ThemeColor('svnDecorator.ignoredResourceForeground')
    },
    [SvnStatus.Unversioned]: {
        badge: 'U',
        tooltip: 'SVN: 未版本控制',
        color: new vscode.ThemeColor('svnDecorator.untrackedResourceForeground')
    },
    [SvnStatus.Normal]: {
        badge: '',
        tooltip: '',
        color: new vscode.ThemeColor('foreground')
    }
};

const CONFIG_KEYS: Record<SvnStatus, string> = {
    [SvnStatus.Modified]: 'showModified',
    [SvnStatus.Added]: 'showAdded',
    [SvnStatus.Deleted]: 'showDeleted',
    [SvnStatus.Conflicted]: 'showConflicted',
    [SvnStatus.Ignored]: 'showIgnored',
    [SvnStatus.Unversioned]: 'showUnversioned',
    [SvnStatus.Normal]: ''
};

export class SvnFileDecorationProvider implements vscode.FileDecorationProvider {
    private readonly _onDidChangeFileDecorations = new vscode.EventEmitter<vscode.Uri | vscode.Uri[] | undefined>();
    public readonly onDidChangeFileDecorations = this._onDidChangeFileDecorations.event;
    private readonly _unversionedFolders = new Set<string>();

    constructor(private readonly svnStatusProvider: SvnStatusProvider) {
        this.svnStatusProvider.onDidChangeStatus(changedFiles => {
            this.updateUnversionedFolders();
            this._onDidChangeFileDecorations.fire(undefined); // 刷新所有装饰
        });
        this.updateUnversionedFolders();
    }

    private updateUnversionedFolders(): void {
        this._unversionedFolders.clear();
        const allStatuses = this.svnStatusProvider.getAllStatuses();
        
        for (const [path, status] of allStatuses.entries()) {
            if (status.status === SvnStatus.Unversioned && this.isDirectory(path)) {
                this._unversionedFolders.add(path);
            }
        }
    }

    public provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
        const config = vscode.workspace.getConfiguration('svnDecorator');
        
        if (!config.get<boolean>('enabled', true)) {
            return undefined;
        }

        // 直接获取文件状态
        const status = this.svnStatusProvider.getStatus(uri.fsPath);
        
        if (status) {
            return this.createDecoration(status.status, config);
        }
        
        // 如果文件没有状态，检查是否在未版本控制的目录中
        if (this.isInUnversionedFolder(uri.fsPath)) {
            return this.createDecoration(SvnStatus.Unversioned, config);
        }
        
        return undefined;
    }

    private createDecoration(status: SvnStatus, config: vscode.WorkspaceConfiguration): vscode.FileDecoration | undefined {
        const configKey = CONFIG_KEYS[status];
        if (configKey && !config.get<boolean>(configKey, true)) {
            return undefined;
        }

        const decorationConfig = DECORATION_MAP[status];
        if (!decorationConfig || !decorationConfig.badge) {
            return undefined;
        }
        
        return {
            badge: decorationConfig.badge,
            tooltip: decorationConfig.tooltip,
            color: decorationConfig.color
        };
    }

    private isDirectory(filePath: string): boolean {
        try {
            return fs.statSync(filePath).isDirectory();
        } catch {
            return false;
        }
    }
    
    /**
     * 检查文件是否在未版本控制的目录中
     */
    private isInUnversionedFolder(filePath: string): boolean {
        // 检查文件是否在任何未版本控制的文件夹中
        for (const folder of this._unversionedFolders) {
            if (filePath.startsWith(folder + path.sep) || filePath === folder) {
                return true;
            }
        }
        return false;
    }

    public refresh(): void {
        this.updateUnversionedFolders();
        this._onDidChangeFileDecorations.fire(undefined);
    }
}
