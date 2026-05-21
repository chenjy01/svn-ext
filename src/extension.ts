import * as vscode from 'vscode';
import { SvnFileDecorationProvider } from './svnFileDecorationProvider';
import { SvnStatusProvider } from './svnStatusProvider';

const DEBOUNCE_DELAY = 500;
const IGNORE_PATTERNS = [
    /node_modules/,
    /\.git/,
    /\.svn/,
    /out/,
    /dist/,
    /\.log$/,
    /\.tmp$/,
    /~$/,
    /\.swp$/
];

export function activate(context: vscode.ExtensionContext) {
    console.log('SVN文件装饰器插件已激活');

    const svnStatusProvider = new SvnStatusProvider();
    const decorationProvider = new SvnFileDecorationProvider(svnStatusProvider);
    
    // 注册文件装饰提供者
    const disposable = vscode.window.registerFileDecorationProvider(decorationProvider);
    
    // 定时刷新管理器
    const autoRefreshManager = new AutoRefreshManager(svnStatusProvider);
    
    // 配置变化监听
    const configWatcher = vscode.workspace.onDidChangeConfiguration(e => {
        if (e.affectsConfiguration('svnDecorator')) {
            decorationProvider.refresh();
            // 更新定时刷新配置
            if (e.affectsConfiguration('svnDecorator.autoRefresh') || 
                e.affectsConfiguration('svnDecorator.autoRefreshInterval')) {
                autoRefreshManager.updateConfig();
            }
        }
    });

    // 防抖刷新管理器
    const debounceManager = new DebounceManager(DEBOUNCE_DELAY);
    
    // 文件保存监听
    const saveWatcher = vscode.workspace.onDidSaveTextDocument(document => {
        debounceManager.debounce(document.fileName, () => 
            svnStatusProvider.refreshFile(document.fileName)
        );
    });
    
    // 工作区变化监听
    const workspaceWatcher = vscode.workspace.onDidChangeWorkspaceFolders(() => {
        svnStatusProvider.refresh();
    });
    
    // 文件系统变化监听
    const fileSystemWatcher = createFileSystemWatcher(debounceManager, svnStatusProvider);

    context.subscriptions.push(
        disposable,
        configWatcher,
        workspaceWatcher,
        saveWatcher,
        fileSystemWatcher,
        svnStatusProvider,
        debounceManager,
        autoRefreshManager
    );
}

export function deactivate() {
    console.log('SVN文件装饰器插件已停用');
}

class DebounceManager implements vscode.Disposable {
    private timeouts = new Map<string, NodeJS.Timeout>();

    constructor(private delay: number) {}

    debounce(key: string, callback: () => void | Promise<void>): void {
        const existingTimeout = this.timeouts.get(key);
        if (existingTimeout) {
            clearTimeout(existingTimeout);
        }
        
        const timeout = setTimeout(async () => {
            await callback();
            this.timeouts.delete(key);
        }, this.delay);
        
        this.timeouts.set(key, timeout);
    }

    dispose(): void {
        for (const timeout of this.timeouts.values()) {
            clearTimeout(timeout);
        }
        this.timeouts.clear();
    }
}

class AutoRefreshManager implements vscode.Disposable {
    private refreshTimer?: NodeJS.Timeout;

    constructor(private svnStatusProvider: SvnStatusProvider) {
        this.updateConfig();
    }

    public updateConfig(): void {
        this.clearTimer();
        
        const config = vscode.workspace.getConfiguration('svnDecorator');
        const autoRefresh = config.get<boolean>('autoRefresh', true);
        const interval = config.get<number>('autoRefreshInterval', 120);

        if (autoRefresh && interval >= 30 && interval <= 600) {
            this.startTimer(interval * 1000); // 转换为毫秒
            console.log(`SVN自动刷新已启用，间隔：${interval}秒`);
        } else {
            console.log('SVN自动刷新已禁用');
        }
    }

    private startTimer(intervalMs: number): void {
        this.refreshTimer = setInterval(() => {
            this.svnStatusProvider.refresh();
        }, intervalMs);
    }

    private clearTimer(): void {
        if (this.refreshTimer) {
            clearInterval(this.refreshTimer);
            this.refreshTimer = undefined;
        }
    }

    public dispose(): void {
        this.clearTimer();
    }
}

function createFileSystemWatcher(
    debounceManager: DebounceManager, 
    svnStatusProvider: SvnStatusProvider
): vscode.FileSystemWatcher {
    const watcher = vscode.workspace.createFileSystemWatcher('**/*');
    
    const handleFileChange = (uri: vscode.Uri) => {
        if (shouldWatchFile(uri.fsPath)) {
            debounceManager.debounce(uri.fsPath, () => 
                svnStatusProvider.refreshFile(uri.fsPath)
            );
        }
    };

    watcher.onDidChange(handleFileChange);
    watcher.onDidCreate(handleFileChange);
    watcher.onDidDelete(handleFileChange);

    return watcher;
}

function shouldWatchFile(filePath: string): boolean {
    return !IGNORE_PATTERNS.some(pattern => pattern.test(filePath));
}