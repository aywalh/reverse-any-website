import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {mkdtemp, readFile, readdir, realpath, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, relative, isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {performance} from 'node:perf_hooks';
import {createHash} from 'node:crypto';

const checkout = process.env.PARITY_FIXTURE_CHECKOUT || fileURLToPath(new URL('../', import.meta.url));
const cloneOnly = process.env.PARITY_CLONE_ONLY === '1';
const extra = process.env.PARITY_WORKFLOW_EXTRA === '1';
function launch(args) {
  const child = spawn(process.execPath, [join(checkout,'bin','parity.mjs'), ...args], {cwd:checkout, windowsHide:true, shell:false, stdio:['ignore','pipe','pipe']});
  let stdout='', stderr='';
  child.stdout.on('data', b => stdout+=b);
  child.stderr.on('data', b => stderr+=b);
  const closed=once(child,'close').then(([code,signal])=>({code,signal,stdout,stderr}));
  return {child,closed, output:()=>({stdout,stderr})};
}
async function command(args, timeout = 60_000) {
  const p=launch(args);
  const alarm=setTimeout(()=>p.child.kill(),timeout);
  try {const r=await p.closed; assert.equal(r.code,0,JSON.stringify({args,...r}));return r;}
  finally {clearTimeout(alarm);}
}
test('20-page loopback clone, local serve and verify', {skip:process.env.PARITY_RUN_WORKFLOW!=='1',timeout:330_000}, async ()=>{
  const tmp=await mkdtemp(join(tmpdir(),'parity-échantillon with space-'));
  const counts={html:0,asset:0,all:0};
  const original=createServer((req,res)=>{
    const path=new URL(req.url,'http://127.0.0.1').pathname;
    counts.all++;
    const send=(type,body,status=200)=>{res.writeHead(status,{'Content-Type':type,'Cache-Control':'no-store'});res.end(body);};
    if(path==='/robots.txt')return send('text/plain','User-agent: *\nAllow: /\n');
    if(path==='/sitemap.xml')return send('application/xml','<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'+Array.from({length:25},(_,i)=>'<url><loc>http://127.0.0.1:'+original.address().port+'/article-'+(i+1)+'</loc></url>').join('')+'</urlset>');
    if(path==='/assets/style.css'){counts.asset++;return send('text/css','body{font:18px sans-serif;color:#224466;background:#fff}');}
    if(path==='/assets/icon.svg'){counts.asset++;return send('image/svg+xml','<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><circle cx="12" cy="12" r="8" fill="blue"/></svg>');}
    if(path==='/'||/^\/article-\d+\/?$/.test(path)){
      counts.html++;
      const links=path==='/' ? Array.from({length:25},(_,i)=>'<a href="/article-'+(i+1)+'">Article '+(i+1)+'</a>').join(' ') : '<a href="/">Home</a>';
      return send('text/html','<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/assets/style.css"><title>Local Parity Fixture</title></head><body><main><h1>Parity deterministic fixture '+path+'</h1><p>A known local fixture with enough visible text for validation.</p><img src="/assets/icon.svg" alt="Blue circle">'+links+'</main></body></html>');
    }
    return send('text/plain','fixture not found',404);
  });
  original.listen(0,'127.0.0.1'); await once(original,'listening');
  const originalUrl='http://127.0.0.1:'+original.address().port;
  let proxy;
  try{
    const out=join(tmp,'clone');
    const t=performance.now();
    await command(['clone-site',originalUrl,out,'--max','20','--concurrency','4']);
    const elapsed=performance.now()-t;
    const manifest=JSON.parse(await readFile(join(out,'pages.json'),'utf8'));
    const pages=Array.isArray(manifest)?manifest:manifest.pages;
    assert.equal(pages.length,20,'max should select exactly 20 pages in fixture');
    const assetHashes={};
    for(const name of ['style.css','icon.svg']){
      const bytes=await readFile(join(out,'assets',name));
      assert.ok(bytes.length>0);
      assetHashes[name]=createHash('sha256').update(bytes).digest('hex');
    }
    const routeHash=createHash('sha256').update(JSON.stringify(pages.map(p=>p.route).sort())).digest('hex');
    process.stdout.write('PARITY_FIXTURE_METRICS '+JSON.stringify({elapsedMs:Math.round(elapsed),...counts,selected:pages.length,routeHash,assetHashes})+'\n');
    if(cloneOnly)return;
    proxy=launch(['serve',out,'0']);
    let url;
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error('no confirmed serve readiness: '+JSON.stringify(proxy.output()))),5000);
      const inspect=()=>{const m=proxy.output().stdout.match(/http:\/\/127\.0\.0\.1:(\d+)/i);if(m&&Number(m[1])>0){url=m[0];clearTimeout(timer);resolve();}};
      proxy.child.stdout.on('data',inspect);inspect();
      void proxy.closed.then(result=>{clearTimeout(timer);if(!url)reject(new Error('server closed: '+JSON.stringify(result)));},reject);
    });
    const local=await fetch(url+'/');
    assert.equal(local.status,200);
    const originalBody=await (await fetch(originalUrl+'/')).text();
    const reconstructedBody=await local.text();
    assert.ok(originalBody.includes('<h1>Parity deterministic fixture /</h1>'));
    assert.ok(reconstructedBody.includes('<h1>Parity deterministic fixture /</h1>'));
    assert.equal((await fetch(url+'/assets/style.css')).status,200);
    const report=join(tmp,'verify-result');
    await command(['verify',url+'/',report,'--local-only'],100_000);
    const artifact=JSON.parse(await readFile(join(report,'VERIFY.json'),'utf8'));
    assert.equal(artifact.notFound.length,0);
    assert.equal(artifact.failed.length,0);
    assert.equal(artifact.errors.length,0);
    assert.ok(artifact.initial.imagesLoaded>=1);
    if(extra){
      const joined=join(tmp,'clone verify');
      await command(['clone-site',originalUrl,joined,'--single','--verify'],150_000);
      const run=(await readdir(joined)).find(name=>name.startsWith('.parity-verify-'));
      assert.ok(run,'combined clone --verify emitted a report directory');
      const result=JSON.parse(await readFile(join(joined,run,'1','VERIFY.json'),'utf8'));
      assert.equal(result.localOnly,true);
      assert.equal(result.notFound.length,0);
      assert.equal(result.failed.length,0);
      const bash=process.env.PARITY_GIT_BASH;
      if(bash){
        const shellOut=join(tmp,'Git Bash mit Ümlaut');
        const cli=join(checkout,'bin','parity.mjs');
        const subprocess=spawn(bash,['--noprofile','--norc','-c','node "$1" clone-site "$2" "$3" --pages /article-3','parity-argv',cli,originalUrl,shellOut],{shell:false,cwd:checkout,windowsHide:true,stdio:['ignore','pipe','pipe']});
        let output='';subprocess.stdout.on('data',b=>output+=b);subprocess.stderr.on('data',b=>output+=b);
        const timeout=setTimeout(()=>subprocess.kill(),30_000);
        try{const [code]=await once(subprocess,'close'); assert.equal(code,0,output);}
        finally{clearTimeout(timeout);}
        const shellManifest=JSON.parse(await readFile(join(shellOut,'pages.json'),'utf8'));
        const shellPages=Array.isArray(shellManifest)?shellManifest:shellManifest.pages;
        assert.equal(shellPages.length,1);
        assert.match(JSON.stringify(shellPages[0]),/article-3/);
        process.stdout.write('PARITY_GIT_BASH_OK\n');
      }
    }
  } finally {
    if(proxy){proxy.child.kill();await proxy.closed.catch(()=>{});}
    original.closeAllConnections?.();await new Promise(resolve=>original.close(resolve));
    if(process.env.PARITY_KEEP_FIXTURE!=='1'){
      const root=await realpath(tmpdir()), target=await realpath(tmp);
      const rel=relative(root,target);
      assert.ok(rel.startsWith('parity-échantillon with space-') && !isAbsolute(rel) && !/[\\/]/.test(rel));
      await rm(target,{recursive:true,force:true});
    }
    else process.stdout.write('PARITY_FIXTURE_PATH '+tmp+'\n');
  }
});
