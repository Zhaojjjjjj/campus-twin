# 园区数字孪生平台（Campus Digital Twin）

基于 **Vite + TypeScript + Three.js** 的 1:1 米制园区数字孪生演示：
园区 → 楼栋 → 楼层 → 设备 四级钻取，支持设备点击详情、动效演示、
模拟实时数据与消防演练联动，并预留 WebSocket / REST 实时数据接入接口。

![tech](https://img.shields.io/badge/three.js-r170-blue) ![tech](https://img.shields.io/badge/vite-6-blueviolet) ![tech](https://img.shields.io/badge/typescript-5-blue)

## 功能一览

- **园区总览**：草地/道路/停车场/行道树/路灯/围栏，楼栋外观幕墙（夜间窗灯发光）
- **进入楼栋**：单击/双击楼栋或左侧列表，相机飞行聚焦
- **楼层爆炸图**：楼栋模式下拉开各层查看（快捷键 `E`）
- **进入楼层（单层剖面）**：隐藏吊顶俯瞰整层布局，房间名/工位/隔墙/幕墙一览
- **可点击设备**（悬停提示 + 详情面板 + 动画）：
  - 工位（使用状态、显示器亮灭、椅子推拉）
  - 照明灯（开/关，实例化灯具逐盏变色）
  - 门（开合动画）、消火栓（柜门开合）
  - 灭火器（喷射粒子演示）、烟感（自检 + 红灯报警）
  - 手报/疏散指示（演练模式闪烁）
  - 监控摄像头（360° 巡航动画）
  - 电梯（8 个楼层按钮召唤，轿厢真实升降、厅门/轿门联动）
  - 环境传感器（温度/湿度/CO₂ 实时指标，随机离线事件）
- **昼夜循环**：顶部时间滑块 0–24h，太阳角度/天色/窗灯/路灯联动
- **消防演练**：一键触发全楼报警联动（疏散指示/声光报警闪烁 + 电梯立即返回 1 层），15s 自动复位
- **事件流 / 资产统计**：左下实时事件滚动、左侧资产总览（含告警计数）
- **模拟数据源**：按秒驱动 2800+ 资产状态变化（当前共 2895 个资产）

## 快速开始

```bash
npm install
npm run dev      # http://localhost:5173
npm run build    # 产物在 dist/
npm run preview  # 本地预览 dist
```

> 环境要求 Node ≥ 18。若本机使用 asdf 且未设置 nodejs 版本，请先
> `asdf set nodejs <version>` 或将 `/usr/local/bin` 加入 PATH。

## 操作说明

| 操作 | 效果 |
| --- | --- |
| 左键拖动 / 滚轮 | 旋转 / 缩放 |
| 单击楼栋 | 进入楼栋 |
| 双击楼栋 | 进入楼栋 |
| 单击设备 | 详情面板 + 相机聚焦 |
| 楼层坞（1F~NF） | 进入对应楼层 |
| `Esc` | 返回上一级（楼层→楼栋→园区） |
| `E` | 楼栋模式下切换爆炸视图 |

## 项目结构

```
src/
├── config/campus.ts      # ★ 园区/楼栋米制配置（替换成真实 CAD/BIM 数据的入口）
├── core/
│   ├── engine.ts         # 渲染器/相机/光照/昼夜循环/相机飞行
│   ├── interact.ts       # 射线拾取（悬停/单击/双击，支持 InstancedMesh）
│   ├── tween.ts          # 极简补间动画
│   └── rng.ts            # 种子随机（布局稳定可复现）
├── world/
│   ├── campus.ts         # 园区环境（地面/道路/树/灯/车）
│   ├── building.ts       # 楼栋外壳/楼层装配/爆炸/电梯轿厢系统
│   ├── floor.ts          # ★ 楼层生成器（房间/工位/灯/消防/机柜/传感器）
│   ├── props.ts          # 共享材质 + 设备工厂（PropHandle: applyState/tick/demo）
│   └── labels.ts         # Canvas 文字精灵
├── data/
│   ├── types.ts          # 资产/状态/命令/事件 数据模型
│   ├── store.ts          # 中央状态仓（资产注册/订阅/命令下发）
│   ├── mockSource.ts     # 模拟数据源（电梯状态机/占用/传感漂移/告警）
│   └── remoteSource.ts   # WebSocket / REST 适配器（预留）
├── ui/
│   ├── hud.ts            # 顶栏/楼栋列表/楼层坞/面包屑/事件流
│   └── detail.ts         # 资产详情面板
└── main.ts               # 装配与视图状态机（campus/building/floor）
```

## 一比一还原：改这里

所有尺寸集中在 [src/config/campus.ts](src/config/campus.ts)，
单位为**米**：`x/z` 楼栋中心坐标、`w/d` 占地、`floors/floorH` 层数层高、
`kind` 决定楼层户型模板（`office` 开放办公 / `datacenter` 机房 /
`lab` 实验室 / `hall` 报告厅）。接入真实园区时，把该文件替换为
CAD/BIM 导出的同结构 JSON 即可，楼层内部会按尺寸自动生成。

## 实时数据接入

在 [src/config/campus.ts](src/config/campus.ts) 中修改 `DATA_SOURCE`：

```ts
export const DATA_SOURCE: DataSrcCfg = {
  mode: 'ws',                 // 'mock' | 'ws' | 'rest'
  wsUrl: 'ws://iot.local/twin',
  // restUrl: 'http://iot.local/api/twin', restPollMs: 3000
};
```

**WebSocket 协议**（服务端 → 客户端，即 `TwinEvent` JSON）：

```jsonc
{ "kind": "state", "id": "A-F3-L12", "state": { "on": false } }
{ "kind": "elevator", "tel": { "id": "A-EL1", "y": 15.5, "floor": 5,
                               "door": 1, "status": "doors", "targetFloor": 5, "loadPct": 30 } }
{ "kind": "alarm", "on": true }
{ "kind": "log", "text": "任意事件文案" }
```

**客户端 → 服务端**（`TwinCommand` JSON）：`{"type":"light.toggle","id":"A-F3-L12"}`
等，类型见 [src/data/types.ts](src/data/types.ts)。

**REST 模式**：`GET {restUrl}/snapshot` 返回
`{"states": {"<资产ID>": {...AssetState}}}`，命令走 `POST {restUrl}/command`。

资产 ID 规则：`{楼栋}-F{层}-{类型}{序号}`（如 `A-F3-D012` 工位、`A-F3-L5` 灯）、
电梯为 `{楼栋}-EL{序号}`。世界构建时全量注册进 `store`，
任何来源的状态更新都会自动驱动 3D 与 UI。

## 常用命令

```bash
npx tsc --noEmit   # 类型检查
npm run build      # tsc + vite build
```

## 路线图（后续可扩展）

- [ ] GLB/FBX BIM 模型加载替代程序化外观
- [ ] 人流/停车热力图、路径疏散模拟
- [ ] 楼宇自控（BA）系统对接、能耗看板
- [ ] 多楼层剖面同时对比、AR 移动端查看
