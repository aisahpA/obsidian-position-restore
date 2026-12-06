# 06 装配、设置与边角

## 这段是干什么的

谁把前面五篇的零件装起来、设置项怎么落到存储里、以及那些不进主链路但仍要有人管的小功能。

| 文件 | 职责 |
|---|---|
| `main.ts` | 插件入口，装配顺序、命令、两个轮询、落盘时机 |
| `position/manager.ts` | 组合根 / 门面：`main.ts` 只跟它说话 |
| `position/state.ts` | 跨阶段协调状态的**唯一所有者** |
| `settings/tab.ts`、`page.ts`、`pickers.ts` | 设置页的装配、公共设施、四个小弹窗 |
| `i18n/index.ts` + `locales/` | 文案：zh 与 en 两份，**key 相同** |
| `position/hover/explorer-preview.ts` | 文件列表悬停预览的开场位置 |
| `position/edges.ts` | 到顶部 / 到底部 |
| `shared/` | 谁都能用的小工具：leaf 判定、等待原语、frontmatter 规则、标题扫描、提示 |

## 入口在哪

- [`onload`](/src/main.ts#L16)。**装配顺序有讲究**，见下。
- [`PositionManager`](/src/position/manager.ts#L38)—— 门面。安装期三个 `install*`，运行期
  `sampleActiveView`、`navigateBack/Forward`、`goToEdge`、`applyChangedSettings` 等。
- [`PositionState`](/src/position/state.ts#L16)—— 所有跨阶段状态都挂在它上面。

## 数据怎么流：装配顺序（[`main.ts:onload()`](/src/main.ts#L16) 起）

```
1. loadSettings()         ← Object.assign 合并进既有对象，对象身份不能换（见下）
2. new CursorPositionDatabase / new PositionManager
3. await database.readDb()
4. addSettingTab(...)
5. registerView(RECENT_FILES_VIEW_TYPE, ...)     ← 最近文件面板
6. registerHoverLinkSource(NAV_SOURCE_ID, ...)   ← 面板在 app 预览系统里的 id
7. manager.installPatches / installExplorerPreview / installBackgroundSettle
8. registerCommands()     ← 6 条命令 + ribbon
9. registerWorkspaceEvents()
10. 两个轮询：位置 100ms / 视图 state 1000ms
11. registerDbFlush()     ← 每 5 秒：先 mergeExternalChanges 再 storePositionData
12. onLayoutReady 里延后两件事：prunePositions / sweepMissingHistory
13. restoreEphemeralState()（最后一次，同步）

切后台不再单独写盘：挂起那一瞬是移动端 WebView 最可能被冻住的时刻，主动在此时写整份
文件，只会让「写到一半被冻住」变成常态。丢的是最后一次 5 秒心跳之后的滚动（桌面上还有
`quit` 兜底，实际接近零）。
```

**设置对象身份不能换**（[`main.ts:loadSettings()`](/src/main.ts#L49)）：`PositionManager` 与 `NavPlaces` 在构造时就抓住这个
引用并实时读它，所以只能用 `Object.assign` 就地合并。

**两个 store 的接线在这里**（[`manager.ts:65`](/src/position/manager.ts#L65) 起）：

```
funnel.subscribe(stack)                                  ← 栈自己实现 NavFunnelSink
funnel.subscribe({onVisit→places.remember,
                  onLanded→places.settle,
                  onHere→places.markCurrent})            ← 端口翻译
places.attach({openFile→stack.openFilePlain,
               openJump→stack.travelTo,
               openView→stack.openViewPlace})            ← 地点列表借用栈的开路管道
```

这就是它们**互不 import** 却能协同的原因。

## 有哪些坑

**设置写入只有一条路径**（[`setControlValue()`](/src/settings/tab.ts#L49)）：浅拷贝快照 → 就地写字段 →
`manager.applyChangedSettings(before)`（按 diff 决定后果）→ 命中 `BROWSER_PREF_KEYS`
就请求面板重画 → `saveSettings()` → 命中 `PAGE_SHAPE_KEYS` 就整页重绘。
外部改写 `data.json`（[`main.ts:onExternalSettingsChange()`](/src/main.ts#L76)）走**同一张表**。

`BROWSER_PREF_KEYS` 装的是「已经站在屏幕上的面板据以绘制的偏好」（四个 recentFiles* 键）——
它们不产生派生状态，但旁边已经画好的面板得被要求重画一次。

**`NAV_SOURCE_ID` 必须等于面板 view 的 type**（[`constants.ts:6`](/src/recent-files/browser/constants.ts#L6)）。
**`RECENT_FILES_VIEW_TYPE` 改字符串会让已保存的侧栏变孤儿**（[`RECENT_FILES_VIEW_TYPE`](/src/recent-files/browser/view.ts#L28)）—— 它是持久 id。

**`dismissOnMobile` 必须按形状检查**（[`dismissOnMobile()`](/src/recent-files/browser/view.ts#L200)）：`instanceof` 对只在 typings 里存在的
名字会抛异常。

**设置页里的弹窗只用原生 DOM，不用 `Setting`/`TextComponent`**（[`db-path-modal.ts:20`](/src/position/ui/db-path-modal.ts#L20)）：
它们是 thenable，在声明式设置页里开弹窗会卡死整个 app。输入框要关掉首字母大写与自动更正
（[`db-path-modal.ts:56`](/src/position/ui/db-path-modal.ts#L56)，vault 路径大小写敏感）。

**悬停预览必须是补丁而不是监听器**（[`explorer-preview.ts:47`](/src/position/hover/explorer-preview.ts#L47)）：core 自己也是
`hover-link` 的监听器，会先把 payload 拷走 —— 之后再改就没人收到了。它用的是记录的
**文件位置**而不是今天重算的行号（[`explorer-preview.ts:25`](/src/position/hover/explorer-preview.ts#L25)）：这一次是同步调用，等不了异步读取。

**到顶部 / 到底部要「保持」**（[`holdEdge()`](/src/position/edges.ts#L69)）：阅读渲染器会把它移动前捕获的 scroll 在下一个
渲染 pass 重贴，表现为「闪回顶部再滑回来」，所以要 `holdEdge`（最多 2 次、400ms）。
**移动后不许直接写 `scrollTop`**，必须走 `setEphemeralState({scroll})` 这扇门。
底部要扣掉反向链接面板与手机底部浮层。

**同一个命令也作用在第三方视图上**（youtnote 这类插件把正文画在自己的视图里）：目标由
[`viewInUse`](/src/shared/leaf.ts#L41) 答出（活动视图在侧栏里才退回主区最近用过的那个），
markdown 走上面那条老路；别的视图走 [`goToViewEdge`](/src/position/manager.ts#L286)：
用 [`scrollContainerIn`](/src/shared/wait.ts#L219) 找真正在滚的元素、只滚、不记步、不 hold。
光标只有在 [`editorForView`](/src/shared/leaf.ts#L90) 能证明「这个编辑器属于这个视图」时才动
（`workspace.activeEditor` 那条通道），证不出来就只滚。

**退出时不许往 `Tasks` 上挂东西**（`main.ts` 的 quit）：core 在退出广播里等 Tasks 上的每一项，
而挂上去就会让 app 的收尾走进慢路径 —— 实测挂一个已 resolve 的空 promise 也卡「Saving…」
3～4 秒，与写入本身无关。所以退出时是发后不管的一次 `storePositionData()`，丢掉上次周期
落盘以来的位置（用户已确认可接受）。三个 localStorage store 是同步写，早于文件写完成，
退出被掐断也保得住 per-tab 快照。`storePositionData()` 仍整包 try/catch：5 秒周期落盘没人
await 它。

## 怎么验证它没坏

- `npx vitest run tests/position-manager-persist.test.ts`、`view-state-poll.test.ts`
- `npx vitest run tests/note-edges.test.ts`、`explorer-preview-focus.test.ts`
- `npx vitest run tests/settings-hotkeys-row.test.ts`（设置页那行「热键」）
- 手工验：改一个 `recentFiles*` 设置（如路径显示方式），**已经打开**的面板应当立刻变；
  改「排除文件夹」，则只有重开笔记后才生效（这是 diff 表决定的）。
- 手工验退出：滚到长笔记中间 → 立刻退出 app → 重开，位置应在（多数时候是 5 秒周期那次落盘写的；退出时那次写盘发后不管，赶不上也能接受），并且「Saving…」不再卡住。
