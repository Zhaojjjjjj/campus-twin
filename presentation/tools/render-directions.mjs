import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { makeIndex, escape } from './deck-html.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
const req = createRequire(path.join(root, '../package.json'));
const { chromium } = req('playwright');
const tools = process.env.PPT_TOOLS_DIR ?? path.join(process.env.PI_SCRATCH_DIR, 'twin-ppt-tools');
const sharp = createRequire(path.join(tools, 'package.json'))('sharp');
const demos = path.join(root, 'design-demos');
const browser = await chromium.launch({channel:'chrome',headless:true});
const page = await browser.newPage({viewport:{width:1280,height:720},deviceScaleFactor:1});
const results=[];
async function render(file,out){
 await page.goto(pathToFileURL(file).href);
 await page.evaluate(()=>document.fonts.ready);
 await page.waitForFunction(()=>Array.from(document.images).every(i=>i.complete));
 const result=await page.evaluate(()=>{
  const problems=[];
  for(const el of document.querySelectorAll('p,h1,h2,h3,img')){
   const r=el.getBoundingClientRect(),s=getComputedStyle(el);
   if(r.left < -1 || r.top < -1 || r.right>1281 || r.bottom>721)problems.push({text:(el.textContent??el.alt).slice(0,50),reason:'out-of-bounds',rect:{left:r.left,top:r.top,right:r.right,bottom:r.bottom}});
   if(el.tagName==='IMG'&&!el.naturalWidth)problems.push({reason:'missing-image',src:el.src});
   if(el.tagName!=='IMG'&&parseFloat(s.fontSize)<(el.classList.contains('label')?16:24))problems.push({reason:'font-too-small',text:el.textContent});
  }
  return {title:document.title,text:document.body.innerText,problems,dimensions:{width:document.body.clientWidth,height:document.body.clientHeight}};
 });
 await page.screenshot({path:out,type:'png'});
 results.push({file:path.relative(root,file),...result});
 console.log(`${path.relative(root,file)}: ${result.problems.length} layout issues`);
}
try{
 const dirs=['dir-1','dir-2','dir-3'];
 for(const [index,d] of dirs.entries()){
  const dir=path.join(demos,d);await fs.mkdir(path.join(dir,'thumbs'),{recursive:true});
  const files=['01-cover.html','02-capabilities.html'];
  for(const f of files)await render(path.join(dir,'slides',f),path.join(dir,'thumbs',f.replace('.html','.png')));
  await makeIndex(dir,files.map((f,i)=>({file:'slides/'+f,label:i?'核心能力':'封面',thumb:'thumbs/'+f.replace('.html','.png')})),['A 产品实景','B 管理宣讲','C 技术图解'][index]);
 }
 await fs.mkdir(path.join(demos,'candidate-thumbs'),{recursive:true});
 for(let i=1;i<=6;i++)await render(path.join(demos,'candidates',String(i).padStart(2,'0')+'.html'),path.join(demos,'candidate-thumbs',String(i).padStart(2,'0')+'.png'));
 const inputs=[];
 for(let i=1;i<=6;i++)inputs.push({input:await sharp(path.join(demos,'candidate-thumbs',String(i).padStart(2,'0')+'.png')).resize(576,324).toBuffer(),left:48+((i-1)%3)*608,top:48+Math.floor((i-1)/3)*368});
 await sharp({create:{width:1920,height:784,channels:3,background:'#E5E8E1'}}).composite(inputs).png().toFile(path.join(demos,'candidate-board.png'));
 const info=[['A 产品实景（推荐）','暖白深绿，产品模型为主角','dir-1'],['B 管理宣讲','高反差夜景，适合舞台宣讲','dir-2'],['C 技术图解','浅冷底层级图，适合技术交流','dir-3']];
 const sections=info.map(([name,desc,id])=>`<section><div class="row-head"><h2>${escape(name)}</h2><p>${escape(desc)}</p><a href="${id}/index.html">打开两页演示</a></div><div class="pair"><a href="${id}/slides/01-cover.html"><img src="${id}/thumbs/01-cover.png" alt="${name}封面"></a><a href="${id}/slides/02-capabilities.html"><img src="${id}/thumbs/02-capabilities.png" alt="${name}核心能力页"></a></div></section>`).join('');
 const html=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>数字孪生宣讲PPT · 方向初稿</title><style>*{box-sizing:border-box}body{margin:0;background:#EEF0EB;color:#203B2D;font-family:"PingFang SC","Microsoft YaHei",sans-serif}main{max-width:1560px;margin:auto;padding:36px 28px}h1{font-size:32px;margin:0 0 12px}h2{font-size:24px;margin:0}p,a{font-size:16px;line-height:1.6}a{color:#21533d}section{margin:36px 0}.row-head{display:flex;gap:24px;align-items:center;margin-bottom:14px}.row-head p{flex:1}.pair{display:grid;grid-template-columns:1fr 1fr;gap:16px}img{display:block;width:100%;height:auto;box-shadow:0 8px 24px #20332a10}.candidate{margin-top:28px}@media(max-width:740px){.pair{grid-template-columns:1fr}.row-head{display:block}}</style><main><h1>数字孪生项目介绍宣讲</h1><p>三套方向都使用当前项目的真实截图与同一组内容。选定后扩展为约14页，提供可编辑PPTX、PDF与逐页讲稿。</p>${sections}<section class="candidate"><h2>六个候选封面</h2><p>上排：A 产品实景、B 管理宣讲、C 技术图解。下排：D 咨询提案、E 断言证据、F 出版物封面，可作为备选。</p><img src="candidate-board.png" alt="六个候选封面"></section></main></html>`;
 await fs.writeFile(path.join(demos,'index.html'),html);
 await fs.writeFile(path.join(demos,'verification.json'),JSON.stringify(results,null,2));
 if(results.some(r=>r.problems.length))process.exitCode=1;
}finally{await browser.close();}
