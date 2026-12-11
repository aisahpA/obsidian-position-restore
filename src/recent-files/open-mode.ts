import { FileView, type App, type WorkspaceLeaf } from 'obsidian';
import type { PaneTarget } from '@/nav/pane';
import {
	deferredFilePath, isDeferredLeaf, isFileDestination, isMainAreaLeaf, leafIdOf,
} from '@/shared/leaf';

// 最近文件列表「点开一行」时的两个开关。它们只描述**这台设备**上的阅读习惯（要不要每次新开
// 一页、要不要先切回已经开着的那页），跟着 data.json 同步反而会让手机和电脑互相覆盖，所以
// 不进 PluginSettings，也不进插件存档。
//
// 这个文件也是「打开方式」的全部：两个开关的值与落盘、三个入口共用的判定（resolveRecentOpen）、
// 以及切回已开标签页的动作（focusExistingLeaf）。manager 只负责把判定结果交给栈。

export interface RecentFilesOpenMode {
	/** 点列表里的一行时，总是新开一个标签页。 */
	openInNewTab: boolean;
	/** 已经开着的标签页优先：开新标签页之前先切回它。 */
	reuseOpen: boolean;
}

export const DEFAULT_RECENT_FILES_OPEN_MODE: RecentFilesOpenMode = {
	openInNewTab: false,
	// 去重默认开：读者把某一篇留在标签页里，往往就是还要回去；再开一个是多数人不想要的。
	reuseOpen: true,
};

// 交给 app 的 localStorage 封装（@since 1.8.7）：它按库隔离、不参与同步，正是「只在这台设备
// 的这个库里生效」想要的。前缀与三份内存 store 的键风格一致，后半段点名功能。
const STORAGE_KEY = 'position-restore:recent-files-open-mode';

// 那两个开关在内存里的样子：main.ts 构造时先取默认，随后 load 换成盘上的值。设置页通过 set
// 改它，manager 通过 value 现读，所以改完立刻生效，不用重启、也不用重画面板。
export class RecentFilesOpenModeStore {
	private current: RecentFilesOpenMode = { ...DEFAULT_RECENT_FILES_OPEN_MODE };

	constructor(private readonly app: App) {}

	get value(): RecentFilesOpenMode {
		return this.current;
	}

	load(): void {
		this.current = loadRecentFilesOpenMode(this.app);
	}

	set(field: keyof RecentFilesOpenMode, value: boolean): void {
		if (this.current[field] === value)
			return;
		this.current = { ...this.current, [field]: value };
		saveRecentFilesOpenMode(this.app, this.current);
	}
}

export function loadRecentFilesOpenMode(app: App): RecentFilesOpenMode {
	let raw: unknown = null;
	try {
		raw = app.loadLocalStorage(STORAGE_KEY);
	} catch {
		// 读不出来（存储不可用、存了坏 JSON）就退回默认：两个开关不值得让插件起不来。
		return { ...DEFAULT_RECENT_FILES_OPEN_MODE };
	}
	return normalizeRecentFilesOpenMode(raw);
}

export function saveRecentFilesOpenMode(app: App, mode: RecentFilesOpenMode): void {
	try {
		app.saveLocalStorage(STORAGE_KEY, mode);
	} catch {
		// 同上：写失败只影响下次启动时的初值，不影响本次运行已经在用的那份。
	}
}

// 存档可能来自旧版本、被手改过、或根本不是对象。只有显式的 true 才算开；`reuseOpen` 缺字段
// 算开（与默认值一致），显式 false 才算关。
function normalizeRecentFilesOpenMode(raw: unknown): RecentFilesOpenMode {
	const record = raw as Partial<RecentFilesOpenMode> | null | undefined;
	return {
		openInNewTab: record?.openInNewTab === true,
		reuseOpen: record?.reuseOpen !== false,
	};
}

// 列表的一行是哪一类：笔记、笔记里的小节、还是插件视图。三者的「已打开」口径不同，视图行
// 交给栈自己的视图分支去找，不按路径去重。
export type RecentOpenRow = 'file' | 'heading' | 'view';

