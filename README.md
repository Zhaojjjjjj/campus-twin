# 智谷科创园 · 建筑沙盘工作台

基于 **Vite + TypeScript + Three.js** 的可运行园区数字孪生演示。
园区、楼栋、楼层与设备均为真实三维对象，可旋转、进入、选择并驱动状态动画，不使用静态图片冒充模型。

> 当前模型按米制参数生成，数据源默认为模拟数据。尚未接入真实测绘 / BIM 模型或生产 IoT 后端，不代表已经完成真实园区的一比一还原。

## 新版视觉

- **建筑沙盘**：暖白石材、灰绿玻璃、金属与铜色细部，取代重复的横向条纹外壳。
- **四栋差异化建筑**：A 研发楼的框架与屋顶花园、B 数据中心的格栅与机组、C 综合楼的露台与凉棚、D 会议中心的折板屋顶与入口柱廊。
- **成体系景观**：模型基座、外环车道、建筑前场、中央步道、广场、水景、树阵、停车区与灯具。
- **清爽工作台**：暖白 / 深绿界面，独立三维视口、空间导航、屏幕空间楼栋标签、面包屑、设备档案和楼层选择。
- **可读的昼夜状态**：部分窗格与灯头发光，夜景标题切换为浅色，不让正常操作控件整体闪烁。
- **窄屏可操作**：导航抽屉、横向楼层选择、可滚动详情，按实际画布比例取景。
- **20 层独立室内方案**：98 个房间、18 类功能空间，按楼层用途配置办公、展陈、实验、机房、培训与报告厅，而非同一布局换色。
- **实体产品细节**：桌面与金属支撑分材质，办公椅含五爪双轮脚架、气杆与网背；会议椅、沙发、实验台、抽屉柜、机柜和消防柜均有对应构造。

## 功能

### 空间浏览

- 园区总览：点击三维楼栋、楼栋标签或左侧建筑列表进入楼栋。
- 楼栋视图：点击“进入室内”进入 1F，也可直接选择任意楼层；再次点击当前楼栋模型、标签或侧栏同样进入 1F。保留楼层展开 / 收合（快捷键 `E`）。
- 楼层剖面：隐藏吊顶、降低剖面墙高，查看房间、桌椅、会议桌、沙发、实验台和消防设备。
- 视角工具：透视、俯视、重置、放大与缩小；鼠标拖动与滚轮仍可直接操作。

### 设备交互

单击设备查看档案、状态与操作，双击设备可聚焦：

| 类型 | 交互 |
| --- | --- |
| 工位 | 使用状态、显示器状态 |
| 照明灯 | 开关与三维灯具状态同步 |
| 房间门 | 开合动画 |
| 消火栓 | 柜门开合 |
| 灭火器 | 喷射粒子演示 |
| 烟感 | 自检与报警状态 |
| 摄像头 | 巡航动画 |
| 电梯 | 楼层召唤、轿厢移动与门状态联动 |
| 环境传感器 | 温度、湿度、CO₂ 指标 |

设备详情固定保留标题、关闭和操作区，状态 / 参数 / 档案在中间独立滚动。来源、更新时间及温湿度 / CO₂ / 电梯参数单位随实际状态显示；档案展开、阅读位置和键盘焦点在状态更新后保留，切换设备后重置。手机端收紧楼层栏，电梯调用后仍保留参数阅读区；超长名称最多显示两行，完整名称可在档案中查看。

未同步、离线或未绑定数据源时停用操作并说明原因。普通调用回执与错误提示使用不同样式和播报语义；“已调用”仅表示已调用现有命令处理函数，不代表生产设备执行成功。关闭详情或按 `Esc` 可返回空间浏览。

当前按实际模型注册 **2,117 个交互资产 ID**：164 工位、1,042 灯具、607 消防设备、138 门、8 电梯、60 摄像头、98 环境传感器。消防设备包括 367 烟感，以及消火栓、报警按钮、灭火器、疏散指示各 60 件。

另有 **143 个服务器机柜、98 个房间、1,107 条陈设占位记录**。机柜不计为交互资产；占位记录包含地毯、标线等非阻挡元素，也不等于单件产品或设备数量。旧版演示稿的 2,895 数值保留为历史版本，不代表当前模型。

### 数据与演练

- 模拟数据按秒更新设备状态，事件流与资产告警数来自实际 store。
- 消防演练切换设备报警态与电梯回首层逻辑，可手动结束，模拟演练 15 秒自动复位。
- WebSocket / REST 适配器和原有资产协议保留。真实接入需要另行配置服务端与权限，当前不包含生产设备控制后端。

## 启动

需要 Node.js 18+，推荐 Node.js 22 与支持 WebGL 的现代浏览器。

