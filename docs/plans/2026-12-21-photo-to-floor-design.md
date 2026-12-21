# 拍照生成本层（Photo-to-Floor）设计方案

## 目标
允许用户在进入园区任意楼层后，拍摄或上传 **1~4 张真实室内现场照片**，自动识别房间功能类型、建筑材质色调与空间布局，生成可微调的 `FloorProgram`，并实时重建当前楼层的 3D 模型与资产索引，支持本地持久化与一键还原默认布局。

## 架构与数据流

```text
1~4 张室内实景照
   ├─▶ [优先] 多模态视觉 API（OpenAI 兼容 / Gemini）──▶ 严格 Schema 校验 ──┐
   └─▶ [默认/降级] 本地离屏 Canvas 像素特征 + 色卡聚类 ─────────────────────┼─▶ PhotoFloorDraft
                                                                             ▼
                                                     确认与微调抽屉（色卡 / 房间类型 / 名称 / 权重）
                                                                             ▼
                            setFloorProgram() → building.rebuildFloor() → store.unregisterFloor + register
                                                                             ▼
                                           localStorage 轻量 JSON 持久化 & Campus IR 导出 / 一键还原默认
```

## 关键模块
1. `src/world/photo-floor.ts`：图片压缩与 RGBA 像素统计、沙盘调色板约束、18 类 `RoomKind` 启发式推断、多模态视觉 API 适配器（OpenAI 兼容 + Gemini）与 `localStorage` 持久化。
2. `src/world/interior-plan.ts`：保留出厂 `DEFAULT_FLOOR_PROGRAMS` 快照，提供 `setFloorProgram`、`resetFloorProgram`、`isCustomFloorProgram`。
3. `src/data/store.ts` & `src/data/mockSource.ts`：提供 `store.unregisterFloor(buildingId, floorIdx)` 原子注销单层旧资产与索引，并支持 `mockSource.syncAssets()` 自动为新生成的楼层资产初始化状态。
4. `src/world/building.ts`：新增 `rebuildFloor(floorIdx)` 安全替换该层 3D 室内子树与 `FloorManifest`，同步热力图、房间标签与电梯厅门。
5. `src/ui/photoFloor.ts` & `src/ui/hud.ts` & `src/main.ts`：在楼层视图提供「拍照生成」入口，支持拍照/多图上传、识别来源标注、5 色色卡调整、房间增删改、应用重建、导出 IR JSON 与一键还原默认。

## 物理与体验边界
- 单张实景照片无法还原墙后不可见空间，本地离线模式明确标示「本地启发式推断 · 可按实景微调」，多图模式下每张照片对应一个核心房间并补齐走廊两侧布局。
- `localStorage` 仅存轻量 `FloorProgram` JSON（不存图片），防止配额溢出；读取时经严格校验，损坏数据自动忽略。
