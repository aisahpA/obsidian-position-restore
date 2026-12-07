// pixels 的「整体块几何不可信」判据：Obsidian 原生源码编辑器把一张管道表格渲染成**一个**
// 整体 widget（DOM 里是 `table.table-editor`），CM6 对表格内部的位置答不出行级矩形 ——
// 实测 coordsAtPos(第 10 行) 与 coordsAtPos(第 60 行) 是同一个矩形，posAtCoords 沿表格往下
// 探也一律答同一个 pos。
//
// 那些读数正是用户 2026-12-05 报的现象的全部原因：揭幕后的一次性纠正拿「表格顶」当「目标行
// 的位置」，判成偏了半屏以上，把**已经落对的**视口拽回表格顶。这组用例钉住的是：读数报整块
// 位置时，任何纠正都不许动视口。

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MarkdownView, WorkspaceLeaf } from 'obsidian';
import { SourcePixelCorrector } from '@/position/restore/pixels';
import { PositionState } from '@/position/state';
import { DEFAULT_SETTINGS } from '@/types';

// 一张 94 行表格的整体块：块顶在 220，块底在 3083（表格自己的高度）。表格里**任何** pos 都
// 返回这个矩形 —— 真机实测的形状。
const BLOCK_TOP = 220;
const BLOCK_BOTTOM = 3083;
const TABLE_FIRST_LINE_FROM = 112;

function makeHarness(opts: { block?: boolean; targetTop?: number; scrollTop?: number } = {}) {
	const { block = true, targetTop = BLOCK_TOP, scrollTop = 1562.5 } = opts;
	const scrollDOM = document.createElement('div');
	let currentScrollTop = scrollTop;
	Object.defineProperty(scrollDOM, 'scrollTop', {
		get: () => currentScrollTop,
		set: (v: number) => {
			currentScrollTop = v;
		},
		configurable: true,
	});
	Object.defineProperty(scrollDOM, 'clientHeight', { value: 297, configurable: true });
	Object.defineProperty(scrollDOM, 'scrollHeight', { value: 3535, configurable: true });
	// 容器贴在屏幕顶端：rect.top 为 0，于是 delta 就等于 coords.top。
	scrollDOM.getBoundingClientRect = () => ({ top: 0, bottom: 297, left: 0, right: 800, width: 800, height: 297 }) as DOMRect;

	// 文档：200 行，第 n 行从 (n-1)*10 起。表格从第 6 行起，所以第 50 行的 from 是 490。
	// `lineAt` 让「表格那一行落在哪个块」问得出来：整体块时块起点是第 6 行（pos 50），
	// 直通到文档末尾 —— 表格 widget 的形状。
	const doc = {
		lines: 200,
		length: 2000,
		line: (n: number) => ({ from: (n - 1) * 10 }),
		lineAt: (pos: number) => ({ number: block ? Math.max(6, Math.floor(pos / 10) + 1) : Math.floor(pos / 10) + 1 }),
		toString: () => 'x'.repeat(2000),
	};

	// 整体块时 DOM 里真的挂着一张 table-editor（thead 1 行 + 94 个数据行），行级像素由 `<tr>`
	// 决定；目标行（第 50 行 = 表内第 45 行）的顶落在 BLOCK_TOP —— 于是「正确答案」是 220，
	// 而不是整块底 3083。
	// 行的屏幕位置 = 文档坐标 - scrollTop（真机上 getBoundingClientRect 就是这么动的）。
	// 文档坐标里第 50 行（表内数据第 45 行）的顶是 BLOCK_TOP + 45 × 30。
	const contentDOM = document.createElement('div');
	if (block) {
		const table = document.createElement('table');
		table.className = 'table-editor';
		const thead = document.createElement('thead');
		const headerTr = document.createElement('tr');
		headerTr.getBoundingClientRect = () => {
			const top = BLOCK_TOP - scrollDOM.scrollTop;
			return { top, bottom: top + 30 } as DOMRect;
		};
		thead.appendChild(headerTr);
		const tbody = document.createElement('tbody');
		for (let i = 0; i < 94; i++) {
			const tr = document.createElement('tr');
			const docTop = BLOCK_TOP + (i + 1) * 30;
			tr.getBoundingClientRect = () => {
				const top = docTop - scrollDOM.scrollTop;
				return { top, bottom: top + 30 } as DOMRect;
			};
			tbody.appendChild(tr);
		}
		table.appendChild(thead);
		table.appendChild(tbody);
		contentDOM.appendChild(table);
	}

	const cm = {
		state: { doc },
		scrollDOM,
		contentDOM,
		viewport: { from: 0, to: 1 << 30 },
		posAtCoords: () => TABLE_FIRST_LINE_FROM,
		// 整体块：任何 pos 都是同一矩形；普通行才按 pos 给各自的顶。
		coordsAtPos: (pos: number) =>
			block
				? { top: BLOCK_TOP, bottom: BLOCK_BOTTOM }
				: { top: pos === 500 ? targetTop : BLOCK_TOP, bottom: (pos === 500 ? targetTop : BLOCK_TOP) + 24 },
		requestMeasure: () => undefined,
		defaultLineHeight: 24,
		lineBlockAt: (pos: number) => (block ? { from: 50, to: 2000 } : { from: pos, to: pos }),
	};

	const containerEl = document.createElement('div');
	const leaf = { id: 'leaf-1', containerEl } as unknown as WorkspaceLeaf;
	const view = Object.assign(new MarkdownView(undefined as never), {
		leaf,
		file: { path: 'a.md' },
		getMode: () => 'source',
		currentMode: { getScroll: () => 50 },
		data: 'x'.repeat(2000),
		contentEl: document.createElement('div'),
		containerEl,
		editor: { cm, getCursor: () => undefined },
	}) as unknown as MarkdownView;
	(leaf as unknown as { view: unknown }).view = view;

	const state = new PositionState(DEFAULT_SETTINGS);
	return { pixels: new SourcePixelCorrector(state), view, scrollDOM, state };
}

