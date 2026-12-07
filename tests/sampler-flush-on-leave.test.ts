// Sampler.flushOnLeave 的「读者没动过视口就不写」那道门：基准是**像素**，由恢复落定那一刻
// 改写（见 open-scroll）。
//
// 它挡的是一条实测过的累积漂移（2026-12-07）：长表格里 core 把整块落偏，兜底纠正又把视口
// 挪到目标行顶上，而切走时回读出来的行号比真实行低约半行 —— 写进库后每轮再低一行，读者
// 看见「每次切回都往上挪一行」。

import { describe, it, expect, vi } from 'vitest';

import { MarkdownView } from 'obsidian';
import { Sampler } from '@/position/capture/sampler';
import { PositionState } from '@/position/state';
import { PositionStore } from '@/position/storage/position-store';
import { writeOpenScroll } from '@/position/capture/open-scroll';
import { DEFAULT_SETTINGS, PluginSettings } from '@/types';

type DatabaseStub = {
	db: Record<string, unknown>;
	setState: ReturnType<typeof vi.fn>;
	deleteFile: ReturnType<typeof vi.fn>;
};

// 假的 markdown 视图：真原型链（好让 instanceof 通过），只带 flushOnLeave 会碰的那几个字段。
// `mode` 决定有没有源码滚动容器 —— 阅读视图没有 cm，那道门无从比较。
function makeFakeView(path: string, mode: 'source' | 'preview', scrollTop: number): MarkdownView {
	const view = Object.assign(Object.create(MarkdownView.prototype), {
		file: { path },
		getMode: () => mode,
		// 回读出来的行号：表格块内的插值，比真实行低约半行（76.471 → 76）。
		currentMode: { getScroll: () => 76.471 },
		editor: mode === 'source'
			? { lineCount: () => 200, cm: { scrollDOM: { scrollTop } } }
			: undefined,
		getViewType: () => 'markdown',
	}) as MarkdownView;
	(view as unknown as { leaf: unknown }).leaf = { id: 'leaf-1', view };
	return view;
}

function makeHarness(mode: 'source' | 'preview', scrollTop: number) {
	const view = makeFakeView('table.md', mode, scrollTop);
	const database: DatabaseStub = { db: {}, setState: vi.fn(), deleteFile: vi.fn() };
	const app = {
		// store 启动时要拼 localStorage 的键（桌面端按 vault 区分）。
		appId: 'test-vault',
		workspace: { getActiveViewOfType: () => view, iterateAllLeaves: () => undefined },
		metadataCache: { getFileCache: () => null },
	};
	const settings = { ...DEFAULT_SETTINGS } as PluginSettings;
	const state = new PositionState(settings);
	const store = new PositionStore(app as never, database as never);
	const sampler = new Sampler(app as never, store, settings, state, {
		recordOpen: vi.fn(), recordTeleport: vi.fn(), refreshTop: vi.fn(),
	} as never);
	return { sampler, state, database, view };
}

describe('Sampler.flushOnLeave —— 与落定后的像素相同就不写', () => {
	it('视口还停在落定像素上（≤1px）：一个字都不写', () => {
		const h = makeHarness('source', 2328.4);
		// 恢复落定那一刻记下的基准（表格里纠正后的 row 顶）。
		writeOpenScroll(h.view.leaf, 2328);

		h.sampler.flushOnLeave(h.view, 'table.md', { scroll: 76 });

		expect(h.database.setState).not.toHaveBeenCalled();
	});

	it('读者挪过视口：照旧写（表格里滚完立刻切走的那一次不能丢）', () => {
		const h = makeHarness('source', 2400);
		writeOpenScroll(h.view.leaf, 2328);

		h.sampler.flushOnLeave(h.view, 'table.md', { scroll: 78 });

		expect(h.database.setState).toHaveBeenCalledTimes(1);
		const [filePath, st] = h.database.setState.mock.calls[0];
		expect(filePath).toBe('table.md');
		expect(st).toMatchObject({ scroll: 78 });
	});

	it('摸不到滚动容器（阅读视图）：无从比较，照旧写', () => {
		const h = makeHarness('preview', 0);
		writeOpenScroll(h.view.leaf, 2328);

		h.sampler.flushOnLeave(h.view, 'table.md', { scroll: 76 });

		expect(h.database.setState).toHaveBeenCalledTimes(1);
	});

	it('这次 open 没记过基准：不把「没有答案」读成「没动过」', () => {
		const h = makeHarness('source', 2328);
		writeOpenScroll(h.view.leaf, undefined);

		h.sampler.flushOnLeave(h.view, 'table.md', { scroll: 76 });

		expect(h.database.setState).toHaveBeenCalledTimes(1);
	});
});
