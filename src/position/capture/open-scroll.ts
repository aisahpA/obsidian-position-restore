import { WorkspaceLeaf } from 'obsidian';

// leaf 上的一个 transient：本次 open 把视口落在了哪个**像素**。采集侧拿它回答一个问题 ——
// 这次滚动是读者动的，还是 open 自己涂的？点文件那一下点击本身就是输入，`hasUserIntent`
// 骗得过；这个像素骗不过。
//
// 写方两处，读方一处：
//  · patcher 在 setViewState 之后记 core 涂下的值；
//  · 恢复落定（anchorToSettledState）之后再改一次 —— 兜底纠正会把视口从 core 停的地方挪开
//    （长表格整块落偏半屏，见 relandSourcePixels），那一刻的像素才是「读者从这里接管」。
//    少了这一次更新，「读者没动过」那道门就永远答「动过」，因为它比的是一个我们自己已经
//    走开的像素：2026-12-07 实测，表格里每次切回都往上挪一行就是这么来的。
//  · 读方是 Sampler（openedAtOf）。
//
// 存 leaf 的 transient 上而不是插件的表里：跟着 leaf 走，关掉就自动没了，不必再挂清理。
interface Holder {
	__prOpenScroll?: number;
}

// 读不到（这个 leaf 这次 open 没记过、或视图没有源码滚动容器）时返回 null ——
// 调用方据此「无从判断」，一律放行，绝不把 null 读成「像素 0 = 读者没动」。
export function readOpenScroll(leaf: WorkspaceLeaf): number | null {
	const holder = leaf as unknown as Holder;
	return typeof holder.__prOpenScroll === 'number' ? holder.__prOpenScroll : null;
}

export function writeOpenScroll(leaf: WorkspaceLeaf, top: number | undefined): void {
	(leaf as unknown as Holder).__prOpenScroll = top;
}
