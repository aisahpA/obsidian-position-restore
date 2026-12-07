// 阅读恢复的揭幕判据与短遮罩：预算内没落定就补施加，到点必揭；揭幕后还有有界补落。
// 前三条钉住 waitForRestorePainted 的单元语义：
//  - 没落定就补一次，撑满预算才收手；
//  - 落在目标上就提前收手，一次都不重贴；
//  - **回读答不出来**（阅读渲染器还没量完，`getScroll()` 报 null）算「还没落定」，
//    绝不是「已经落定」—— 把它当落定，遮罩就会在渲染中途揭开。
// 后两组钉住 2026-12-07 的真机改判：阅读遮罩 400ms 且不受 `restoreOpenCover` 管；
// 渲染器迟迟不落时揭幕后按 200ms × 3 次补发，用户一碰就停。
//
// 另外钉死遮罩的**总时长就是一条预算**：内容就绪与揭幕确认共享它。

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { MarkdownView, type WorkspaceLeaf } from 'obsidian';

import {
	RESTORE_MASK_BUDGET_PREVIEW,
	waitForRestorePainted,
} from '@/shared/wait';
import { RestoreModes } from '@/position/restore/modes';
import { SourcePixelCorrector } from '@/position/restore/pixels';
import { PositionState } from '@/position/state';
import { DEFAULT_SETTINGS } from '@/types';

beforeEach(() => {
	// OpenCover 经 Obsidian 对 HTMLElement 的 setCssStyles 扩展来上遮罩，jsdom 缺这个。
	Object.defineProperty(HTMLElement.prototype, 'setCssStyles', {
		value(this: HTMLElement, styles: Record<string, string>) {
			Object.assign(this.style, styles);
		},
		configurable: true,
		writable: true,
	});
});

const wait = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

// 一个阅读模式的替身：contentEl（遮罩落在它身上）、containerEl 里挂着渲染器就绪
// 所需的 sizer 与滚动容器。`report()` 就是渲染器的嘴 —— 传 null 表示它还没量完
// （`getScroll()` 报 null），传数字表示它现在报这个位置。
function makePreviewView(leafId = 'leaf-1', cursor?: { line: number; ch: number }) {
	const contentEl = document.createElement('div');
	const containerEl = document.createElement('div');
	const sizer = document.createElement('div');
	sizer.className = 'markdown-preview-sizer';
	sizer.append(document.createElement('div'));
	// jsdom 不做版面，所以 scrollHeight 永远是 0 —— isContentReady 会一直为假，
	// waitForContentReady 会烧掉它 2000ms 的期限。把真浏览器算出来的那个
	// 「渲染器产出了内容」信号桩掉。
	Object.defineProperty(sizer, 'scrollHeight', { value: 1000, configurable: true });
	const scroller = document.createElement('div');
	scroller.className = 'markdown-preview-view';
	containerEl.append(sizer, scroller);

	let reported: number | null = 0;
	const applies: number[] = [];
	const view = new MarkdownView(undefined as never) as MarkdownView & Record<string, unknown>;
	Object.assign(view, {
		leaf: { id: leafId, containerEl } as unknown as WorkspaceLeaf,
		file: { path: 'a.md' },
		getMode: () => 'preview',
		currentMode: { getScroll: () => reported },
		data: 'x',
		contentEl,
		containerEl,
		editor: { getCursor: () => cursor },
		setEphemeralState: (s: Record<string, unknown>) => {
			applies.push((s.scroll as number) ?? 0);
		},
	});
	return {
		view,
		scroller,
		applies,
		// 渲染器报出位置：真 scroller 跟着动，hasPreviewScrolled 那道门才放行。
		report: (value: number | null) => {
			reported = value;
			scroller.scrollTop = value ?? 0;
		},
	};
}

describe('waitForRestorePainted 的等待语义', () => {
	it('没落定就补一次，撑满整个预算才收手', async () => {
		const p = makePreviewView();
		p.report(0); // 渲染器说「还在顶部」

		const startedAt = Date.now();
		await waitForRestorePainted(p.view, { scroll: 10 }, () => true, 200);

		expect(Date.now() - startedAt).toBeGreaterThanOrEqual(180);
		// 补一次就够：每帧重贴会被编辑器当成一次新滚动，落点反而被自己推低。
		expect(p.applies).toEqual([10]);
	});

	it('已经在目标上就提前收手，一次都不重贴', async () => {
		const p = makePreviewView();
		p.report(10);

		const startedAt = Date.now();
		await waitForRestorePainted(p.view, { scroll: 10 }, () => true, RESTORE_MASK_BUDGET_PREVIEW);

		expect(Date.now() - startedAt).toBeLessThan(300);
		expect(p.applies).toEqual([]);
	});

	it('回读答不出来算「还没落定」—— 不许当成已经落定', async () => {
		const p = makePreviewView();
		p.report(null); // getScroll() 报 null：渲染器还没产出位置

		const startedAt = Date.now();
		await waitForRestorePainted(p.view, { scroll: 10 }, () => true, 200);

		// 既没有提前退出（那不是「已落定」），也不会因为读不到就乱推。
		expect(Date.now() - startedAt).toBeGreaterThanOrEqual(180);
		expect(p.applies).toEqual([]);
	});

	it('光标对不上也算落定 —— 两种模式都不再拿它当判据', async () => {
		// 源码的光标改成静默落（不滚视口），阅读的 setEphemeralState 根本不认 cursor。
		// 旧判据要求光标回读匹配，于是带光标的记录永远等满预算，哪怕滚动早就到了。
		const p = makePreviewView('leaf-1', { line: 0, ch: 0 });
		p.report(10);

		const startedAt = Date.now();
		await waitForRestorePainted(p.view, {
			scroll: 10,
			cursor: { from: { line: 7, ch: 3 }, to: { line: 7, ch: 3 } },
		}, () => true, RESTORE_MASK_BUDGET_PREVIEW);

		expect(Date.now() - startedAt).toBeLessThan(300);
		expect(p.applies).toEqual([]);
	});
});

