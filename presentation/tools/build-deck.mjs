import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { document, text, image, shape, line, header, foot, colors as c, makeIndex } from './deck-html.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const project = path.resolve(root, '..');
const assets = path.join(root, 'assets');
const tools = process.env.PPT_TOOLS_DIR ?? path.join(process.env.PI_SCRATCH_DIR, 'twin-ppt-tools');
const sharp = createRequire(path.join(tools, 'package.json'))('sharp');
const require = createRequire(path.join(project, 'package.json'));
const { chromium } = require('playwright');
const p = '../assets/';
const metadata = JSON.parse(await fs.readFile(path.join(assets, 'capture-meta.json'), 'utf8'));
if (metadata.total !== 2895 || metadata.source !== '模拟数据') throw new Error('Unexpected project facts');
await fs.access(path.join(root, 'direction-approved.md'));
await fs.mkdir(path.join(root, 'slides'), { recursive: true });
await fs.mkdir(path.join(root, 'output'), { recursive: true });
for (const slug of ['typescript', 'vite', 'threedotjs']) {
  await sharp(await fs.readFile(path.join(assets, `tech-${slug}.svg`))).resize(128, 128, {fit:'contain'}).png().toFile(path.join(assets, `tech-${slug}.png`));
}

// 从同一版本、同一视口取得状态区域坐标，再裁剪已有真实截图，放大状态证据。
const browser = await chromium.launch({ channel:'chrome', headless:true, args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'] });
try {
  const page = await browser.newPage({ viewport:{width:1920,height:1080}, deviceScaleFactor:2, reducedMotion:'reduce' });
  await page.goto('http://127.0.0.1:4173/');
  await page.waitForFunction(() => Boolean(window.__twin));
  await page.evaluate(() => { window.__twin.enterBuilding('A'); window.__twin.enterFloor(2); window.__twin.showAssetDetail('A-F3-L1'); });
  await page.evaluate(() => document.fonts.ready);
  const bbox = await page.locator('#detail [aria-label="设备状态"]').boundingBox();
  if (!bbox) throw new Error('Device state section missing');
  const crop = {left:Math.floor(bbox.x*2),top:Math.floor(bbox.y*2),width:Math.ceil(bbox.width*2),height:Math.ceil(bbox.height*2)};
  for (const state of ['on','off']) await sharp(path.join(assets,`device-${state}-ui.jpg`)).extract(crop).jpeg({quality:95}).toFile(path.join(assets,`light-${state}-state.jpg`));
  await fs.writeFile(path.join(assets,'state-crop.json'),JSON.stringify({source:'同版本1920×1080视口的设备状态区域',crop,device:'A-F3-L1'},null,2));
} finally { await browser.close(); }
const stateSize = await sharp(path.join(assets, 'light-on-state.jpg')).metadata();
const stateH = 336 * stateSize.height / stateSize.width;

const slides = [];
function add(file, title, elements, speech, seconds, role, form, bg=c.paper) {
  slides.push({file,title,elements,speech,seconds,role,form,bg});
}
function head(title, subtitle) {
  return [header(p),text(title,64,128,1152,60,{tag:'h1',weight:650}),text(subtitle,64,214,1152,24,{color:c.muted})];
}
function sideGroup(elements, title, detail, y, x=832, width=380) {
  elements.push(text(title,x,y,width,28,{weight:600}),text(detail,x,y+44,width,24,{color:c.muted,leading:1.45}));
}

// 已确认的两页showcase作为视觉grammar，保持原有文字/结构。
const cover = (await fs.readFile(path.join(root,'design-demos/dir-1/slides/01-cover.html'),'utf8')).replaceAll('../../../assets/','../assets/');
const pathSlide = (await fs.readFile(path.join(root,'design-demos/dir-1/slides/02-capabilities.html'),'utf8')).replaceAll('../../../assets/','../assets/');
add('01-cover.html','智谷科创园数字孪生项目',[],
'大家好，今天介绍的是智谷科创园数字孪生项目。我们希望把园区空间、设备档案和运行状态放在一条连续的浏览路径中：从园区全景进入一栋楼，再进入某一层，最后定位到一盏灯、一部电梯或一个消防设备。请先说明当前版本的边界：今天看到的是按米制参数生成的示范模型，设备状态由模拟数据驱动，不是某个真实园区已经完成测绘并接入生产系统的结果。接下来主要看产品体验、典型演示场景和后续落地条件。',30,'封面','真实沙盘作为主角，标题与产品图分工',c.canvas);
slides[0].html = cover;

{
 const e=head('让分散的信息，回到同一个空间','从位置、身份和状态三个问题出发，理解园区数字孪生的作用。');
 [['在哪里？','空间位置与层级'],['是什么？','设备身份与档案'],['什么状态？','开关、占用与运行指标']].forEach(([q,a],i)=>{
  const y=280+i*128; e.push(text(q,64,y,324,38,{weight:600,color:c.green}),text(a,64,y+54,324,24,{color:c.muted}));
 });
 e.push(image(p+'overview-ui.jpg',440,278,768,432,'当前园区总览界面'));
 add('02-purpose.html','让分散的信息回到同一个空间',e,
'园区管理可以先归纳成三个问题。第一，设备在哪里，需要找到它所属的建筑和楼层。第二，它是什么，需要知道编号、类型和静态档案。第三，它当前是什么状态，需要看到开关、占用或运行指标。这里不是对某个客户园区进行量化调研，而是面向运维沟通的通用框架。这个项目先验证一件事：是否能够把这些信息放回同一个空间入口，减少在抽象台账和空间想象之间切换。接下来我们用示范园区展示这条路径，而不是先罗列技术名词。',55,'定位','三个业务问题与真实全景界面建立对应');
}
{
 const e=head('四栋建筑，形成可进入的示范园区','20 个楼层，4.32 公顷场地，2,895 个示例资产记录。');
 e.push(image(p+'overview-hero.jpg',48,264,768,432,'示范园区的真实运行模型'));
 [['A 研发中心','8层，开放办公与会议室'],['B 数据中心','4层，机房与监控空间'],['C 综合办公','6层，办公与实验空间'],['D 会议中心','2层，会议与报告空间']].forEach(([a,b],i)=>sideGroup(e,a,b,274+i*91,848,368));
 add('03-campus.html','可进入的示范园区',e,
'这张画面就是当前可运行项目中的园区模型。配置里共有四栋建筑，累计二十个楼层，场地为二百四十米乘一百八十米，也就是四点三二公顷。A座主要展示办公与会议空间，B座展示数据中心与机房，C座为综合办公和实验空间，D座为会议与报告空间。它们不是复制四个相同的盒子，而是具有不同立面和屋顶特征的参数化建筑。当前还注册了二千八百九十五个示例资产。这里的规模数字来自配置与实际注册表，属于演示园区，不代表实测项目的数据。',50,'产品全景','完整园区体量与楼栋清单形成空间索引',c.canvas);
}
add('04-spatial-path.html','从园区全景逐级进入设备',[],
'现在看最核心的交互链路。第一层是园区总览，可以点击三维楼栋、屏幕上的楼栋标签，或者左侧建筑列表进入建筑。第二层是楼栋，可以了解建筑外观，并选择楼层或展开各层。第三层是楼层，可以看到房间、家具和设备的空间布局。第四层才是具体设备，点击后查看资产编号、位置、状态和可演示的操作。这四层不是四张互不相关的页面，而是同一条连续的空间路径。现场可以从A座进入三层，再选择一个照明灯，让听众看到路径是如何收敛到具体资产的。',55,'核心能力','左侧真实交互证据与右侧四级路径互相解释');
slides.at(-1).html = pathSlide;
{
 const e=head('建筑可聚焦，楼层可展开','保留米制体量参数，通过展开视图理解各层结构。');
 e.push(image(p+'building-ui.jpg',64,264,552,310.5,'建筑聚焦界面'),image(p+'exploded-ui.jpg',664,264,552,310.5,'楼层展开界面'),
  text('建筑视图：外观与楼层入口',64,592,552,26,{weight:500}),text('楼层展开：逐层查看空间结构',664,592,552,26,{weight:500}),
  foot('当前为参数化示例结构；精确还原实际楼层需真实图纸或BIM与空间映射。'));
 add('05-building-floors.html','建筑聚焦与楼层展开',e,
'进入建筑后，视角会聚焦到当前楼栋，其他空间不再抢占注意力。左图展示建筑视图和楼层入口，右图展示展开后的各层关系。展开功能的价值是让楼层结构更容易解释，随后仍可以进入某一层查看设备。模型体量继续沿用配置里的宽、深、层数与层高，单位为米。但请注意，米制参数不等于完整测绘复刻。当前楼层内部是程序化示例布局，真实房间、装修和BIM构件的精确对应，需要下一阶段提供资料并完成导入和映射。',60,'空间展示','并置聚焦与展开两种真实状态');
}
{
 const e=head('走进楼层，看见空间与精细资产','房间、家具、照明与消防设备，获得直观的空间呈现。');
 e.push(image(p+'floor-hero.jpg',64,274,704,396,'真实运行的单层剖面'));
 sideGroup(e,'房间与家具','会议桌、沙发与工位布局',278);
 sideGroup(e,'照明与消防','灯具、烟感与消火栓等',384);
 sideGroup(e,'设备位置','关联楼栋、楼层与资产档案',490);
 e.push(text('2,895 个示例资产记录',832,604,380,26,{weight:600,color:c.green}));
 add('06-floor-assets.html','楼层内部与精细资产',e,
'这是A座三层的单层剖面。进入楼层时会隐藏吊顶，并降低剖面墙高，使房间、家具和设备更容易看清。会议桌、沙发、工位、灯具以及消防设备都在同一个三维空间中展示。这里要区分布局呈现与设备交互：房间和家具帮助解释空间，已注册的可拾取设备则可以进入档案与状态操作。当前示例资产包含九百五十四个工位、六百七十三盏灯，以及烟感、灭火器、消火栓、报警按钮和疏散指示等消防设备。我们关注的是空间关系和资产索引是否连得起来。',60,'楼层体验','可见内部布局承托资产分类，不使用空房间示意图');
}
{
 const e=head('点击一盏灯，读档案、看状态、发指令','设备详情是连接位置、档案和模拟操作的交互入口。');
 e.push(text('同一设备：A-F3-L1',64,280,740,30,{weight:600,color:c.green}),
  image(p+'light-on-state.jpg',64,354,336,stateH,'真实开启状态区域'),image(p+'light-off-state.jpg',452,354,336,stateH,'真实关闭状态区域'),
  text('开启状态',64,354+stateH+22,336,28,{weight:600}),text('关闭状态',452,354+stateH+22,336,28,{weight:600}),
  text('选择设备',64,556,220,28,{weight:500}),line(230,575,80),text('切换模拟状态',352,556,240,28,{weight:500}),line(566,575,78),text('三维反馈',668,556,200,28,{weight:500}));
 sideGroup(e,'位置','A座，3F',286,904,308);
 sideGroup(e,'档案','LED 面板灯，36W',388,904,308);
 sideGroup(e,'操作','开灯 / 关灯（模拟）',490,904,308);
 e.push(foot('截图来自现有模拟指令执行前后；真实控制需接入后端、权限与回传校验。'));
 add('07-device-state.html','设备档案与模拟指令',e,
'我们以A座三层的一盏照明灯为例。资产编号是A-F3-L1，详情可以显示它的楼栋、楼层、型号和功率。左边是实际采集到的开启状态，右边是通过现有模拟指令切换后的关闭状态，不是另外画出的示意图片。这里的重点不是按钮，而是档案、状态和三维灯具的变化能够对应到同一个资产。当前指令由模拟数据源处理，不能直接控制现场的真实灯具。正式落地时，需要由生产后端承担鉴权、指令下发、执行确认和状态回传，前端再把可信结果显示出来。',65,'交互证据','裁剪真实状态区域放大前后变化，其余内容保持原生文字');
}
{
 const e=head('设备动画，让运行状态更直观','演示设备运动与状态关系，不替代真实设备控制。');
 e.push(image(p+'elevator-ui.jpg',64,272,720,405,'电梯档案与楼层召唤入口'));
 sideGroup(e,'电梯','轿厢移动、楼层召唤与门状态',278,840,376);
 sideGroup(e,'开合设备','房间门与消火栓柜门开合',398,840,376);
 sideGroup(e,'演示动效','烟感自检、摄像头巡航与喷射粒子',518,840,376);
 add('08-device-animation.html','设备动画与电梯演示',e,
'除了开关状态，项目还可以通过动画解释设备的运行关系。例如电梯根据模拟遥测更新轿厢高度，显示楼层和门状态，并提供楼层召唤入口。房间门与消火栓柜门可以展示开合过程，烟感可以演示自检状态，摄像头可以演示巡航动作，灭火器提供喷射粒子效果。这些动效让设备不再只是模型中的一个静态符号。现场介绍时建议只演示一到两个最容易理解的动作，避免变成动画清单。同样需要强调，当前是状态和运动逻辑演示，不构成真实设备控制能力。',55,'设备场景','电梯实景与不同类型运动关系相互补充');
}
{
 const e=head('用模拟演练，讲清设备联动流程','报警态、疏散指示与电梯回首层，通过同一场景呈现。');
 [['启动本地模拟','从工作台触发消防演练'],['设备进入报警态','报警按钮与疏散指示变化'],['电梯回首层逻辑','演示模拟遥测与联动关系']].forEach(([a,b],i)=>{
  const y=280+i*118;e.push(shape(68,y+7,10,10,i===1?'#B56D42':c.green,{radius:5}),text(a,96,y,330,28,{weight:600}),text(b,96,y+43,330,24,{color:c.muted}));
  if(i<2)e.push(shape(72,y+23,1,89,c.line));
 });
 e.push(image(p+'fire-drill-ui.jpg',448,278,768,432,'本地模拟消防演练界面'),text('本地模拟演练，非真实消防控制。',64,646,360,16,{label:true,color:c.muted}));
 add('09-fire-drill.html','模拟消防演练流程',e,
'这一页展示本地模拟消防演练。工作台触发演练后，报警按钮和疏散指示进入报警状态，界面出现明确提示，同时演示电梯返回首层的联动逻辑。模拟演练可以手动结束，也会在十五秒后自动复位。它适合用于展示产品的状态关联与流程表达，但不能被当成真实消防系统已经接入的证明。生产消防系统涉及可靠指令、专业策略和严格安全要求，必须另行对接与验收。现场可以启动演练，让观众观察提示与设备状态，再结束演练验证状态恢复；不要把它讲成专业预案验证。',60,'流程场景','用三段真实联动关系串联模拟演练截图');
}
{
 const e=head('同一园区，可切换昼夜与观察视角','透视、俯视、缩放与重置，服务空间浏览和现场演示。');
 e.push(image(p+'overview-hero.jpg',64,264,552,310.5,'真实日间场景'),image(p+'night-hero.jpg',664,264,552,310.5,'真实夜景场景'),
  text('日间：辨认建筑与场地层次',64,592,552,26,{weight:500}),text('夜景：展示窗格与场景时间',664,592,552,26,{weight:500}),foot('场景时间为可视化模拟，不代表现场的实时照明策略。'));
 add('10-views-time.html','昼夜与视角展示',e,
'同一个园区模型可以切换日间和夜景，也可以使用透视、俯视、缩放和重置等视角工具。日间便于观察建筑、道路、步道和绿化层次，夜景可以展示部分窗格与灯头的发光表现。这里的时间滑块是可视化模拟工具，而不是现场照明系统的真实时钟或控制策略。对客户介绍来说，这一页的作用是说明模型具备连续可观察的空间表达能力，而不仅是固定角度的效果图。现场演示建议在总览切一次夜景，再用俯视或重置恢复到容易理解的位置即可。',45,'视觉对照','同一模型的两种真实时间状态并置');
}
{
 const e=head('让数据、状态与三维表现各司其职','资产索引与状态订阅，连接数据源、设备表现和操作界面。');
 e.push(shape(64,312,272,196,c.tint,{line:c.line}),text('数据源',88,336,224,32,{weight:600,color:c.green}),text('模拟数据\nWebSocket / REST\n适配器预留',88,388,224,24,{color:c.muted,leading:1.4}),
  shape(408,306,280,204,c.green),text('孪生状态仓',432,334,232,32,{weight:600,color:c.paper}),text('资产索引\n状态合并与订阅\n命令与事件',432,388,232,24,{color:'#E4EEE2',leading:1.4}),
  shape(816,278,396,118,c.tint,{line:c.line}),text('三维场景',840,300,348,32,{weight:600,color:c.green}),text('设备状态与逐帧表现',840,350,348,24,{color:c.muted}),
  shape(816,444,396,118,c.tint,{line:c.line}),text('操作界面',840,466,348,32,{weight:600,color:c.green}),text('导航、档案与交互反馈',840,516,348,24,{color:c.muted}),
  line(336,412,72,c.green,2),line(688,412,62,c.green,2),shape(748,338,2,166,c.green),line(748,338,68,c.green,2),line(748,504,68,c.green,2),
  text('界面指令返回数据源，状态事件再更新资产与三维表现。',64,592,1152,24,{color:c.muted}),
  image(p+'tech-typescript.png',64,638,30,30,'TypeScript技术标识'),text('TypeScript',108,642,210,18,{label:true}),image(p+'tech-vite.png',330,638,30,30,'Vite技术标识'),text('Vite',374,642,100,18,{label:true}),image(p+'tech-threedotjs.png',502,638,30,30,'Three.js技术标识'),text('Three.js',546,642,180,18,{label:true}),text('前端演示架构，非生产IoT控制后端',776,642,440,18,{label:true,color:c.muted}));
 add('11-architecture.html','数据与技术架构',e,
'技术上，项目把数据、状态与表现分开。数据源一端可以是当前的模拟数据，也有WebSocket和REST适配器作为后续接入入口。中央状态仓负责资产索引、状态合并与订阅，三维世界和操作界面都从同一份状态读取信息。用户的操作指令再返回数据源，回传状态更新后驱动表现。实现采用TypeScript、Vite与Three.js。需要注意，当前状态仓是客户端运行态结构，并不是生产数据库或云端设备平台。这样的拆分提供了接入基础，但实时控制、安全鉴权、可靠回传与持久化仍需要生产系统承担。',60,'架构说明','使用真实数据流结构图，不用装饰性技术Logo墙');
}
{
 const e=head('已实现的演示，与待完成的接入','将现有能力和下一阶段工作分开，便于准确评估落地范围。');
 e.push(text('当前可演示',64,282,516,34,{weight:600,color:c.green}),line(64,334,516),text('真实落地仍需',684,282,532,34,{weight:600,color:c.green}),line(684,334,532));
 ['园区、楼栋、楼层空间浏览','设备档案与模拟状态联动','昼夜、展开与设备动效','本地模拟消防演练'].forEach((s,i)=>e.push(text(s,64,362+i*60,516,28)));
 ['真实图纸 / BIM与空间映射','设备台账与统一资产编码','实时数据、指令接口与鉴权','报警策略、联动与业务验收'].forEach((s,i)=>e.push(text(s,684,362+i*60,532,28)));
 e.push(foot('本版不包含生产IoT控制后端，也不代表已经完成真实园区的一比一测绘还原。'));
 add('12-boundaries.html','已实现与待接入边界',e,
'在这里把完成与未完成的部分明确分开。当前可以演示连续空间浏览、设备档案与模拟状态联动、楼层展开、昼夜切换和设备动效，也能演示本地消防联动流程。真实落地则还需要图纸或BIM资料、统一资产台账和编码、实时数据与控制接口，以及权限、回传校验和业务验收。不能因为界面能打开一栋楼，就声称真实园区的一比一还原已经完成；也不能因为可以模拟关灯，就声称生产控制已经打通。这条边界反而有助于双方准确确认资料、范围与下一阶段责任。',65,'范围边界','用并列清单区分已实现与待接入，而不是虚构成熟度评分');
}
{
 const e=head('先对齐模型与资产，再接入真实运行','建议分阶段推进，每一步都有明确输入与验收条件。');
 const phases=[['模型与资产','真实图纸或BIM\n资产台账\n空间与编码映射','验收：模型与台账对应'],['数据与控制','传感器与系统接口\n实时数据替换模拟\n指令权限与回传校验','验收：数据与状态一致'],['运营与验收','明确运营场景\n演练与告警策略\n稳定性与业务验收','验收：场景可用、可维护']];
 phases.forEach(([a,b,d],i)=>{
  const x=64+i*392;e.push(text(a,x,282,352,32,{weight:600,color:c.green}),line(x,336,352),text(b,x,374,352,26,{leading:1.7}),text(d,x,572,352,24,{weight:500,color:c.green}));
 });
 e.push(foot('演进建议：真实模型导入、数据接入、能耗/停车/热力图等按场景扩展；不承诺未经评估的工期。'));
 add('13-rollout.html','从示范到落地的推进路径',e,
'从示范到真实园区，建议按三个阶段推进。先把真实图纸、BIM和资产台账对齐，确认设备编码与空间位置能一一对应。第二阶段接入传感器和业务系统，把模拟状态替换成可信实时数据，同时完善指令权限和回传校验。第三阶段再围绕明确的运营目标做告警、演练和稳定性验收，并按需求扩展能耗、停车或热力图等场景。这些是演进建议，不是已经实现的功能清单，也不是未经评估的工期承诺。项目范围应在资料和系统接口明确后再细化，避免只有好看的模型，却没有可维护的数据关系。',60,'落地路径','三个真实先后条件构成分阶段路线，而非虚构排期');
}
{
 const e=[image(p+'overview-hero.jpg',584,206,640,360,'真实示范园区模型'),header(p),
  text('从园区全景\n到每一盏灯',64,160,520,76,{tag:'h1',weight:650,leading:1.16}),
  text('空间浏览、设备档案、模拟联动',64,392,510,26,{color:c.green,weight:500}),
  text('从真实图纸与资产台账出发，\n把可见空间连接到可信运行数据。',64,462,510,24,{color:c.muted,leading:1.5}),
  text('现场演示与交流',64,574,540,40,{weight:600,color:c.green}),foot('当前为参数化示范模型与模拟数据，下一阶段按真实资料和接口评估接入范围。')];
 add('14-summary.html','总结与现场演示',e,
'最后用一句话总结：这个项目展示的是从园区全景到具体设备的连续空间入口。我们能够看空间、识资产、读模拟状态，也能用简单动作讲清设备与联动关系。下一步真正的价值，不是继续堆更多装饰，而是用真实图纸、资产台账和可信数据把这条关系连接起来。今天介绍的演示边界已经明确，后续可以据此评估真实园区的接入范围。谢谢，接下来可以进入现场演示或提问环节。建议演示路线是总览进入A座三层，点击一盏灯，切换模拟状态，再展示楼层展开或昼夜切换。',40,'总结','回到园区全景，以简洁主张收束并进入现场体验',c.canvas);
}

if (slides.length !== 14) throw new Error('Deck should contain 14 slides');
for (const s of slides) await fs.writeFile(path.join(root,'slides',s.file),s.html ?? document(s.title,s.elements,s.bg));
const content=slides.map(({elements,html,bg,...s})=>s);
await fs.writeFile(path.join(root,'slides-content.json'),JSON.stringify(content,null,2));
const total=content.reduce((sum,s)=>sum+s.seconds,0);
const notes='# 智谷科创园数字孪生项目 · 逐页宣讲稿\n\n'+
 '推荐节奏：约12–15分钟，按现场互动灵活调整。以下秒数是建议，不是实测语速。产品截图来自当前运行版本；讲解务必区分参数化示例、模拟数据与生产接入。\n\n'+
 `逐页建议时长合计约${Math.floor(total/60)}分${total%60}秒。可根据听众压缩技术页，或用1–2分钟替代部分口述进行现场演示。\n\n`+
 content.map((s,i)=>`## ${i+1}. ${s.title}\n\n建议 ${s.seconds} 秒\n\n${s.speech}\n`).join('\n')+
 '\n## 演示前检查\n\n- 打开当前项目预览，确认WebGL正常。\n- 提前确认A座3F与照明设备A-F3-L1。\n- 明确所示开关、传感指标和演练均为模拟。\n- 消防演练展示后手动结束，不将它表述为真实消防系统控制。\n- 对外分享PPTX或PDF；本机localhost地址不作为观众的公网演示链接。\n';
await fs.writeFile(path.join(root,'output','逐页宣讲稿.md'),notes);
await fs.writeFile(path.join(root,'form-notes.md'),'# 逐页叙事与视觉形式\n\n'+content.map((s,i)=>`- ${i+1}. ${s.title}：角色=${s.role}；形式来自内容：${s.form}。`).join('\n'));
await makeIndex(root,content.map(s=>({file:'slides/'+s.file,label:s.title})),'智谷科创园数字孪生项目介绍');
console.log(`Created ${slides.length} slides and speaker notes; suggested talk ${total}s`);
