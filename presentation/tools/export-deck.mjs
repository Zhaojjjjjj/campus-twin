import fs from 'node:fs/promises';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const runtime=process.env.PPT_TOOLS_DIR??path.join(process.env.PI_SCRATCH_DIR,'twin-ppt-tools');
process.env.NODE_PATH=path.join(runtime,'node_modules');
Module._initPaths();
const require=createRequire(path.join(runtime,'package.json'));
const PptxGenJS=require('pptxgenjs');
const {chromium}=require('playwright');
const {PDFDocument}=require('pdf-lib');
const skill=process.env.HUASHU_DESIGN_DIR??'/Users/ss/.agents/skills/huashu-design';
// 直接使用HTML逐元素转换器，不手写第二套PowerPoint坐标和文案。
const html2pptx=require(path.join(skill,'scripts/html2pptx.js'));
const content=JSON.parse(await fs.readFile(path.join(root,'slides-content.json'),'utf8'));
const checks=JSON.parse(await fs.readFile(path.join(root,'output/render-verification.json'),'utf8'));
if(content.length!==14||checks.length!==14||checks.some(r=>r.issues.length))throw new Error('Slide verification must pass before export');
const output=path.join(root,'output');await fs.mkdir(output,{recursive:true});
const pptx=new PptxGenJS();
pptx.layout='LAYOUT_WIDE';
pptx.title='智谷科创园数字孪生项目介绍';
pptx.subject='参数化示范园区、设备交互与模拟联动介绍';
pptx.author='项目介绍';
pptx.lang='zh-CN';
pptx.theme={headFontFace:'Microsoft YaHei',bodyFontFace:'Microsoft YaHei',lang:'zh-CN'};
const pptxFile=path.join(output,'智谷科创园数字孪生项目介绍.pptx');
for(const [index,s]of content.entries()){
 const {slide}=await html2pptx(path.join(root,'slides',s.file),pptx,{tmpDir:process.env.PI_SCRATCH_DIR});
 slide.addNotes([`建议宣讲 ${s.seconds} 秒`,s.speech]);
 console.log(`PPTX ${index+1}/${content.length}: ${s.file}`);
}
await pptx.writeFile({fileName:pptxFile});
console.log('Editable PPTX exported');

// 使用与幻灯片相同的HTML，通过浏览器打印生成可搜索PDF。
const browser=await chromium.launch({channel:'chrome',headless:true});
const context=await browser.newContext({viewport:{width:1280,height:720}});
const pdf=await PDFDocument.create();
try{
 for(const [index,s]of content.entries()){
  const page=await context.newPage();
  await page.goto(pathToFileURL(path.join(root,'slides',s.file)).href,{waitUntil:'load'});
  await page.evaluate(()=>document.fonts.ready);
  await page.waitForFunction(()=>Array.from(document.images).every(i=>i.complete&&i.naturalWidth));
  await page.emulateMedia({media:'screen'});
  const buffer=await page.pdf({width:'1280px',height:'720px',printBackground:true,preferCSSPageSize:true,margin:{top:0,bottom:0,left:0,right:0}});
  const src=await PDFDocument.load(buffer);
  if(src.getPageCount()!==1)throw new Error(`${s.file}: unexpected PDF pagination`);
  const [copied]=await pdf.copyPages(src,[0]);pdf.addPage(copied);
  await page.close();console.log(`PDF ${index+1}/${content.length}: ${s.file}`);
 }
 await fs.writeFile(path.join(output,'智谷科创园数字孪生项目介绍.pdf'),await pdf.save());
}finally{await browser.close();}
console.log(`Exported ${content.length} slides: PPTX + vector PDF + notes`);