export interface RecentOpenDecision {
	/** 命中的已开标签页。文件行拿到它就直接切过去，不再走打开流水线。 */
	leaf?: WorkspaceLeaf;
	/** 交给栈的落点 id；命中时会改写成那个标签页的 id。 */
	leafId: string;
	/** 交给栈的 target；undefined 表示「按默认位置」。 */
	target?: PaneTarget;
}

// 三个入口共用的判定：显式手势原样放行（读者已经明确说要开在哪里）；开关没开原样放行；
// 开关开了按「当前分组 → 行自己记的 leafId → 遍历到的第一个」找主区域里正显示这条路径的
// 标签页，找不到就新开。
export function resolveRecentOpen(
	app: App,
	mode: RecentFilesOpenMode,
	row: RecentOpenRow,
	// 视图行没有文件路径：它不参与按路径去重，路径也就不是必填。
	entry: { path?: string; leafId: string },
	target?: PaneTarget,
): RecentOpenDecision {
	if (target !== undefined)
		return { leafId: entry.leafId, target };
	if (!mode.openInNewTab)
		return { leafId: entry.leafId };
	if (!mode.reuseOpen)
		return { leafId: entry.leafId, target: 'tab' };
	// 视图行不按路径去重：同一条路径可能配着不同的视图，栈的视图分支自己会找已经显示它的标签页。
	if (row === 'view' || entry.path === undefined)
		return { leafId: entry.leafId };
	const leaf = findRecentOpenLeaf(app, entry.path, entry.leafId);
	if (!leaf)
		return { leafId: entry.leafId, target: 'tab' };
	return { leaf, leafId: leafIdOf(leaf) };
}

// 主区域里哪个标签页正显示着这条路径。并列时按：读者此刻所在的分组 → 行自己记的 leafId
// → 遍历到的第一个。
function findRecentOpenLeaf(app: App, path: string, recordedLeafId?: string): WorkspaceLeaf | undefined {
	const matches: WorkspaceLeaf[] = [];
	app.workspace.iterateAllLeaves((leaf) => {
		if (isMainAreaLeaf(app, leaf) && leafShowsPath(leaf, path))
			matches.push(leaf);
	});
	if (matches.length === 0)
		return undefined;
	const group = activeLeafGroup(app);
	return matches.find(leaf => leafGroupOf(leaf) === group)
		?? matches.find(leaf => leafIdOf(leaf) === recordedLeafId)
		?? matches[0];
}

// 这个 leaf 正显示着这条路径吗。deferred 的标签页还没把文件读进来，路径得从它恢复时的
// state 里读；`navigation === false` 的视图是跟着别的笔记走的（大纲、反向链接一类），
// 它不是那篇笔记的落脚处。
function leafShowsPath(leaf: WorkspaceLeaf, path: string): boolean {
	if (isDeferredLeaf(leaf))
		return deferredFilePath(leaf.view) === path;
	const view = leaf.view;
	if (!isFileDestination(view))
		return false;
	return (view as FileView).file?.path === path;
}

// 「当前分组」：活动文件视图所在的分栏；侧栏拿着焦点时退回主区域最近活跃的标签页。
// `parent` 是运行期字段，公开类型里没有，跟 shared/leaf 的 siblingLeaf 是同一处 cast。
function activeLeafGroup(app: App): unknown {
	const active = app.workspace.getActiveViewOfType(FileView)?.leaf
		?? app.workspace.getMostRecentLeaf(app.workspace.rootSplit);
	return (active as unknown as { parent?: unknown } | null | undefined)?.parent;
}

function leafGroupOf(leaf: WorkspaceLeaf): unknown {
	return (leaf as unknown as { parent?: unknown }).parent;
}

// 切回已经开着的标签页。deferred 的在这里才真正加载，加载会走 app 自己的打开流程，位置
// 恢复照常发生；已经加载的只需带到前台。
export async function focusExistingLeaf(app: App, leaf: WorkspaceLeaf): Promise<void> {
	if (app.workspace.getActiveViewOfType(FileView)?.leaf !== leaf)
		app.workspace.setActiveLeaf(leaf, { focus: true });
	await app.workspace.revealLeaf(leaf);
	if (isDeferredLeaf(leaf))
		await leaf.loadIfDeferred();
}