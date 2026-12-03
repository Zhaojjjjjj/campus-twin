# Campus Architectural Redesign Implementation Plan

> **For Codex:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** 将现有园区改为建筑沙盘 + 清爽工作台，保留尺寸、资产与数据协议，验证空间浏览和设备交互。

**Architecture:** Three.js 程序化场景继续作为真实可交互的模型，不使用图片代替三维空间。建筑外立面独立为 facade 模块，原有楼层生成与设备状态接口继续使用；UI 与场景通过现有 Hud 接口和少量视图方法连接。

**Tech Stack:** Vite 6、TypeScript、Three.js r170、Playwright 浏览器回归检查。

---

## Confirmed Brief

用户已选择 B 并确认直接实施。日间办公室的运维/演示场景，明亮的暖白工作台、克制的深绿操作色；参考建筑事务所实体沙盘的材料、Figma 的画布/工具分工和 Apple Park 的成体系景观。原有条纹建筑、灰色地面、发光玻璃 HUD 为明确反例。

范围：高保真可运行 UI、全部四栋建筑外观、园区景观、昼夜光照与楼层视觉。保留园区坐标与尺寸、设备 ID、现有互动与远程数据适配，不扩展生产后台。静态方向探针跳过：用户已明确选择方案，本次通过真实三维视口验证构图、材质与可进入的空间。

## Task 1: Regression Checks Before Implementation

**Files:** Create `tests/redesign.spec.ts`, `playwright.config.ts`; modify `package.json` for test command and test dependency.

1. 写浏览器测试，覆盖新版可访问导航、四个楼栋标签、返回路径、设备详情、窄屏布局及建筑结构。
2. 在旧页面运行测试，确认新增布局/导航的断言按预期失败；既有资产数量与设备状态检查作为基线。
3. 输出检查结果到 session scratch，不把运行截图与临时产物写进源码目录。

## Task 2: Architectural Exterior

**Files:** Create `src/world/facade.ts`; modify `src/world/building.ts`, `src/world/labels.ts`, `src/world/props.ts`.

1. 按配置的 w/d/floors/floorH 生成窗格与竖向结构，避免重复条纹盒子。
2. A 研发楼使用暖白框架与玻璃；B 数据中心使用金属格栅与整齐屋顶设备；C 综合楼使用铜色细部与绿化露台；D 会议中心使用入口柱廊与具有识别度的屋顶。
3. 使用合并几何和实例化窗格，控制 draw calls；保留所有建筑 pick 标记。
4. 清晰的楼层展开视图。设备状态路由必须对应真实楼层，实例化设备拾取必须映射到实际资产。
5. 对建筑结构、选择和楼层设备回归测试后才标记完成。

## Task 3: Landscape and Renderer

**Files:** Rewrite `src/world/campus.ts`; modify `src/core/engine.ts`, `index.html`, `src/main.ts`.

1. 重做模型基座、绿地、环路、步道、中央广场、水景、成排树木、停车位、入口和灯具。
2. 避免景观遮挡建筑、道路穿过楼栋，以及整根路灯发光。
3. 使用环境反射、暖光和柔和阴影；夜景保持足够可见性。
4. 真实渲染区域以 canvas 容器尺寸为准，ResizeObserver 跟随桌面/窄屏布局变化。
5. 调整总览和单层构图，进入楼层时突出当前空间；相机动画可中断并遵守 reduced motion。

## Task 4: Product UI

**Files:** Rewrite `src/styles.css`, `src/ui/hud.ts`, `src/ui/detail.ts`; create consistent SVG icons/helper if needed.

1. 保留 Hud 原有接口；新增视图重置/俯视等轻量方法时在 main 同步实现。
2. 顶栏、固定导航、屏幕空间楼栋标签、面包屑、设备详情、楼层选择、事件流和场景时间统一为暖白/深绿设计系统。
3. 使用真实 store 统计，显式说明模拟数据与参数化模型，不增加虚假的在线率/能耗数据。
4. 点击、键盘焦点、选中、关闭、空状态和演练状态齐全；窄屏抽屉不牺牲主功能。
5. 对 UI 中动态内容进行安全文本渲染。

## Task 5: Verification and Delivery

1. `npm run build`：TypeScript 与 Vite 均 exit 0。
2. `npm test`：所有浏览器回归通过。
3. 内置浏览器检查桌面总览、楼层、详情、夜景与窄屏截图，读取控制台真实输出。
4. 确认只修改本次重设计相关文件，不覆盖未相关改动。
5. 更新 README 的新版说明和真实验证结果。保留可用预览服务，说明真实模型和生产后端尚未接入。
