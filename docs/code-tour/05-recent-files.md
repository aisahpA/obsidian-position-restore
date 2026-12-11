# 05 最近文件面板

## 这段是干什么的

把去过的**笔记**列出来。**它是「笔记登记簿」，不是「走过的路」** —— 这与前进后退栈的区别
写在 [`places.ts`](/src/recent-files/places.ts#L12)：栈是遍历工具（有序、绑游标、跳转即截断，且**照记跳转与落点**），这个
列表是无序登记簿（跳转不截断、按笔记去重、**跳转一律降级成访问**）。

⇒ **一份记录 = 一行，身份就是它的 path**（无路径视图是它的视图类型），没有第二套身份
（`placeKey` 已于 2026-10-05 删掉），也没有第二个池子。**落点不在这里** —— 它在栈里；
读者想去某一节，是**搜**出来的（见下面的「大纲行」）。

| 文件 | 职责 |
|---|---|
| `recent-files/places.ts` | 仓库：去重、上限、钉住、MRU、**把 jump 降级成 visit** |
| `recent-files/places-store.ts` | 落盘（localStorage，版本 3） |
| `recent-files/open-mode.ts` | 「打开方式」的本机存储（不进 data.json）、三个入口共用的判定与切回动作 |
| `recent-files/browser/view.ts` / `modal.ts` | 两个壳：常驻侧栏 / 对话框 |
| `recent-files/browser/body.ts` | 两个壳共用的一切：工具栏、键盘、跳转、右键菜单 |
| `recent-files/browser/arrows.ts` | 列表脚下那四个箭头（后退/前进 + 当前视图两端：markdown 或第三方视图） |
| `recent-files/browser/row-preview.ts` | 一行的**悬停预览**：向 app 要 popover，并守候它的答案 |
| `recent-files/browser/list.ts` | 真正造 DOM 的地方（文件行 + 大纲行） |
| `recent-files/browser/listing.ts` / `model.ts` | 纯分组 / **纯过滤判据** / 纯显示 |
| `recent-files/browser/reads.ts` | **唯一**读 vault 的地方（带缓存） |
| `recent-files/browser/tip.ts` / `hover-settle.ts` / `long-press.ts` | 提示、预览落定、手机长按 |

## 入口在哪

- [`NavPlaces`](/src/recent-files/places.ts#L175)、[`cap`](/src/recent-files/places.ts#L151)、[`trim`](/src/recent-files/places.ts#L711)、
  [`remember`](/src/recent-files/places.ts#L294)（降级就在这里）、[`pruneExcluded`](/src/recent-files/places.ts#L515)、[`travelToHeading`](/src/recent-files/places.ts#L458)。
- [`RecentFilesBrowser`](/src/recent-files/browser/body.ts#L92)：[`mount`](/src/recent-files/browser/body.ts#L142)、[`render`](/src/recent-files/browser/body.ts#L268)、
  [`contextRow`](/src/recent-files/browser/body.ts#L536)。
- [`ArrowBar`](/src/recent-files/browser/arrows.ts#L62)：[`refresh`](/src/recent-files/browser/arrows.ts#L90)、[`press`](/src/recent-files/browser/arrows.ts#L100)。
- [`RowPreview`](/src/recent-files/browser/row-preview.ts#L28)：[`hoverRow`](/src/recent-files/browser/row-preview.ts#L53)、[`askFor`](/src/recent-files/browser/row-preview.ts#L126)、
  [`subpathHeading`](/src/recent-files/browser/row-preview.ts#L160)。
- [`RecentFilesList`](/src/recent-files/browser/list.ts#L187)：[`render`](/src/recent-files/browser/list.ts#L312)、[`facts`](/src/recent-files/browser/list.ts#L418)、
  [`fileRow`](/src/recent-files/browser/list.ts#L457)、[`headingRow`](/src/recent-files/browser/list.ts#L577)、[`hoverAt`](/src/recent-files/browser/list.ts#L861)、[`onClick`](/src/recent-files/browser/list.ts#L907)、
  [`goTo`](/src/recent-files/browser/list.ts#L1012)。
- 行的身份：[`navGroupKey`](/src/nav/entry.ts#L95)。

## 数据怎么流

**一次重画**（[`body.ts:render()`](/src/recent-files/browser/body.ts#L268)）：

```
重指 listOpts.entries / currentIndex
  → list.render()   ← 整表重建，没有 diff
  → arrowBar.refresh()
```

[`list.render()`](/src/recent-files/browser/list.ts#L312) 内部又分：记下光标所在的**槽位**（所属那一行 + 当它是大纲行时
它印着的那个小节）→ `list.empty()` 整表重建 → 清描述缓存 → `groupByFile` → 钉住的提到顶 →
标出重名 → 每组先画**文件行**、再画它**搜到的小节**各一行 → 按槽位恢复选中。

**悬停预览这条链路**（[`row-preview.ts:hoverRow()`](/src/recent-files/browser/row-preview.ts#L53)）：

```
list.hoverAt → preview.hoverRow → hit ? hit.line : (wantsLine? d.lineIndex : undefined)
   → askFor（可点名的节 → linktext 'note.md#小节'；否则行号；否则什么都不给）
   → workspace.trigger('hover-link')（带 source: NAV_SOURCE_ID、linktext、state.scroll）
   → 等 app 把 popover 回写进 hoverParent.hoverPopover
   → PreviewSettle.tick 发现 → lift + body 的 list.hideTip()
```

**「打开方式」是打开那一刻现读的两个本机开关**（[`open-mode.ts`](/src/recent-files/open-mode.ts#L14)），不随记录走：

- 存在哪：`app.loadLocalStorage` / `app.saveLocalStorage`，键 `position-restore:recent-files-open-mode`。按库隔离、不进 data.json，于是同一本库里的手机和电脑各记各的；换库、换设备看到的是默认值，旧版本或存坏的数据也退回默认。
- 谁写：设置页最后一组（[`settings-page.ts:281`](/src/recent-files/settings-page.ts#L281)）→ [`tab.ts` 的 `LOCAL_OPEN_MODE_KEYS`](/src/settings/tab.ts#L34) → [`RecentFilesOpenModeStore.set`](/src/recent-files/open-mode.ts)。这两个键不在 `PluginSettings` 里，`getControlValue` / `setControlValue` 必须在表里岔出去，别顺手塞回 data.json。
- 谁读：manager 拿的是 `() => plugin.recentFilesOpenMode.value`，每次点击现读，所以改完立刻生效，不用重画面板。
- 判定收口在 [`resolveRecentOpen`](/src/recent-files/open-mode.ts)：显式 `target`（Cmd/Ctrl、中键、右键菜单）一律直通，永不参与去重；`openInNewTab` 关着直通；开着且 `reuseOpen` 开着时，先找主区域里已经显示这篇笔记的标签页，找不到再开新的。`file` / `heading` 行按路径找，`view` 行不按路径去重，交给栈的视图分支。
- manager 的三个入口只转交结果：[`openRecentFile`](/src/position/manager.ts) 命中就 [`focusExistingLeaf`](/src/recent-files/open-mode.ts) 切过去；`openRecentJump` 先改条目的 `leafId` 再推栈；`openRecentView` 只传 `target`。

## 有哪些坑

**重画成本几乎全在 DOM**（0.26ms/行，线性）⇒ 只做「少画几次」「别全量重建」；
**memo / 脏标记 / 合并重画都别做**。仓库里唯一做的「合并」发生在**离开视野**时
（手机让位 `view.ts`、迟到读取 [`body.ts:redrawSoon()`](/src/recent-files/browser/body.ts#L309)），那是延迟，不是去脏。

**点击必须按身份解析**（`list.ts`）**：跳转会让 store 重排，索引立刻失效。
`el.click()` 这种没有 press 的点击**什么都不打开** —— 打不开是能承受的失败，
打开错笔记不能。

**大纲行是搜索的产物，不是记录**（判据与红线见 `00-改前必读.md` §5）：读者敲的词命中了某篇
笔记的**小节标题**时，那一节在笔记那一行**下面**自己画一行（`headingRow`）。它不入库 ——
没有时间、没有 ×、不能钉选 —— 但它是一个完整的行：可点、可预览、可被键盘走到，而点它去的
是那一节（`goTo` 一处收口）。判据是 `listing.ts` 的 `matchedHeadings`（严格全 token 优先，
否则首 token loose，按文档顺序，每篇最多 `OUTLINE_HIT_LIMIT` = 5）。画不下的那些不沉默：
笔记下面再画一条声明，说出还剩几个（`hiddenHits`，`.position-restore-nav-more`）—— 它不带
`role="option"`、不进 `refs`，所以它不是一行。

**hover 的判据是「指针真的动了」**（[`list.ts:hoverAt()`](/src/recent-files/browser/list.ts#L861)）：`pointerover` 在元素「来到」指针下时
也会触发，热键在鼠标停住时弹出的面板会给每一行都报一次到达。面板听到的第一个事件不算移动。

**MRU 顺序靠数组末尾**（`places.ts`）：碰过的笔记移到数组末尾，因为 list 把索引当钟读
（`list.ts`）—— 原地更新会让刚碰过的笔记显得更旧。

**上限按行裁，钉住行豁免**（[`trim`](/src/recent-files/places.ts#L711)）：数字来自 `cap()`，一篇笔记就是一行。
钉住的行不计入上限也不会被淘汰；当前所在的行不被裁掉。钉**也是规则的例外**：⚠️ [`pruneExcluded`](/src/recent-files/places.ts#L515)
的 `kept` 放行 `pinned` 里的 key，一条后来的规则清不掉一个置顶的行 —— 规则管的是列表
**自己**收录的东西，而钉是读者亲手打下的答案。一行被规则排除却仍在列表上，只可能是它还钉着；
取消置顶那一刻它**仍然当场走**、不弹确认（[`unpin`](/src/recent-files/places.ts#L372)）：摘钉后
若该行命中规则，当场 `dropRow`，返回的 `UnpinOutcome` 带回 `reason`（system/folder/image/property）
与原 `place`。读者早忘了自己立过的规则、会把消失读成删除，所以前后各补一条线索：右键菜单先问
[`wouldUnpinDrop`](/src/recent-files/places.ts#L393)，命中时这一项写作「取消置顶并移出列表」并
`setWarning(true)`（`body.ts` 的 `pinItems`）；点下去行照走，[`explainUnpinDrop`](/src/recent-files/browser/body.ts#L653)
弹一条提示念出命中的规则名、挂「撤销」按钮，撤销调幂等的 [`restorePinned`](/src/recent-files/places.ts#L400)
把条目和钉原样放回。`system` 类（.trash、配置目录）不是读者立的规则，提示只说结果、不报名字
（`excludedRuleLabel`）。提示只活 `UNPIN_UNDO_NOTICE_MS` = 8000（`browser/constants.ts`）：比 app
默认 4 秒够读完并点到，又不长驻成第二条工具条。

**图片开关问的是「这个文件是什么」**（[`recordable`](/src/recent-files/places.ts#L225)、[`isImagePath`](/src/recent-files/places.ts#L154)），
而其余几条规则问的都是它在哪儿、写了什么 —— 一张图片在这份列表里除了文件名没有可印的东西
（没有位置、没有标题、没有小节可搜），所以它是读者自己的取舍：出厂关，开着时判据先问 app 的
`viewRegistry.getTypeByExtension`，**只有明确答出 `image` 才排除**（未知后缀朝「照旧收录」落 ——
这条门唯一能做的事是排除，失灵时退回现状），问不到 app 才退回 `IMAGE_EXTENSIONS` 那张表。
它在设置里被拨动时也会走一次 [`pruneExcluded`](/src/recent-files/places.ts#L515)（见 manager 的差分表），但**不为旧数据写迁移**：
已经列在表上的图片行留给上限去挤，置顶的图片行则连挤都不挤（见上面那条豁免）。

**`visit` 记录故意不存位置**（`places.ts`）：否则「点文件浏览器打开」和「点这一行打开」
会给出不同落点。⇒ 一行的行号只有一处来源：**位置数据库**（`reads.ts` 的 `savedPosition`
→ `model.ts` 的 `lineIndex`）。**没有任何 now-line 换算** —— `now-line.ts` 与它的 mtime 闸门 /
live buffer / 磁盘文本三级链已于 2026-10-05 随落点行一起撤掉。

**缓存不记「未命中」**（`reads.ts`）：未解析 ≠ 无标题，记住一次 miss 会熬过整个同步窗口。
**`prime` 是性能闸门**（[`reads.ts:ensureText()`](/src/recent-files/browser/reads.ts#L188)）：一次 hover 可以等一个 await，
五十行的重画不可以。

**`×` 绝对定位、不在流内、且 `stopPropagation`**（[`list.ts:forgetControl()`](/src/recent-files/browser/list.ts#L622)）：否则按它会顺带把行记为 pressed。

**预览是观察器不是等待**（`hover-settle.ts`）：本面板要按 Mod 键，app 可能十秒后才答，
任何有期限的等待都会先回家。只动 `opacity` 不动布局。

**「已打开」只认主区域、当前窗口、真正落脚在文件上的标签页**（[`findRecentOpenLeaf`](/src/position/manager.ts#L170)）：侧栏与悬停预览浮窗用 [`isMainAreaLeaf`](/src/shared/leaf.ts#L8) 判掉；`navigation: false` 的跟读视图（大纲、反向链接）用 [`isFileDestination`](/src/shared/leaf.ts#L230) 判掉。**deferred 的标签页算已打开**，路径从它恢复用的 state 读（[`deferredFilePath`](/src/shared/leaf.ts#L236)），切过去时 `loadIfDeferred` 才真正加载。

**去重大纲行要先改条目自己的 `leafId`**（[`openRecentJump`](/src/position/manager.ts#L113)）：栈打开的落点靠 [`findLeafById`](/src/nav-history/stack.ts#L946)，条目上那个 id 过期就会在别处落。改完再 `travelTo`，而 `travelTo` 推入的是副本，改原对象正好同步。

**切回已开标签页不走 `openFilePlain`**：那条路会给固定页让路（见 `00-改前必读` §3），切回却应该就是切回 —— `setActiveLeaf` + `revealLeaf`，deferred 再 `loadIfDeferred`。

**打开动作可能被别的插件接管**：装了给 `WorkspaceLeaf.prototype.openFile` 打补丁的插件（Open Tab Settings 的「去重标签页」）时，我们新开的标签页会被它并回已经打开的那一个再 `detach`，表现是「标签页闪一下、没新开」。这是对方那一侧的策略，我们不去绕；设置页这一组末尾有一行脚注说明它（[`note()`](/src/settings/page.ts#L40)）。

## 怎么验证它没坏

- `npx vitest run tests/recent-files-browser.test.ts`（纯函数）
- `npx vitest run tests/recent-files-browser-dom` —— 交互，**五个文件**
  （`…-dom` 机制 / `-rows` 行的长相 / `-touch` 触屏 / `-hover` 悬停 / `-pins` 置顶与箭头），
  共用 `tests/support/recent-files-modal-harness.ts` 那个装置；每个文件在模块顶层调一次
  `installHarness()`。常驻面板另有 `recent-files-sidebar.test.ts`（自带装置）。
- `npx vitest run tests/recent-files-browser-styles.test.ts` —— **直接读 `styles.css` 断言**，
  因为 jsdom 从不加载样式表。**改样式必须同步改这个文件。**
- `npx vitest run tests/recent-files-places.test.ts`、`recent-files-sidebar.test.ts`、
  `recent-files-hover-settle.test.ts`
- 手工验：搜一个只出现在某个小节标题里的词 —— 那一节应自己成为一行、挂在它的笔记下面，
  点它应落在那一节（而不是笔记开头）。再搜一个在某篇长笔记里**命中超过 8 个**小节的词：
  那篇笔记下面应多出一条更淡的声明，说出还剩几个，而方向键走不过它。
- `npx vitest run tests/recent-files-open-mode.test.ts tests/manager-recent-open.test.ts` ——
  「打开方式」的存储契约与三个入口的判定。
- 手工验「打开方式」：设置 → 最近文件，最下面一组。开第一行，第二行出现；关第一行，它消失。
  开第一行 + 关第二行，点一篇已经开着的笔记应新开一个；开第一行 + 开第二行，应切回原来那个。
  Cmd/Ctrl 点、中键、右键菜单选「在新标签页中打开」始终新开；大纲行与视图行也照这个判。
