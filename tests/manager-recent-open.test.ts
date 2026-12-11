// 「打开方式」在打开那一刻的判定：文件行、大纲行、视图行三个入口共用 manager 这一套。
// 这里只钉判断本身 —— 真去开标签页、真去推栈记录，都是栈那边的契约（见
// nav-history-stack.test.ts），所以栈的三个入口全部打桩，看的是「叫了谁、带什么参数」。
//
// 另外钉住两条容易回退的地方：deferred 标签页也要算「已打开」（手机就是这样恢复上次的
// 笔记），以及 `navigation: false` 的视图（大纲一类）不算落脚处。

import { describe, it, expect, vi, afterEach } from 'vitest';
import { App, WorkspaceLeaf } from 'obsidian';

import type { NavEntry } from '@/nav/entry';
import type { PaneTarget } from '@/nav/pane';
import type { NavStack } from '@/nav-history/stack';
import {
	DEFAULT_RECENT_FILES_OPEN_MODE,
	RecentFilesOpenMode,
} from '@/recent-files/open-mode';
import { PositionManager } from '@/position/manager';
import { DEFAULT_SETTINGS, PluginSettings } from '@/types';
import { deferredLeaf, followingLeaf, leafWithFile } from './support/nav-recording-harness';

// manager 上那三个私有入口——测试只按它们自己的契约叫，不碰更里面的东西。
type OpenAPI = {
	openRecentFile(path: string, leafId: string, target?: PaneTarget): Promise<void>;
	openRecentJump(entry: NavEntry, target?: PaneTarget): Promise<void>;
	openRecentView(entry: NavEntry, target?: PaneTarget): Promise<void>;
};

// 一个 deferred 的标签页：它只有存档时的那份 state，恢复前 `loadIfDeferred` 是唯一能把它
// 拉起来的东西，于是这里补上桩，好数它有没有被叫到。
function deferred(id: string, file: string): WorkspaceLeaf & { loadIfDeferred: ReturnType<typeof vi.fn> } {
	const leaf = deferredLeaf(id, { file }) as unknown as WorkspaceLeaf & { loadIfDeferred: ReturnType<typeof vi.fn> };
	leaf.loadIfDeferred = vi.fn(async () => undefined);
	return leaf;
}

function withGroup(leaf: WorkspaceLeaf, group: unknown): WorkspaceLeaf {
	return Object.assign(leaf, { parent: group });
}

function makeHarness(opts: {
	mode?: Partial<RecentFilesOpenMode>;
	leaves?: WorkspaceLeaf[];
	active?: WorkspaceLeaf | null;
	recent?: WorkspaceLeaf | null;
} = {}) {
	const mode: RecentFilesOpenMode = { ...DEFAULT_RECENT_FILES_OPEN_MODE, ...opts.mode };
	const leaves = opts.leaves ?? [];
	const workspace = {
		layoutReady: true,
		rootSplit: { containerEl: { contains: (el: unknown) => el === 'main' } },
		getActiveViewOfType: vi.fn(() => (opts.active ? { leaf: opts.active } : null)),
		iterateAllLeaves: (cb: (leaf: WorkspaceLeaf) => void) => leaves.forEach(cb),
		getMostRecentLeaf: vi.fn(() => opts.recent ?? null),
		setActiveLeaf: vi.fn(),
		revealLeaf: vi.fn(async () => undefined),
		getLeaf: vi.fn(() => ({ openFile: vi.fn() })),
		getLeavesOfType: () => [],
	};
	const app = {
		appId: 'test-vault',
		vault: { getName: () => 'Test', getAbstractFileByPath: () => null },
		metadataCache: { getFileCache: () => null },
		workspace,
	};
	const manager = new PositionManager(
		app as unknown as App,
		{ writeDb: vi.fn() } as never,
		{ ...DEFAULT_SETTINGS } as PluginSettings,
		() => mode,
	);
	const api = manager as unknown as OpenAPI;
	const stack = (manager as unknown as { stack: NavStack }).stack;
	const openFilePlain = vi.spyOn(stack, 'openFilePlain').mockResolvedValue(undefined);
	const travelTo = vi.spyOn(stack, 'travelTo').mockResolvedValue(undefined);
	const openViewPlace = vi.spyOn(stack, 'openViewPlace').mockResolvedValue(undefined);
	return { api, app, workspace, mode, openFilePlain, travelTo, openViewPlace };
}

afterEach(() => {
	window.localStorage.clear();
});