describe('阅读视图的短遮罩不受开关管', () => {
	// 只测遮罩与等待：共享收口那条路会写活动 leaf 的账本与提示，不属于这里。
	async function runWith(settings = DEFAULT_SETTINGS, reported: number | null = 0) {
		const p = makePreviewView();
		const state = new PositionState(settings);
		state.noAnchorLeafIds.add('leaf-1');
		const modes = new RestoreModes(state);
		const pixels = (modes as unknown as {
			pixels: { settleSourcePixels: () => Promise<void> };
		}).pixels;
		const settle = vi.spyOn(pixels, 'settleSourcePixels').mockResolvedValue(undefined);

		p.report(reported);
		const startedAt = Date.now();
		const restore = modes.maskedRestoreSt(p.view, { scroll: 10 }, () => true);
		await wait(40);
		const during = p.view.contentEl.style.opacity;
		await restore;
		return { p, settle, elapsed: Date.now() - startedAt, during };
	}

	it('出厂默认关也涂 400ms 短盖，揭幕后位置仍施加', async () => {
		const { p, settle, elapsed, during } = await runWith();

		expect(during).toBe('0');
		expect(p.view.contentEl.style.opacity).toBe('');
		// apply() 一次 + 遮罩里补施加一次；不跑源码那套像素纠正。
		expect(p.applies).toEqual([10, 10]);
		expect(settle).not.toHaveBeenCalled();
		expect(elapsed).toBeGreaterThanOrEqual(RESTORE_MASK_BUDGET_PREVIEW - 100);
		expect(elapsed).toBeLessThan(RESTORE_MASK_BUDGET_PREVIEW + 400);
	});

	it('开关开着也不延长阅读遮罩，仍按同一条预算收手', async () => {
		const { p, elapsed, during } = await runWith({ ...DEFAULT_SETTINGS, restoreOpenCover: true });

		expect(during).toBe('0');
		expect(p.view.contentEl.style.opacity).toBe('');
		expect(elapsed).toBeLessThan(RESTORE_MASK_BUDGET_PREVIEW + 400);
	});

	it('内容就绪与揭幕确认仍共享一条预算，不另起一段等待', async () => {
		const p = makePreviewView();
		const state = new PositionState(DEFAULT_SETTINGS);
		state.noAnchorLeafIds.add('leaf-1');
		const modes = new RestoreModes(state);

		p.report(null); // 渲染器还没量完：内容就绪这一段会一直等下去
		const startedAt = Date.now();
		const restore = modes.maskedRestoreSt(p.view, { scroll: 10 }, () => true);
		// 早于预算末尾才就绪，而且永远落不到目标行上（渲染器一直报「还在顶部」）。
		window.setTimeout(() => p.report(0), 100);

		await restore;
		const elapsed = Date.now() - startedAt;
		// 内容就绪若另起 2000ms 的上限，这里会到 2 秒以上。
		expect(elapsed).toBeGreaterThanOrEqual(RESTORE_MASK_BUDGET_PREVIEW - 100);
		expect(elapsed).toBeLessThan(RESTORE_MASK_BUDGET_PREVIEW + 400);
		expect(p.view.contentEl.style.opacity).toBe('');
	});
});

describe('阅读揭幕后的有界补落', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	function makePixels() {
		return { pixels: new SourcePixelCorrector(new PositionState(DEFAULT_SETTINGS)) };
	}

	it('渲染器迟迟不落时按 200ms 重发三次后停手', async () => {
		const p = makePreviewView();
		p.report(0); // 回显 0，真正的 scroller 还没动
		const { pixels } = makePixels();

		const done = pixels.relandDriftedScroll(p.view, { scroll: 10 }, () => true);
		await vi.advanceTimersByTimeAsync(650);
		await done;

		expect(p.applies).toEqual([10, 10, 10]);
	});

	it('中途真正落定就不再重发', async () => {
		const p = makePreviewView();
		p.report(0);
		const { pixels } = makePixels();

		const done = pixels.relandDriftedScroll(p.view, { scroll: 10 }, () => true);
		window.setTimeout(() => p.report(10), 100); // 第一次补落之后就真落定了
		await vi.advanceTimersByTimeAsync(650);
		await done;

		expect(p.applies).toEqual([10]); // 不再有 200ms/400ms 那两次
	});

	it('读者新的触摸立即中止，不跟用户较劲', async () => {
		const p = makePreviewView();
		p.report(0);
		const state = new PositionState(DEFAULT_SETTINGS);
		const pixels = new SourcePixelCorrector(state);

		const done = pixels.relandDriftedScroll(p.view, { scroll: 10 }, () => true);
		window.setTimeout(() => {
			state.lastTouchAt = Date.now() + 1000;
		}, 100);
		await vi.advanceTimersByTimeAsync(650);
		await done;

		expect(p.applies).toEqual([10]); // 只跑第一轮；没有触摸时会补三轮
	});
});