describe('整体块里的行级几何不可信 —— 不拽视口', () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it('目标行在表格 widget 里时，纠正只按 <tr> 真像素，不拽回整块顶', async () => {
		// 视口停在 1562.5。整块矩形报的是块顶（220），按它纠正就会把视口拽到 220 —— 正是用户
		// 报的「一下被拽到表格最上面之上那行」。目标行（0 基第 50 行 = 表内第 44 个数据行）的
		// DOM 真顶是 1540，纠正只许对到 1540 —— 表格块的门槛是半行（12px），22.5px 的偏差算没
		// 对齐（2026-12-07 起；此前半屏死区把它放过了）。
		const { pixels, view, scrollDOM } = makeHarness();
		void pixels.relandDriftedScroll(view, { scroll: 50 }, () => true);
		await vi.advanceTimersByTimeAsync(500);
		expect(scrollDOM.scrollTop).toBe(1540);
	});

	it('表格块里的偏差在半行以内时不动视口', async () => {
		// 起手就落在目标行的真顶上：半行死区必须放过它，否则每次切回都会挪一下，累积成
		// 2026-12-06 那条「每次切回偏一行」。
		const { pixels, view, scrollDOM } = makeHarness({ scrollTop: 1540 });
		void pixels.relandDriftedScroll(view, { scroll: 50 }, () => true);
		await vi.advanceTimersByTimeAsync(500);
		expect(scrollDOM.scrollTop).toBe(1540);
	});

	it('目标行落在普通行里时，纠正照旧生效', async () => {
		// 同样的视口位置，但读数按 pos 给出各行自己的顶：目标行的顶在视口坐标 300 处，视口
		// 得往下挪 300 才对得齐。
		const { pixels, view, scrollDOM } = makeHarness({ block: false, targetTop: 300 });
		void pixels.relandDriftedScroll(view, { scroll: 50 }, () => true);
		await vi.advanceTimersByTimeAsync(500);
		expect(scrollDOM.scrollTop).toBeCloseTo(1862.5, 1);
	});

	it('目标行在整体块里时，遮罩下的落定直接交回，不白等到 deadline', async () => {
		const { pixels, view, scrollDOM } = makeHarness();
		const done = pixels.settleSourcePixels(view, { scroll: 50 }, () => true, 800);
		await vi.advanceTimersByTimeAsync(0);
		await done;
		// 不推进时钟也能收口 —— 说明它在第一帧就交了回，而不是等满 800ms。
		expect(scrollDOM.scrollTop).toBe(1562.5);
	});
});
describe('表格 widget 里的行按 DOM 量（tableRowOffset）', () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	// 一张「表格档位」的 cm：表格在文档第 6 行起（表头），前面 5 行普通行，块起点 pos 为 55。
	// 表格 DOM 里 thead 一条 tr、tbody 若干条 tr，行高 30，表格顶落在容器坐标 tableTop。
	function makeTableCm(opts: { bodyRows: number; tableTop: number }) {
		const contentDOM = document.createElement('div');
		const table = document.createElement('table');
		table.className = 'table-editor';
		const thead = document.createElement('thead');
		const headerTr = document.createElement('tr');
		headerTr.getBoundingClientRect = () => rect(opts.tableTop, 30);
		thead.appendChild(headerTr);
		const tbody = document.createElement('tbody');
		const trs: HTMLElement[] = [];
		for (let i = 0; i < opts.bodyRows; i++) {
			const tr = document.createElement('tr');
			tr.getBoundingClientRect = () => rect(opts.tableTop + (i + 1) * 30, 30);
			tbody.appendChild(tr);
			trs.push(tr);
		}
		table.appendChild(thead);
		table.appendChild(tbody);
		contentDOM.appendChild(table);
		const scroller = document.createElement('div');
		Object.defineProperty(scroller, 'clientHeight', { value: 297, configurable: true });
		scroller.getBoundingClientRect = () => rect(0, 297);

		const doc = {
			lines: 200,
			length: 2000,
			line: (n: number) => ({ from: n === 6 ? 55 : 100 + n }),
			lineAt: () => ({ number: 6 }),
			toString: () => 'x',
		};
		const cm = {
			state: { doc },
			scrollDOM: scroller,
			contentDOM,
			viewport: { from: 0, to: 1 << 30 },
			posAtCoords: () => 55,
			coordsAtPos: () => ({ top: opts.tableTop, bottom: opts.tableTop + 2800 }),
			requestMeasure: () => undefined,
			defaultLineHeight: 30,
			lineBlockAt: () => ({ from: 55, to: 2000 }),
		};
		return { cm, headerTr, trs, scroller };
	}

	// 两张表同时渲染：第一张在视口上方（顶 -2000，94 个数据行），第二张是目标（顶 300，2 个
	// 数据行）。posAtDOM 把两个元素各自映射到块的起点 —— 真机上 CM6 对整块 widget 就是这么答的。
	function makeTwoTableCm() {
		const contentDOM = document.createElement('div');
		const addTable = (tableTop: number, rows: number[]) => {
			const table = document.createElement('table');
			table.className = 'table-editor';
			const thead = document.createElement('thead');
			const header = document.createElement('tr');
			header.getBoundingClientRect = () => rect(tableTop, 30);
			thead.appendChild(header);
			const tbody = document.createElement('tbody');
			for (const top of rows) {
				const tr = document.createElement('tr');
				tr.getBoundingClientRect = () => rect(top, 30);
				tbody.appendChild(tr);
			}
			table.appendChild(thead);
			table.appendChild(tbody);
			contentDOM.appendChild(table);
			return table;
		};
		const first = addTable(-2000, Array.from({ length: 94 }, (_, i) => -2000 + (i + 1) * 30));
		const second = addTable(300, [330, 360]);
		const scroller = document.createElement('div');
		Object.defineProperty(scroller, 'clientHeight', { value: 297, configurable: true });
		scroller.getBoundingClientRect = () => rect(0, 297);
		const starts = new Map<Node, number>([[first, 50], [second, 1090]]);
		const cm = {
			state: { doc: { lines: 200, length: 2000, line: (n: number) => ({ from: (n - 1) * 10 }), lineAt: () => ({ number: 110 }), toString: () => 'x' } },
			scrollDOM: scroller,
			contentDOM,
			viewport: { from: 0, to: 1 << 30 },
			posAtDOM: (node: Node) => starts.get(node) ?? -1,
			posAtCoords: () => 1090,
			coordsAtPos: () => ({ top: 300, bottom: 400 }),
			requestMeasure: () => undefined,
			defaultLineHeight: 30,
			lineBlockAt: () => ({ from: 1090, to: 1200 }),
		};
		return { cm };
	}

	function rect(top: number, height: number): DOMRect {
		return { top, bottom: top + height, left: 0, right: 800, width: 800, height } as DOMRect;
	}

	const call = (pixels: SourcePixelCorrector, cm: unknown, block: { line: number; from: number; to: number }, target: number) =>
		(pixels as unknown as {
			tableRowOffset: (c: unknown, b: { line: number; from: number; to: number }, t: number) => number | null;
		}).tableRowOffset(cm, block, target);

	it('数据行的偏移按 <tr> 的真实矩形交回', () => {
		const { cm } = makeTableCm({ bodyRows: 94, tableTop: -100 });
		const pixels = new SourcePixelCorrector(new PositionState(DEFAULT_SETTINGS));
		// 第 55 行 = 表内第 50 行 = 第 48 个数据行（0 基）；顶 = -100 + 49 × 30 = 1370。
		expect(call(pixels, cm, { line: 6, from: 55, to: 2000 }, 55)).toBe(1370);
	});

	it('表头行与分隔行各自钉住自己的边', () => {
		const { cm } = makeTableCm({ bodyRows: 94, tableTop: 200 });
		const pixels = new SourcePixelCorrector(new PositionState(DEFAULT_SETTINGS));
		// 第 6 行是表头。注意这里的行号是**1 基**，k = 6 - 6 + 1 = 1 → 表头，钉表格顶 200。
		// 而「第 6 行」在这个 mock 的 line() 里 pos 是 55（见 makeTableCm 的 doc.line）。
		expect(call(pixels, cm, { line: 6, from: 55, to: 2000 }, 5)).toBe(200);
		// 表格内第 2 行是 `|---|` 分隔行，没有自己的元素 → 钉表头下沿（200 + 30）。
		expect(call(pixels, cm, { line: 6, from: 55, to: 2000 }, 6)).toBe(230);
	});

	it('表格还没渲染出来（DOM 里没有 table）时交回 null', () => {
		const { cm } = makeTableCm({ bodyRows: 94, tableTop: 0 });
		(cm as unknown as { contentDOM: HTMLElement }).contentDOM = document.createElement('div');
		const pixels = new SourcePixelCorrector(new PositionState(DEFAULT_SETTINGS));
		expect(call(pixels, cm, { line: 6, from: 55, to: 2000 }, 55)).toBeNull();
	});

	it('posAtDOM 答的不是这一块时交回 null，不拿别的表顶账', () => {
		// 视口里挂着的那张表属于别的块：量它等于量一个不相干的位置，宁可退回不纠正。
		const { cm } = makeTableCm({ bodyRows: 94, tableTop: 0 });
		(cm as unknown as { posAtDOM: (n: Node) => number }).posAtDOM = () => 9000;
		const pixels = new SourcePixelCorrector(new PositionState(DEFAULT_SETTINGS));
		expect(call(pixels, cm, { line: 6, from: 55, to: 2000 }, 55)).toBeNull();
	});

	it('同屏两张表时量的是目标那一张，不是 DOM 里第一张', () => {
		// 多表笔记：目标行在第二张表里，而 DOM 第一张也是表（它在视口上方，顶在 -2000）。
		// 按第一张量会得到 -1940 —— 一个把视口拽到天上的偏移；正解是第二张表那一行的 360。
		const { cm } = makeTwoTableCm();
		const pixels = new SourcePixelCorrector(new PositionState(DEFAULT_SETTINGS));
		// 块起点 1090 = 第二张表表头那一行；目标行 0 基 112 = 表内第 4 行 = 第 2 个数据行。
		expect(call(pixels, cm, { line: 110, from: 1090, to: 1200 }, 112)).toBe(360);
	});
});

