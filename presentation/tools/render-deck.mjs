import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { makeIndex } from './deck-html.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));
const content=JSON.parse(await fs.readFile(path.join(root,'slides-content.json'),'utf8'));
const req=createRequire(path.join(root,'../package.json'));
const {chromium}=req('playwright');
const tools=process.env.PPT_TOOLS_DIR??path.join(process.env.PI_SCRATCH_DIR,'twin-ppt-tools');
const sharp=createRequire(path.join(tools,'package.json'))('sharp');
const out=path.join(root,'thumbs');await fs.mkdir(out,{recursive:true});
const browser=await chromium.launch({channel:'chrome',headless:true});
const page=await browser.newPage({viewport:{width:1280,height:720},deviceScaleFactor:1});
const records=[];
try{
 for(const slide of content){
  await page.goto(pathToFileURL(path.join(root,'slides',slide.file)).href);
  await page.evaluate(()=>document.fonts.ready);
  await page.waitForFunction(()=>Array.from(document.images).every(i=>i.complete));
  const record=await page.evaluate(()=>{
   const issues=[];
   const texts=[...document.querySelectorAll('p,h1,h2,h3')].map(el=>{
    const r=el.getBoundingClientRect(),s=getComputedStyle(el);
    if(r.left<-1||r.top<-1||r.right>1281||r.bottom>721)issues.push({reason:'text-out-of-bounds',text:el.textContent,rect:{left:r.left,top:r.top,right:r.right,bottom:r.bottom}});
    const font=parseFloat(s.fontSize),minimum=el.classList.contains('label')?16:24;
    if(font<minimum)issues.push({reason:'small-text',text:el.textContent,font});
    if(font>16&&r.bottom>672.1)issues.push({reason:'bottom-margin',text:el.textContent,bottom:r.bottom});
    if(s.backgroundImage!=='none'||s.boxShadow!=='none'||parseFloat(s.borderTopWidth)>0)issues.push({reason:'non-editable-text-style',text:el.textContent});
    return {text:el.innerText,x:r.left,y:r.top,w:r.width,h:r.height,font};
   });
   for(const el of document.querySelectorAll('img')){
    const r=el.getBoundingClientRect();
    if(!el.naturalWidth)issues.push({reason:'missing-image',src:el.src});
    if(r.left<-1||r.top<-1||r.right>1281||r.bottom>721)issues.push({reason:'image-out-of-bounds',src:el.src});
   }
   for(const el of document.querySelectorAll('div')){
    if([...el.childNodes].some(n=>n.nodeType===3&&n.textContent.trim()))issues.push({reason:'bare-div-text',text:el.textContent});
    if(getComputedStyle(el).backgroundImage!=='none')issues.push({reason:'background-image'});
   }
   for(const el of document.querySelectorAll('div')){
    const r=el.getBoundingClientRect(),s=getComputedStyle(el);
    if(r.width<=100||r.height<=80||s.backgroundColor==='rgba(0, 0, 0, 0)')continue;
    for(const t of texts){
     const startsInside=t.x>=r.left-1&&t.y>=r.top-1&&t.x<r.right-1&&t.y<r.bottom-1;
     if(startsInside&&(t.x+t.w>r.right+1||t.y+t.h>r.bottom+1))issues.push({reason:'text-overflows-surface',text:t.text,surface:{left:r.left,top:r.top,right:r.right,bottom:r.bottom},textBottom:t.y+t.h});
    }
   }
   return {text:document.body.innerText,texts,issues,body:{width:document.body.clientWidth,height:document.body.clientHeight}};
  });
  await page.screenshot({path:path.join(out,slide.file.replace('.html','.png')),type:'png'});
  records.push({file:slide.file,title:slide.title,...record});
  console.log(`${slide.file}: ${record.issues.length} issues`);
 }
 await makeIndex(root,content.map(s=>({file:'slides/'+s.file,label:s.title,thumb:'thumbs/'+s.file.replace('.html','.png')})),'智谷科创园数字孪生项目介绍');
 const tiles=[];
 for(let i=0;i<content.length;i++)tiles.push({input:await sharp(path.join(out,content[i].file.replace('.html','.png'))).resize(448,252).toBuffer(),left:32+(i%4)*472,top:32+Math.floor(i/4)*276});
 await sharp({create:{width:1920,height:1144,channels:3,background:'#E8ECE4'}}).composite(tiles).png().toFile(path.join(root,'output','幻灯片总览.png'));
 await fs.writeFile(path.join(root,'output','render-verification.json'),JSON.stringify(records,null,2));
 if(records.some(r=>r.issues.length))process.exitCode=1;
}finally{await browser.close();}
