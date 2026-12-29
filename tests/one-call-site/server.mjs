// Local stand-in for a real site: a script whose data URL is only assembled at
// runtime (so the first clone misses it), a canvas, a mobile menu, a reveal.
import { createServer } from 'node:http';
import { once } from 'node:events';
import { deflateSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';

const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>One call fixture</title>
<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/assets/site.css"></head>
<body><header><nav id="main-nav"><a href="/">Home</a> <a href="/about">About</a></nav>
<button aria-expanded="false" aria-label="Open menu" aria-controls="main-nav">Menu</button></header>
<main><h1>Fixture</h1><canvas width="80" height="80"></canvas><img src="/assets/dot.svg" alt="dot" width="40" height="40">
<ul id="list"></ul><section id="reveal">Revealed on scroll</section></main><script src="/assets/app.js"></script></body></html>`;
const css = `body{margin:0;font:16px sans-serif}main{min-height:2600px;padding:20px}#list li{height:30px}
#reveal{margin-top:1200px;opacity:0;transition:opacity 300ms ease-out}#reveal.on{opacity:1}
header button{display:none}@media(max-width:620px){header nav{display:none}header button{display:block}}header nav.on{display:block}`;
const js = `const x=document.querySelector('canvas').getContext('2d');x.fillStyle='#000';x.fillRect(0,0,80,80);x.fillStyle='#fff';x.fillRect(0,0,40,80);
fetch(['','data','items'].join('/')+'.js'+'on').then(r=>r.json()).then(items=>{document.querySelector('#list').innerHTML=items.map(i=>'<li>'+i+'</li>').join('')});
new IntersectionObserver(e=>{if(e[0].isIntersecting)e[0].target.classList.add('on')}).observe(document.querySelector('#reveal'));
document.querySelector('button').onclick=()=>document.querySelector('nav').classList.toggle('on');`;
const files = {
  '/': ['text/html', html], '/about': ['text/html', html.replace('<h1>Fixture', '<h1>About')],
  '/assets/site.css': ['text/css', css], '/assets/app.js': ['text/javascript', js],
  '/assets/dot.svg': ['image/svg+xml', '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><circle cx="20" cy="20" r="18"/></svg>'],
  '/data/items.json': ['application/json', JSON.stringify(['one', 'two', 'three', 'four'])],
  '/favicon.ico': ['image/x-icon', deflateSync('x')],
};
export async function startSite(port = 0) {
  const server = createServer((req, res) => {
    const hit = files[new URL(req.url, 'http://x').pathname];
    res.writeHead(hit ? 200 : 404, { 'content-type': hit?.[0] ?? 'text/plain' });
    res.end(hit?.[1] ?? 'not found');
  });
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return server;
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const s = await startSite(Number(process.argv[2] ?? 0));
  console.log('http://127.0.0.1:' + s.address().port + '/');
}