describe('表格块在补施加那一步就落地（landTableTarget）', () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it('core 把块底贴到视口底时，按 <tr> 一次落到目标行', async () => {
		// 视口停在块底附近（3000），目标行的 DOM 真顶在 1540 —— 必须一次落到位，而不是等
		// anchor 之后那次纠正（那一下是读者看得见的跳动）。
		const { pixels, view, scrollDOM } = makeHarness({ scrollTop: 3000 });
		const done = pixels.landTableTarget(view, 50, () => true, 0);
		await vi.advanceTimersByTimeAsync(200);
		await expect(done).resolves.toBe(true);
		expect(scrollDOM.scrollTop).toBe(1540);
	});

	it('表格已经渲染时，调用那一刻就落（不等帧，才藏得住那一下）', async () => {
		// 同步那一段必须在第一个 await 之前跑完：调用返回、还没推进时钟，scrollTop 就该变了 ——
		// 这正是「赶在同一帧 paint 之前」的可测形状。
		const { pixels, view, scrollDOM } = makeHarness({ scrollTop: 3000 });
		const done = pixels.landTableTarget(view, 50, () => true, 0);
		expect(scrollDOM.scrollTop).toBe(1540);
		await vi.advanceTimersByTimeAsync(200);
		await expect(done).resolves.toBe(true);
	});

	it('已经对齐（半行以内）时不动视口', async () => {
		const { pixels, view, scrollDOM } = makeHarness({ scrollTop: 1540 });
		const done = pixels.landTableTarget(view, 50, () => true, 0);
		await vi.advanceTimersByTimeAsync(200);
		await expect(done).resolves.toBe(true);
		expect(scrollDOM.scrollTop).toBe(1540);
	});

	it('目标行不在整体块里时交回 false，让调用方走按行施加', async () => {
		const { pixels, view, scrollDOM } = makeHarness({ block: false });
		await expect(pixels.landTableTarget(view, 50, () => true, 0)).resolves.toBe(false);
		expect(scrollDOM.scrollTop).toBe(1562.5);
	});

	it('读者已接管视口时不动，也不再按行施加', async () => {
		// 触摸比这次 open 的基准新 ⇒ 视口归读者，纠正器必须让开。
		const { pixels, view, scrollDOM, state } = makeHarness({ scrollTop: 3000 });
		state.lastTouchAt = 1000;
		const done = pixels.landTableTarget(view, 50, () => true, 999);
		await vi.advanceTimersByTimeAsync(200);
		await expect(done).resolves.toBe(true);
		expect(scrollDOM.scrollTop).toBe(3000);
	});
});
