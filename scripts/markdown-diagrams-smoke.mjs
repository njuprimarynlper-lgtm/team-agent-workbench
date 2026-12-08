import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { _electron } from '@playwright/test';

const require = createRequire(import.meta.url), root = process.cwd();
await fs.mkdir(path.join(root, '.test-data'), { recursive: true });
const out = await fs.mkdtemp(path.join(root, '.test-data', 'markdown-diagrams-'));
const source = await fs.readFile('tests/fixtures/extraction-flowchart.mmd', 'utf8');
const errors = [], remoteRequests = [];
let app;
async function closeFixture() {
  if(!app)return;
  const current=app;app=undefined;
  await current.close();
}
try {
  const entry = path.join(out, 'entry.tsx');
  const modulePath = name => JSON.stringify(path.join(root, name).replaceAll('\\', '/'));
  await fs.writeFile(entry, `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { Markdown } from ${modulePath('src/renderer/markdown')};
    import { renderMermaid } from ${modulePath('src/renderer/mermaid-renderer')};
    import ${modulePath('src/renderer/styles.css')};
    import 'katex/dist/katex.min.css';
    const root=createRoot(document.getElementById('root'));
    window.diagramFixture={render:text=>root.render(<Markdown text={text} sessionId="fixture"/>),renderMermaid};
    window.workbench={call:async(method,input)=>{
      if(method==='session.file.preview' && input.path==='report.md' && window.previewText)
        return {name:'report.md',path:'report.md',type:'text',content:window.previewText};
      throw Error('Diagram rendering must not read local images or invoke a model');
    }};
  `);
  // Match production ESM splitting and CSP so lazy imports are actually exercised.
  await build({ entryPoints:[entry],outdir:out,entryNames:'renderer',chunkNames:'chunk-[hash]',splitting:true,bundle:true,minify:true,platform:'browser',format:'esm',target:'chrome130',loader:{'.woff2':'file','.woff':'file','.ttf':'file'} });
  await fs.copyFile('src/renderer/index.html', path.join(out, 'index.html'));
  await fs.writeFile(path.join(out, 'main.cjs'), `
    const {app,BrowserWindow}=require('electron');
    app.setName('Markdown diagram fixture');app.setPath('userData',${JSON.stringify(path.join(out,'profile'))});
    app.whenReady().then(()=>{const win=new BrowserWindow({show:false,width:1200,height:900,webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true}});win.loadFile(${JSON.stringify(path.join(out,'index.html'))});});
    app.on('window-all-closed',()=>app.quit());
  `);
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  app=await _electron.launch({executablePath:require('electron'),args:[path.join(out,'main.cjs')],env,timeout:20000});
  const page=await app.firstWindow();
  page.on('pageerror',error=>errors.push(error.message));
  page.on('request',request=>{if(/^https?:/.test(request.url()))remoteRequests.push(request.url());});
  await page.waitForFunction(()=>!!window.diagramFixture);
  const render=text=>page.evaluate(text=>window.diagramFixture.render(text),text);
  const loaded=count=>page.waitForFunction(count=>{
    const images=[...document.querySelectorAll('.mermaid-diagram-image')];
    return images.length===count&&images.every(image=>image.complete&&image.naturalWidth>0);
  },count,{timeout:20000});

  await render('行内 $E=mc^2$\n\n$$\\frac{a}{b}$$\n\n`$literal$`');
  await page.waitForFunction(()=>document.querySelectorAll('.katex').length===2);
  assert.equal(await page.locator('.katex-display').count(),1);
  assert.equal(await page.locator('code').filter({hasText:'$literal$'}).count(),1);
  const mathFont=await page.evaluate(async()=>{
    await document.fonts.load('16px KaTeX_Main');
    return document.fonts.check('16px KaTeX_Main');
  });
  assert(mathFont,'KaTeX font must load under the packaged CSP');

  await render('```math\n\\sum_{i=1}^{n}i\n```\n\n\\begin{align}a&=b+c\\\\d&=e+f\\end{align}\n\n\\[\\sqrt{x}\\]\n\n\\(\\alpha+\\beta\\)');
  await page.waitForFunction(()=>document.querySelectorAll('.katex').length===4);
  assert.equal(await page.locator('.katex-display').count(),3);
  assert.equal(await page.locator('.katex-error').count(),0);

  for(const text of [source,'```mermaid\n'+source+'\n```','```\n'+source+'\n```']){
    await render(text);await loaded(1);
    const diagram=await page.evaluate(()=>{
      const image=document.querySelector('.mermaid-diagram-image');
      const svg=decodeURIComponent(image.getAttribute('src').split(',').slice(1).join(','));
      const doc=new DOMParser().parseFromString(svg,'image/svg+xml');
      return {nodes:doc.querySelectorAll('g.node').length,clusters:doc.querySelectorAll('g.cluster').length,text:doc.documentElement.textContent};
    });
    assert.equal(diagram.nodes,16);assert.equal(diagram.clusters,1);
    for(const label of ['输入原文与本体 Schema','跨块去重合并','采用修正结果','回退初次结果并重新执行清理','最终实体、关系、统计及调用记录'])assert(diagram.text.replace(/\s+/g,'').includes(label.replace(/\s+/g,'')),label);
  }
  const image=page.locator('.mermaid-diagram-image');
  await page.getByRole('button',{name:'放大',exact:true}).click();
  assert.equal(await image.evaluate(element=>element.style.width),'125%');
  await page.getByRole('button',{name:'适应宽度',exact:true}).click();
  assert.equal(await image.evaluate(element=>element.style.width),'100%');

  await render('```mermaid\nflowchart TD\n A[未完成\n```');
  await page.getByText('图表语法尚未完整或有误，可展开源码查看。',{exact:true}).waitFor();
  assert.equal(await page.locator('.mermaid-diagram details').getAttribute('open'),'');
  await render('```mermaid\nflowchart TD\n A[完成] --> B[继续]\n```');await loaded(1);
  assert.equal(await page.locator('.mermaid-diagram [role="status"]').count(),0);

  await render('```mermaid\nflowchart TD\n A-->B\n```\n\n```mermaid\nsequenceDiagram\n Alice->>Bob: hello\n```');await loaded(2);
  await render('```text\nflowchart TD\n A-->B\n```');
  await page.waitForFunction(()=>document.querySelector('code.language-text')?.textContent.includes('flowchart TD'));
  assert.equal(await page.locator('.mermaid-diagram').count(),0);

  const citation=':codex-file-citation{path="D:/documents/证据/金标结果.xlsx" purpose="source" artifact_kind="workbook" sheet="Sheet1" range="A3:C3"}';
  await render('<b>业务判断</b>。'+citation+'\n\n`<b>literal</b>`\n\n```text\n'+citation+'\n```');
  const prose=page.locator('.markdown > p').first();
  await prose.filter({hasText:'金标结果.xlsx'}).waitFor();
  const readable=await prose.textContent();
  assert.match(readable,/业务判断.*金标结果\.xlsx.*Sheet1.*A3:C3/);
  assert.doesNotMatch(readable,/<\/?b>|codex-file-citation|D:\//);
  assert.equal(await page.locator('p code').textContent(),'<b>literal</b>');
  assert.equal((await page.locator('pre code').textContent()).trim(),citation);

  await render('<b>\n单独的标题\n</b>\n\n<span>普通 HTML 文本</span>');
  const block=page.locator('.markdown').filter({hasText:'单独的标题'});
  await block.waitFor();
  assert.doesNotMatch(await block.textContent(), /<\/?b>/);
  assert.equal(await block.locator('span').count(),0);

  await render('```mermaid\nflowchart TD\n A["<b>错误标题</b><br/>正文"] --> B["&lt;strong&gt;结果&lt;/strong&gt;"]\n```');
  await loaded(1);
  const annotationLabels=await page.locator('.mermaid-diagram-image').evaluate(image=>{
    const svg=decodeURIComponent(image.getAttribute('src').split(',').slice(1).join(','));
    const doc=new DOMParser().parseFromString(svg,'image/svg+xml');
    return [...doc.querySelectorAll('g.node')].map(node=>node.textContent.replace(/\s+/g,''));
  });
  assert.deepEqual(annotationLabels,['错误标题正文','结果']);

  const previewSource = process.env.WORKBENCH_DIAGRAM_TEST_REPORT
    ? await fs.readFile(process.env.WORKBENCH_DIAGRAM_TEST_REPORT,'utf8')
    : ['# Report','',
      '```mermaid','---','config:','  flowchart:','    wrappingWidth: 480','  themeCSS: |',
      '    .node.traceError .text-outer-tspan:first-child .text-inner-tspan { font-weight: bold; }',
      '---','flowchart LR',
      'A["Error title<br/>First line of evidence"] --> B["Impact<br/>Second line of evidence"]',
      '```',
    ].join('\n');
  await page.evaluate(text=>{window.previewText=text+'\n\n![网络图片](https://example.invalid/report.png)';},previewSource);
  await render('[打开报告](report.md)');
  await page.getByRole('link',{name:'打开报告'}).click();
  const preview=page.getByRole('dialog');
  await preview.getByText('文件预览未加载网络图片',{exact:true}).waitFor();
  const previews=preview.locator('.session-file-markdown img.mermaid-diagram-image');
  await previews.first().waitFor();
  await page.waitForFunction(count=>{
    const images=[...document.querySelectorAll('.session-file-markdown img.mermaid-diagram-image')];
    return images.length===count && images.every(img=>img.complete && img.naturalWidth>0 && img.style.getPropertyValue('--diagram-width'));
  },process.env.WORKBENCH_DIAGRAM_TEST_REPORT ? 2 : 1);
  const graphs=await previews.evaluateAll(images=>images.map(img=>{
    const drawing=new DOMParser().parseFromString(decodeURIComponent(img.src.split(',').slice(1).join(',')),'image/svg+xml');
    return {
      nodes:drawing.querySelectorAll('g.node').length,
      rows:Math.min(...[...drawing.querySelectorAll('g.node')].map(node=>node.querySelectorAll('tspan.text-outer-tspan').length)),
      scale:img.getBoundingClientRect().width/img.naturalWidth,
      scrollable:img.parentElement.scrollWidth>img.parentElement.clientWidth,
    };
  }));
  assert(graphs.every(graph=>graph.rows>=2 && Math.abs(graph.scale-1)<0.02),JSON.stringify(graphs));
  if(process.env.WORKBENCH_DIAGRAM_TEST_REPORT) {
    assert.deepEqual(graphs.map(graph=>graph.nodes),[11,23]);
    assert(graphs.every(graph=>graph.scrollable),JSON.stringify(graphs));
  }
  await preview.getByText('查看 Markdown 源码',{exact:true}).click();
  assert.match(await preview.locator('.session-file-markdown > details > pre').textContent(),/flowchart/);
  await preview.getByRole('button',{name:'关闭窗口'}).click();

  const sanitized=await page.evaluate(()=>window.diagramFixture.renderMermaid('%%{init: {"securityLevel":"loose","htmlLabels":true}}%%\nflowchart TD\n A[安全] --> B[结束]\n click A "javascript:alert(1)"'));
  assert(!/<script\b|\son\w+\s*=|(?:href|xlink:href)=["']javascript:/i.test(sanitized));
  await assert.rejects(page.evaluate(()=>window.diagramFixture.renderMermaid('a'.repeat(50001))),/图表内容过长/);
  assert.deepEqual(errors,[]);assert.deepEqual(remoteRequests,[]);
  await closeFixture();

  const result={passed:true,screenshots:0,realImageFilesRead:0,externalRequests:remoteRequests.length,cases:['inline, display, fenced, and environment LaTeX with local font assets','provided extraction flowchart: 16 nodes and one subgraph','fenced and standalone source','zoom and fit width','invalid and incomplete syntax fallback and recovery','multiple diagram types in one reply','explicit source examples stay as code','readable prose citations and Mermaid labels','strict rendering and text limits','lazy chunks under production CSP'],fixture:out};
  await fs.writeFile(path.join(out,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result,null,2));
}catch(error){
  console.error(JSON.stringify({errors,remoteRequests,fixture:out}));throw error;
}finally{await closeFixture();}
