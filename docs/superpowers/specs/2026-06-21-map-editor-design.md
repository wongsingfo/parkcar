# 地图编辑器设计

日期：2026-06-21
状态：设计已确认，待写实施计划

## 目标

1. 允许用户新建地图：设置地图尺寸、放置障碍物（墙/桩桶）、设置车位与车起点。
2. 对现有地图（含 6 个内置关）进行管理：编辑、删除、重置、导入导出。

## 范围与取舍

- 持久化：localStorage 即时保存 + JSON 导出/导入备份，两者都要。
- 管理粒度：所有关卡（含内置）可编辑可删除；内置关删除后可"重置全部"恢复，防永久丢失。
- 可编辑元素：矩形墙、桩桶、车位（终点，含朝向与 allowReverse）、车起点（含朝向）、地图宽高。
- 形态：独立编辑器视图（固定自上而下相机）+ 试玩切换（切到游戏跟随相机）。同一页面内视图切换，不开新页。
- 编辑非法态（起点撞墙、地图缩到元素越界等）不强制阻止，靠试玩时碰撞检测自然反馈。

## 架构：方案 A —— 统一 LevelStore

所有关卡数据走单一来源 `LevelStore`。内置关与自制关统一结构，仅以 `builtin` 字段区分。

### 数据模型

沿用现有 `levels.js` 关卡对象结构，新增两字段：

```js
{
  id: "builtin-0" | "custom-1719000000000",  // 唯一标识
  builtin: true | false,
  name, desc, world: {w,h}, car: {x,y,heading},
  target: {x,y,heading,w,h, allowReverse?, isExit?, tolerance?},
  walls: [{x,y,w,h}], cones?: [{x,y}], hint, tolerance
}
```

- 内置关 id：`"builtin-0".."builtin-5"`，来自 `DEFAULT_LEVELS`（现 `levels.js` 的 `LEVELS`）。
- 自制关 id：`"custom-" + Date.now()`。

### LevelStore API（`js/level_store.js`）

- `LevelStore.init()`：读 `localStorage["parkcar.levels.v1"]`。无则用 `DEFAULT_LEVELS`（补 id/builtin）初始化并写入。localStorage 不可用时降级纯内存模式。
- `LevelStore.all()` → 关卡数组（实时）。
- `LevelStore.get(id)` → 单关。
- `LevelStore.save(level)` → 新增或更新（按 id），写 localStorage。
- `LevelStore.remove(id)` → 从列表移除（内置关也直接移除，靠 reset 恢复）。
- `LevelStore.reset()` → 清 localStorage，用 `DEFAULT_LEVELS` 重新初始化。
- `LevelStore.exportJSON()` → 整个列表 JSON 字符串。
- `LevelStore.importJSON(str)` → 校验后替换整个列表；校验失败抛 Error，不改现有数据。

### 校验规则（importJSON）

- 顶层是数组，每项有 `name`(string)、`world`({w,h>0})、`car`({x,y,heading})、`target`({x,y,heading,w,h})、`walls`(数组)。
- 数值字段为有限数字。
- 任一不满足 → 抛 `Error("<原因>")`。

## 编辑器界面

### 布局

- 顶栏：游戏标题 + "编辑地图"/"返回游戏"切换按钮。
- 编辑器视图 `#editor`：左侧工具栏面板 + 右侧编辑画布 + 底部 hint 栏。默认隐藏。
- 游戏视图 `#app`：现有布局不变。

### 工具栏

- **关卡选择**：下拉框选当前编辑关 + "新建""复制""删除""重置全部"按钮。
- **工具模式**：选择 / 放墙 / 放桩桶 / 设车位 / 设车起点 / 设地图尺寸（单选）。
- **属性区**：选中元素后显示可编辑数值（墙 x/y/w/h、桩桶 x/y、车位 x/y/heading/allowReverse、车起点 x/y/heading、地图 w/h）。
- **操作**：保存 / 试玩 / 导出 JSON / 导入 JSON（文件选择）。

### 画布交互

- 固定自上而下相机：世界完整可见，自动缩放适配画布；1m = N px（N 由地图尺寸算出）。
- 鼠标坐标实时显示（"x: 12.3, y: 5.1"）。
- 网格吸附：0.5m 网格，可开关。
- 放墙：按下拖拽出矩形 → 松开生成 `{x,y,w,h}`（世界坐标）。
- 放桩桶：单击放置。
- 设车位/车起点：单击移动位置；朝向用属性区输入或选中后滚轮旋转。
- 选择模式：点选元素 → 拖动移动 → Delete 键或按钮删除。
- 选中元素高亮、放置时显示预览。

### 试玩切换

点"试玩"→ 保存当前编辑 → 切到游戏视图 → `game.js` 加载该关。点"返回游戏/编辑"切回。编辑进度已存 localStorage，不丢。游戏视图的关卡列表 = `LevelStore.all()`，自制关也在内可选可玩。

## 模块划分

新增：
- `js/level_store.js` — 数据层，全局 `LevelStore`。
- `js/editor.js` — 编辑器控制器，全局 `Editor`（enter/exit + 工具状态机 + 事件 + 增删改 + 属性绑定 + 保存/试玩/导入导出）。
- `js/editor_render.js` — 编辑器专用渲染（固定相机 + 选中高亮 + 放置预览 + 坐标网格），复用 `render.js` 的世界坐标绘制函数。

改动：
- `index.html` — 脚本加载顺序：`vec→car→levels→reeds_shepp→level_store→ai→render→editor_render→editor→game`；加 `#editor` DOM 骨架与顶栏切换按钮。
- `js/levels.js` — `LEVELS` 改名 `DEFAULT_LEVELS`，每关补 `id`/`builtin`。
- `js/game.js` — 启动 `LEVELS = LevelStore.all()`；`loadLevel` 用 `LevelStore.get(id)` 实时数据；顶栏按钮接 `Editor.enter()`。
- `test/*.js` — 读 `DEFAULT_LEVELS`（测默认几何，不被用户编辑污染）。
- `style.css` — 追加编辑器工具栏/属性区/视图切换样式。

### 接口边界

- `Editor` 只经 `LevelStore` 读写数据，不碰 `game.js` 运行态。
- `game.js` 只经 `LevelStore.all()`/`get(id)` 读数据。
- 视图用 `App.mode`（"play"/"edit"）控制显隐与事件接收；游戏循环与编辑器循环互斥。

## 错误处理

- 导入 JSON 校验失败 → hint 栏提示"导入失败：<原因>"，不覆盖现有数据。
- localStorage 不可用/满 → 纯内存模式 + hint 提示"本地存储不可用，改动不会保存"。
- 属性区非法输入（负数/非数字）→ clamp 到合理范围。
- 空关卡列表 → 游戏列表显示"无关卡，去编辑器创建"，不崩。
- 编辑非法态（起点撞墙等）不阻止，试玩碰撞自然反馈。

## 测试

- 现有 `test/rs.js`、`test/plan.js`、`test/ai-all.js` 改读 `DEFAULT_LEVELS`，保持 6/6 全绿（验证重构无回归）。
- 新增 `test/level_store.js`（headless）：init/save/remove/reset/export/import/校验，含坏 JSON 抛错且不改数据、reset 恢复内置关、save 后 all() 可读。
- 编辑器 DOM 交互不做专门测试，靠数据层测试 + 浏览器手动验证。

## 验证

- 改动后跑 `test/level_store.js` + 三现有测试确认无回归。
- 浏览器手动：新建地图→放墙→试玩→AI 跑→返回编辑→导出→清 localStorage→导入→恢复。
