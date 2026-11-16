# 园区数字孪生平台 · 设计文档

日期：2026-07-31 · 状态：已实现（v0.1）

## 目标

构建一个一比一（米制）的园区 3D 数字孪生：可从园区俯瞰逐级进入楼栋、
楼层，查看电梯、工位、房间、灯具、消防设备等小物件；单击任意物件
弹出详情并可触发演示动画；数据层可从模拟源无缝切换到实时 IoT 接入。

## 关键决策

| 决策 | 选择 | 理由 |
| --- | --- | --- |
| 数据来源 | 程序化生成（配置驱动） | 暂无真实 CAD/BIM；配置文件结构与 BIM 导出 JSON 对齐，后续可平替 |
| 技术栈 | Vite + TS + 原生 Three.js | 依赖最少、大场景性能可控、无框架绑定 |
| 单位 | 1 unit = 1 m | 保证“一比一”语义，相机参数可直接用真实视高 |
| 数据架构 | 中央 TwinStore + TwinSource 事件流 | 3D 与 UI 只订阅状态；mock/ws/rest 三个数据源同构，切换零改动 |
| 资产粒度 | 设备级注册（2895 个） | 工位/灯/烟感走 InstancedMesh，其余独立小网格；单楼层可见时才 update |
| 楼层视图 | 隐藏吊顶的单层剖面 | 比进入内部漫游更符合“孪生管理”场景，实现简单效果直观 |

## 架构

```
TwinSource(mock/ws/rest) ──TwinEvent──▶ TwinStore ──订阅──▶ 3D 世界(PropHandle.applyState/tick)
        ▲                                     │                        ▲
        └──────── TwinCommand ◀── UI(HUD/详情面板) ◀── 拾取(interact) ──┘
```

- **世界层**：`campus`(环境) + `building`(外壳/楼层装配/电梯轿厢) + `floor`(房间/设备生成) + `props`(设备工厂)。
- **视图状态机**（main.ts）：`campus → building → floor` 三级，Esc 逐级返回；相机 flyTo 补间。
- **性能**：静态家具 GeoMerger 合并、工位/灯/烟感/机柜实例化、仅可见楼层参与 tick、单方向光阴影。

## 数据模型

- `AssetInfo`：静态档案（id/type/楼栋/楼层/房间/meta）
- `AssetState`：实时态（status/on/open/occupied/metrics/ts）
- `TwinCommand`：UI → 源（开关灯、开门、电梯召唤、自检、演练…）
- `TwinEvent`：源 → store（state / elevator / alarm / log）
- 电梯单独走 `ElevatorTelemetry`（世界坐标 y + 门开度 0~1），轿厢逐帧插值。

## 已验证

- `tsc --noEmit` 0 错误；`vite build` 通过（564KB / gzip 148KB）
- 内置浏览器实测：60–75 FPS、0 控制台错误
- 交互链路：进楼栋 → 进 3F → 灯开关（状态翻转）→ 电梯召唤（5F 到站开门）
  → 消防演练（横幅 + 电梯回 1 层 + 设备闪烁）→ 自动复位
- 画面：园区总览 / 单层剖面 / 夜景窗灯 三张截图核对

## 已知取舍

- 电梯厅门在非当前楼层不可见（楼层隐藏），轿厢在楼层模式下仅本层附近显示
- 家具为参数化简模，重点放在“可交互的设备资产”而非装修效果
- 消防演练为本地演示逻辑；真实接入时由服务端下发 `alarm` 事件