describe('openRecentFile（文件行）', () => {
	it('新标签页关着：照旧交给栈，连已有标签页都不找', async () => {
		const existing = leafWithFile('leaf-2', 'a.md');
		const h = makeHarness({ leaves: [existing] });

		await h.api.openRecentFile('a.md', 'leaf-1');

		expect(h.openFilePlain).toHaveBeenCalledWith('a.md', 'leaf-1', undefined);
		expect(h.workspace.setActiveLeaf).not.toHaveBeenCalled();
	});

	it('新标签页开着、去重开着：切回已经显示这篇笔记的标签页，不再开新的', async () => {
		const existing = leafWithFile('leaf-2', 'a.md');
		const h = makeHarness({ mode: { openInNewTab: true, reuseOpen: true }, leaves: [existing] });

		await h.api.openRecentFile('a.md', 'leaf-1');

		expect(h.openFilePlain).not.toHaveBeenCalled();
		expect(h.workspace.setActiveLeaf).toHaveBeenCalledWith(existing, { focus: true });
		expect(h.workspace.revealLeaf).toHaveBeenCalledWith(existing);
	});

	it('显示这篇笔记的是 deferred 标签页也算已打开，并把它的加载叫起来', async () => {
		const existing = deferred('leaf-2', 'a.md');
		const h = makeHarness({ mode: { openInNewTab: true, reuseOpen: true }, leaves: [existing] });

		await h.api.openRecentFile('a.md', 'leaf-1');

		expect(h.openFilePlain).not.toHaveBeenCalled();
		expect(existing.loadIfDeferred).toHaveBeenCalledTimes(1);
	});

	it('固定住的标签页不会被“让路”：切回去就是切回去', async () => {
		const pinned = Object.assign(leafWithFile('leaf-2', 'a.md'), { pinned: true });
		const h = makeHarness({ mode: { openInNewTab: true, reuseOpen: true }, leaves: [pinned] });

		await h.api.openRecentFile('a.md', 'leaf-1');

		expect(h.openFilePlain).not.toHaveBeenCalled();
		expect(h.workspace.setActiveLeaf).toHaveBeenCalledWith(pinned, { focus: true });
	});

	it('新标签页开着、去重关着：每次都带 tab 去开新的', async () => {
		const existing = leafWithFile('leaf-2', 'a.md');
		const h = makeHarness({ mode: { openInNewTab: true, reuseOpen: false }, leaves: [existing] });

		await h.api.openRecentFile('a.md', 'leaf-1');

		expect(h.openFilePlain).toHaveBeenCalledWith('a.md', 'leaf-1', 'tab');
		expect(h.workspace.setActiveLeaf).not.toHaveBeenCalled();
	});

	it('显式手势（带 target）永不参与去重，原样交给栈', async () => {
		const existing = leafWithFile('leaf-2', 'a.md');
		const h = makeHarness({ mode: { openInNewTab: true, reuseOpen: true }, leaves: [existing] });

		await h.api.openRecentFile('a.md', 'leaf-1', 'tab');

		expect(h.openFilePlain).toHaveBeenCalledWith('a.md', 'leaf-1', 'tab');
		expect(h.workspace.setActiveLeaf).not.toHaveBeenCalled();
	});
});

describe('findRecentOpenLeaf 的“算不算已打开”与并列顺序', () => {
	it('侧栏、悬停预览浮窗里的标签页不算', async () => {
		const inSidebar = leafWithFile('leaf-2', 'a.md', 'sidebar');
		const inPopover = leafWithFile('leaf-3', 'a.md', 'hover');
		const h = makeHarness({
			mode: { openInNewTab: true, reuseOpen: true },
			leaves: [inSidebar, inPopover],
		});

		await h.api.openRecentFile('a.md', 'leaf-1');

		expect(h.openFilePlain).toHaveBeenCalledWith('a.md', 'leaf-1', 'tab');
		expect(h.workspace.setActiveLeaf).not.toHaveBeenCalled();
	});

	it('navigation: false 的跟读视图（大纲一类）不算这篇笔记的落脚处', async () => {
		const outline = followingLeaf('leaf-2', 'outline', 'a.md');
		const h = makeHarness({ mode: { openInNewTab: true, reuseOpen: true }, leaves: [outline] });

		await h.api.openRecentFile('a.md', 'leaf-1');

		expect(h.openFilePlain).toHaveBeenCalledWith('a.md', 'leaf-1', 'tab');
	});

	it('同一篇开着好几个时，先选读者此刻所在的分组', async () => {
		const groupA = {};
		const groupB = {};
		const inA = withGroup(leafWithFile('leaf-a', 'a.md'), groupA);
		const inB = withGroup(leafWithFile('leaf-b', 'a.md'), groupB);
		const active = withGroup(leafWithFile('leaf-active', 'other.md'), groupA);
		const h = makeHarness({
			mode: { openInNewTab: true, reuseOpen: true },
			leaves: [inB, inA],
			active,
		});

		await h.api.openRecentFile('a.md', 'leaf-1');

		expect(h.workspace.setActiveLeaf).toHaveBeenCalledWith(inA, { focus: true });
	});

	it('所在分组没有这份笔记时，退到行自己记的 leafId', async () => {
		const groupA = {};
		const groupB = {};
		const inA = withGroup(leafWithFile('leaf-a', 'a.md'), groupA);
		const inB = withGroup(leafWithFile('leaf-b', 'a.md'), groupB);
		// 活动文件在第三个分组里：跟前两个都不在一起，于是分组这一级谁都不中。
		const active = withGroup(leafWithFile('leaf-active', 'other.md'), {});
		const h = makeHarness({
			mode: { openInNewTab: true, reuseOpen: true },
			leaves: [inA, inB],
			active,
		});

		await h.api.openRecentFile('a.md', 'leaf-b');

		expect(h.workspace.setActiveLeaf).toHaveBeenCalledWith(inB, { focus: true });
	});

	it('分组、记录都不中时，选遍历到的第一个', async () => {
		const first = leafWithFile('leaf-a', 'a.md');
		const second = leafWithFile('leaf-b', 'a.md');
		const h = makeHarness({
			mode: { openInNewTab: true, reuseOpen: true },
			leaves: [first, second],
		});

		await h.api.openRecentFile('a.md', 'leaf-1');

		expect(h.workspace.setActiveLeaf).toHaveBeenCalledWith(first, { focus: true });
	});
});

