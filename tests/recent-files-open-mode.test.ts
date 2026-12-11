// 「打开方式」两个开关的存储契约：它们只在本机、只在这个库里，不进 data.json。
// 这里钉住默认值、坏数据怎么归一，以及读写走的是哪一对 app 方法。

import { describe, it, expect, vi } from 'vitest';
import { App } from 'obsidian';

import {
	DEFAULT_RECENT_FILES_OPEN_MODE,
	loadRecentFilesOpenMode,
	saveRecentFilesOpenMode,
} from '@/recent-files/open-mode';

const KEY = 'position-restore:recent-files-open-mode';

function fakeApp(initial?: unknown, opts: { throwsOnLoad?: boolean; throwsOnSave?: boolean } = {}) {
	const store: Record<string, unknown> = {};
	if (initial !== undefined)
		store[KEY] = initial;
	const app = {
		loadLocalStorage: vi.fn((key: string) => {
			if (opts.throwsOnLoad)
				throw new Error('storage unavailable');
			return key in store ? store[key] : null;
		}),
		saveLocalStorage: vi.fn((key: string, value: unknown) => {
			if (opts.throwsOnSave)
				throw new Error('quota exceeded');
			store[key] = value;
		}),
	};
	return { app: app as unknown as App, store };
}

describe('loadRecentFilesOpenMode', () => {
	it('没有存过时用默认值：不新开标签页，去重开', () => {
		const { app } = fakeApp();
		expect(loadRecentFilesOpenMode(app)).toEqual(DEFAULT_RECENT_FILES_OPEN_MODE);
		expect(DEFAULT_RECENT_FILES_OPEN_MODE).toEqual({ openInNewTab: false, reuseOpen: true });
	});

	it('只有显式的 true 才算开；缺字段的 reuseOpen 算开', () => {
		expect(loadRecentFilesOpenMode(fakeApp({ openInNewTab: true }).app))
			.toEqual({ openInNewTab: true, reuseOpen: true });
		expect(loadRecentFilesOpenMode(fakeApp({ openInNewTab: 'yes' }).app))
			.toEqual({ openInNewTab: false, reuseOpen: true });
		expect(loadRecentFilesOpenMode(fakeApp({ openInNewTab: false, reuseOpen: false }).app))
			.toEqual({ openInNewTab: false, reuseOpen: false });
	});

	it('读不出来或存了非对象时退回默认', () => {
		expect(loadRecentFilesOpenMode(fakeApp(undefined, { throwsOnLoad: true }).app))
			.toEqual(DEFAULT_RECENT_FILES_OPEN_MODE);
		expect(loadRecentFilesOpenMode(fakeApp('openInNewTab=true').app))
			.toEqual(DEFAULT_RECENT_FILES_OPEN_MODE);
		expect(loadRecentFilesOpenMode(fakeApp(null).app)).toEqual(DEFAULT_RECENT_FILES_OPEN_MODE);
	});
});

describe('saveRecentFilesOpenMode', () => {
	it('写进 app 的 localStorage 封装，读回同一份', () => {
		const { app, store } = fakeApp();
		saveRecentFilesOpenMode(app, { openInNewTab: true, reuseOpen: false });
		expect(store[KEY]).toEqual({ openInNewTab: true, reuseOpen: false });
		expect(loadRecentFilesOpenMode(app)).toEqual({ openInNewTab: true, reuseOpen: false });
	});

	it('写失败不抛异常：开关坏了不值得让插件起不来', () => {
		const { app } = fakeApp(undefined, { throwsOnSave: true });
		expect(() => saveRecentFilesOpenMode(app, DEFAULT_RECENT_FILES_OPEN_MODE)).not.toThrow();
	});
});