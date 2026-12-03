# 产品事实核对

对象是当前工作区内的私有演示项目，存在性与能力以源码、README及实际运行页面核验，不依赖对外发布信息。不存在可用于核实该私有项目的公开产品发布页；本文件不推断公开发布状态或企业客户采用情况。

| 事实 | 依据 | 宣讲口径 |
| --- | --- | --- |
| 可运行WebGL园区 | 当前http://localhost:4173预览、src/main.ts与src/core/engine.ts | 可运行三维演示，不是静态图片 |
| 4栋、20层、4.32公顷 | src/config/campus.ts：240×180米，8+4+6+2层 | 示范园区规模，不代表实测园区 |
| 2,895个资产 | README、运行store注册表；采集结果见assets/capture-meta.json | 示例资产记录 |
| 照明/门/消防/摄像头/传感器/电梯交互 | src/ui/detail.ts、src/data/types.ts、src/world/props.ts | 点击档案、模拟状态与动画 |
| 楼层展开与单层剖面 | src/world/building.ts、src/world/floor.ts | 已实现演示 |
| 昼夜与视角操作 | src/core/engine.ts、src/ui/hud.ts | 已实现演示 |
| 消防演练 | src/data/mockSource.ts | 本地模拟联动，非真实消防控制 |
| WebSocket/REST数据适配 | src/data/remoteSource.ts | 适配器已预留，生产接入尚未配置 |
| 11项浏览器检查 | tests/redesign.spec.ts、前一轮实际验证结果 | 已建立回归检查；不称本次重新执行应用测试 |
| 真实BIM、测绘和IoT后端 | PRODUCT.md、README | 尚未接入，下一阶段工作 |

不使用任何未经测量的性能保证、收益百分比、上线日期或客户案例。路线图均标记为建议，不承诺工期。