describe('openRecentJump（大纲行）', () => {
	const jump = (): NavEntry => ({ kind: 'visit', path: 'a.md', leafId: 'leaf-1', t: 1 });

	it('命中已打开的标签页：把条目的 leafId 改成它，再推栈（栈靠 leafId 找落点）', async () => {
		const existing = leafWithFile('leaf-2', 'a.md');
		const h = makeHarness({ mode: { openInNewTab: true, reuseOpen: true }, leaves: [existing] });
		const entry = jump();

		await h.api.openRecentJump(entry);

		expect(entry.leafId).toBe('leaf-2');
		expect(h.travelTo).toHaveBeenCalledTimes(1);
		expect(h.travelTo.mock.calls[0]).toHaveLength(2);
	});

	it('没命中：带 tab 推栈，开新标签页', async () => {
		const h = makeHarness({ mode: { openInNewTab: true, reuseOpen: true } });
		const entry = jump();

		await h.api.openRecentJump(entry);

		expect(entry.leafId).toBe('leaf-1');
		expect(h.travelTo).toHaveBeenCalledWith(entry, 'tab');
	});

	it('新标签页关着：原样推栈', async () => {
		const h = makeHarness();
		await h.api.openRecentJump(jump());
		expect(h.travelTo).toHaveBeenCalledWith(jump(), undefined);
	});

	it('显式手势带 target：原样推栈，不碰 leafId', async () => {
		const existing = leafWithFile('leaf-2', 'a.md');
		const h = makeHarness({ mode: { openInNewTab: true, reuseOpen: true }, leaves: [existing] });
		const entry = jump();

		await h.api.openRecentJump(entry, 'tab');

		expect(entry.leafId).toBe('leaf-1');
		expect(h.travelTo).toHaveBeenCalledWith(entry, 'tab');
	});
});

describe('openRecentView（视图行）', () => {
	const view = (): NavEntry => ({ kind: 'view', viewType: 'graph', t: 1 } as NavEntry);

	it('去重开着：把 target 留给栈，栈自己会找已显示这个视图的标签页', async () => {
		const h = makeHarness({ mode: { openInNewTab: true, reuseOpen: true } });
		await h.api.openRecentView(view());
		expect(h.openViewPlace).toHaveBeenCalledTimes(1);
		expect(h.openViewPlace.mock.calls[0]).toHaveLength(2);
	});

	it('去重关着：带 tab，每次都新开一个', async () => {
		const h = makeHarness({ mode: { openInNewTab: true, reuseOpen: false } });
		await h.api.openRecentView(view());
		expect(h.openViewPlace).toHaveBeenCalledWith(view(), 'tab');
	});

	it('新标签页关着：原样交给栈', async () => {
		const h = makeHarness();
		await h.api.openRecentView(view());
		expect(h.openViewPlace.mock.calls[0]).toHaveLength(2);
	});

	it('显式手势带 target：原样交给栈', async () => {
		const h = makeHarness({ mode: { openInNewTab: true, reuseOpen: false } });
		await h.api.openRecentView(view(), 'tab');
		expect(h.openViewPlace).toHaveBeenCalledWith(view(), 'tab');
	});
});