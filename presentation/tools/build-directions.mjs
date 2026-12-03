import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { document, text, image, shape, line, header, foot, colors as c, makeIndex } from './deck-html.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const demos = path.join(root, 'design-demos');
await fs.mkdir(demos, { recursive: true });
const title = '智谷科创园\n数字孪生项目';
const message = '让空间可见，让状态可读';
const caveat = '当前为米制参数化模型及模拟数据演示，真实模型与生产数据待接入。';
const core = '从园区全景，逐级进入设备';
const levels = [['园区','全景与楼栋导航'],['楼栋','建筑外观与楼层入口'],['楼层','房间、家具与设备布局'],['设备','档案、状态与模拟指令']];

function aCover(p) {
  return document('A 产品实景 · 封面', [
    image(p+'overview-hero.jpg', 504, 208, 720, 405, '真实运行园区模型'),
    header(p), text(title,64,176,470,64,{tag:'h1',weight:650,leading:1.16}),
    text(message,64,352,456,28,{color:c.green,weight:500}),
    line(64,412,336,c.line),
    text('面向园区管理与运维的\n空间浏览、设备档案和模拟联动',64,440,428,24,{color:c.muted,leading:1.55}),
    foot(caveat)
  ], c.canvas);
}
function aCore(p) {
  const e=[header(p),text(core,64,128,1152,60,{tag:'h1',weight:650}),
    text('同一条空间路径，连接模型、资产档案与模拟状态。',64,214,1152,24,{color:c.muted}),
    image(p+'device-on-ui.jpg',64,278,704,396,'真实楼层与设备档案界面')];
  levels.forEach(([label,desc],i)=>{
    const y=280+i*86;
    e.push(shape(832,y+6,8,8,c.green,{radius:4}),text(label,856,y,356,28,{weight:600}),text(desc,856,y+38,356,24,{color:c.muted}));
    if(i<3)e.push(shape(835,y+17,1,61,c.line));
  });
  return document('A 产品实景 · 核心能力',e,c.paper);
}
function bCover(p) {
  return document('B 管理宣讲 · 封面', [
    image(p+'night-hero.jpg',0,0,1280,720,'真实运行园区夜景'),
    header(p,true),text(title,64,112,1050,78,{tag:'h1',weight:650,color:c.light,leading:1.12}),
    text(message,68,366,880,30,{color:'#CFDECF',weight:500}),
    foot(caveat,true)
  ],c.dark);
}
function bCore(p) {
  const e=[header(p,true),text(core,64,128,1152,60,{tag:'h1',weight:650,color:c.light}),
    text('同一条空间路径，连接模型、资产档案与模拟状态。',64,216,1152,24,{color:'#C3D2CA'})];
  levels.forEach(([label],i)=>{const x=64+i*292;e.push(text(label,x,282,256,34,{weight:600,color:c.light}));if(i<3)e.push(line(x+104,305,150,'#759187'));});
  e.push(text('每个资产，都有\n自己的空间位置',64,386,420,38,{weight:550,color:c.light,leading:1.3}),
    text('全景与楼栋导航\n建筑外观与楼层入口\n房间、家具与设备布局\n档案、状态与模拟指令',64,498,448,24,{color:'#C3D2CA',leading:1.45}),
    image(p+'device-on-ui.jpg',572,358,640,360,'真实楼层与设备档案界面'));
  return document('B 管理宣讲 · 核心能力',e,c.dark);
}
function cCover(p) {
  const e=[header(p,false),text(title,64,146,590,64,{tag:'h1',weight:650,leading:1.17,color:'#254C66'}),
    text(message,64,342,552,28,{color:'#44657A'}),
    image(p+'overview-hero.jpg',666,180,550,309.375,'真实运行园区模型')];
  levels.forEach(([label],i)=>{
    const x=64+i*290;e.push(shape(x,510,260,74,i===3?'#255573':'#E5EDF1',{line:'#B8CAD4'}),text(label,x,528,260,28,{weight:550,align:'center',color:i===3?'#F1F5F5':'#255573'}));
  });
  e.push(foot(caveat));
  return document('C 技术图解 · 封面',e,c.blueBg);
}
function cCore(p) {
  const e=[header(p),text(core,64,128,1152,60,{tag:'h1',weight:650,color:'#254C66'}),
    text('同一条空间路径，连接模型、资产档案与模拟状态。',64,214,1152,24,{color:'#526877'}),
    image(p+'device-on-ui.jpg',500,292,712,400.5,'真实楼层与设备档案界面')];
  levels.forEach(([label,desc],i)=>{
    const y=290+i*89;
    e.push(shape(64,y,386,72,'#E5EDF1',{line:'#B8CAD4'}),text(label,84,y+16,88,28,{weight:600,color:'#255573'}),text(desc,180,y+23,256,24,{color:'#4A6576'}));
  });
  return document('C 技术图解 · 核心能力',e,c.blueBg);
}
const chosen = [
  {id:'dir-1',name:'A 产品实景（推荐）',cover:aCover,core:aCore},
  {id:'dir-2',name:'B 管理宣讲',cover:bCover,core:bCore},
  {id:'dir-3',name:'C 技术图解',cover:cCover,core:cCore}
];
for(const d of chosen){
  const dir=path.join(demos,d.id);await fs.mkdir(path.join(dir,'slides'),{recursive:true});
  const p='../../../assets/';
  await fs.writeFile(path.join(dir,'slides/01-cover.html'),d.cover(p));
  await fs.writeFile(path.join(dir,'slides/02-capabilities.html'),d.core(p));
  await makeIndex(dir,[{file:'slides/01-cover.html',label:'封面'},{file:'slides/02-capabilities.html',label:'核心能力'}],d.name);
}
const candidates=path.join(demos,'candidates');await fs.mkdir(candidates,{recursive:true});
for(let i=0;i<chosen.length;i++)await fs.writeFile(path.join(candidates,`0${i+1}.html`),chosen[i].cover('../../assets/'));
await fs.writeFile(path.join(candidates,'04.html'),document('D 咨询提案备选',[
 header('../../assets/'),text(title,64,148,1152,68,{tag:'h1',weight:600,font:'"Songti SC",serif',leading:1.2}),text(message,64,336,1000,30,{color:c.green}),
 line(64,404,1152),image('../../assets/overview-hero.jpg',864,450,320,180),text('空间浏览',64,450,208,30,{weight:600}),text('设备档案',296,450,208,30,{weight:600}),text('模拟联动',528,450,208,30,{weight:600}),foot(caveat)
],c.paper));
await fs.writeFile(path.join(candidates,'05.html'),document('E 断言证据备选',[
 header('../../assets/'),text('从园区全景，到每一盏灯',64,128,1152,62,{tag:'h1',weight:600}),image('../../assets/device-on-ui.jpg',240,248,800,450),text('智谷科创园数字孪生项目',64,218,1120,24,{color:c.green})
],c.paper));
await fs.writeFile(path.join(candidates,'06.html'),document('F 出版物封面备选',[
 shape(0,0,30,720,'#275640'),header('../../assets/'),text('数字孪生',80,142,1100,108,{tag:'h1',font:'"Songti SC",serif',weight:650}),text('智谷科创园项目介绍',80,292,1100,40,{font:'"Songti SC",serif'}),line(80,378,1120,'#6D7D6D'),text(message,80,418,880,30,{color:c.green}),image('../../assets/overview-hero.jpg',712,406,496,279),foot(caveat)
],'#EDEBDF'));
console.log('Created 3 directions × 2 representative pages, plus 6 candidate covers');
