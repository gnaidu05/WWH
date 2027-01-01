import { chromium } from 'playwright';
const b = await chromium.launch({ executablePath: process.env.PW_CHROMIUM, args:['--use-gl=swiftshader','--enable-unsafe-swiftshader','--no-sandbox','--disable-dev-shm-usage']});
const p = await b.newPage({ viewport:{width:1280,height:720} });
const errs=[]; p.on('pageerror',e=>{if(!/Pointer/.test(e.message))errs.push(e.message)});
p.on('console',m=>{if(m.type()==='error')errs.push(m.text())});
await p.goto('http://localhost:4173/',{waitUntil:'load'}); await p.waitForFunction(()=>window.__ready===true||window.__bootError,null,{timeout:30000});
const boot=await p.evaluate(()=>window.__bootError||null); if(boot) errs.push('BOOT:'+boot);
await p.waitForTimeout(1200);
const nav = await p.evaluate(()=>{const n=window.__game.nav;return {
  destNode:n.destNode, routeLen:n.route.length, distance:+n.distanceM.toFixed(0),
  dest:[+n.destPos.x.toFixed(0),+n.destPos.z.toFixed(0)],
  navText:document.querySelector('#nav .nav-dist').textContent };});
console.log('nav:', JSON.stringify(nav));
// drive: enter car, teleport near destination, confirm arrival fires + new dest
const arr = await p.evaluate(async ()=>{
  const g=window.__game; g.enterVehicle(g.vehicles[0]);
  const n=g.nav; const firstDest=[n.destPos.x,n.destPos.z]; const firstNode=n.destNode;
  g.state.vehicle.body.setTranslation({x:n.destPos.x, y:1, z:n.destPos.z}, true);
  await new Promise(r=>setTimeout(r,500));
  return { firstNode, newNode:n.destNode, changed:n.destNode!==firstNode, cash:g.state.cash, newDist:+n.distanceM.toFixed(0) };
});
console.log('arrival:', JSON.stringify(arr));
await p.screenshot({ path:'verify/shots/nav.png' });
console.log('errors:', errs.length, errs.slice(0,4));
await b.close();