```bash
npm ci
npm run dev       # http://localhost:5173
npm run build     # TypeScript 检查 + Vite 生产构建
npm run preview   # 预览 dist
```

本机若被 asdf 的 Node shim 拦截，可临时使用已有的系统 Node，不需要修改全局配置：

```bash
PATH=/usr/local/bin:$PATH npm run dev
```

## 浏览器回归检查

```bash
npm test
```

测试默认使用本机 Chrome，当前园区 **58 项检查**覆盖：四栋建筑真实点击与重复进入、手机触摸入口、正常相机动画与双击、20 层独立布局和取景、98 个房间的占地 / 门口 / 通道、家具实体与材质合批、工位椅轮 / 网背 / 穿线孔、机柜构造、逐层灯具拾取和门动画、电梯轿厢与厅门联动、消火栓开门后的真实空腔，以及昼夜、消防演练和远景深度精度。其中详情专项 13 项覆盖实际拾取、控制、数据单位、异常状态、阅读 / 焦点保留、超长名称及手机尺寸回归。仓库另有 Tidewalk 演示测试，不计入园区检查数。

完整回归可运行 `npx playwright test --timeout=45000 --reporter=line`；详情专项为 `npx playwright test tests/asset-detail.spec.ts --timeout=45000`。仅在需要软件渲染时设置 `TWIN_SOFTWARE_RENDERER=1`；该模式可能明显较慢。

园区回归使用显式文件列表，避免收集其他演示的测试文件：

```bash
npx playwright test \
  tests/asset-detail.spec.ts tests/building-entry.spec.ts \
  tests/furniture-products.spec.ts tests/geometry.spec.ts \
  tests/interior-furniture.spec.ts tests/interior-interactions.spec.ts \
  tests/interior-plan.spec.ts tests/interiors.spec.ts tests/redesign.spec.ts \
  tests/scene-polish.spec.ts tests/workstation-products.spec.ts \
  --timeout=45000 --reporter=line
```

测试截图和中间产物写入 `PI_SCRATCH_DIR`；没有该环境变量时使用系统临时目录，不污染源码目录。

## 参数化模型入口

`src/config/campus.ts` 定义园区规模及楼栋的中心坐标、宽深、层数和层高。
单位为米，现有楼栋尺寸保持不变。设备继续使用兼容的楼栋 / 楼层 ID 规则，如 `A-F3-L1` 和 `A-EL1`；设备数量由实际生成的室内模型决定。

- `src/world/facade.ts`：外立面和屋顶特征。
- `src/world/campus.ts`：园区景观。
- `src/world/interior-plan.ts`：20 层功能方案、房间、门口与通道预留。
- `src/world/interior-architecture.ts`：楼层建筑构造、楼梯、卫生间和电梯厅门。
- `src/world/interior-furniture.ts`、`furniture-geometry.ts`：功能家具、产品细部和共享弧面几何。
- `src/world/floor.ts`：楼层装配、实例化工位 / 机柜和设备注册。
- `src/core/engine.ts`：相机、环境反射、光照和真实视口尺寸。
- `src/ui/`：工作台、设备详情与图标。

填入真实尺寸只能调整参数化体量。精确还原实际房间、装修或 BIM 构件，需要提供真实图纸 / 模型并实现相应导入与映射，不能只替换楼栋配置就完成完整还原。

## 实时数据接入

修改 `src/config/campus.ts` 中的 `DATA_SOURCE`：

```ts
export const DATA_SOURCE: DataSrcCfg = {
  mode: 'ws',
  wsUrl: 'ws://iot.local/twin'
};
```

WebSocket 服务端推送示例：

```jsonc
{ "kind": "state", "id": "A-F3-L12", "state": { "on": false } }
{ "kind": "alarm", "on": true }
{ "kind": "log", "text": "设备事件" }
{ "kind": "elevator", "tel": {
  "id": "A-EL1", "y": 15.5, "floor": 5,
  "door": 1, "status": "doors", "targetFloor": 5, "loadPct": 30
} }
```

客户端指令沿用 `TwinCommand`，如 `{"type":"light.toggle","id":"A-F3-L12"}`。
REST 模式使用 `GET {restUrl}/snapshot` 获取 `states`，命令经 `POST {restUrl}/command` 发送。
资产 ID 示例：`A-F3-D012` 工位、`A-F3-L5` 照明、`A-EL1` 电梯。

## 设计约束

`PRODUCT.md` 记录用户与产品边界，`DESIGN.md` 记录新版视觉语言。
实施计划位于 `docs/plans/2026-11-18-campus-redesign.md`。
室内与入口验证记录见 `docs/qa/2026-11-27-interiors-products-entry.md`，设备详情验证见 `docs/qa/2026-12-03-asset-inspector.md`。历史演示稿位于 `presentation/`，本轮未替换其截图或统计。
