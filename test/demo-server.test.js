const test = require('node:test');
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const net = require('node:net');
const {once} = require('node:events');

async function freePort(){
  const s=net.createServer(); s.listen(0,'127.0.0.1'); await once(s,'listening');
  const port=s.address().port; await new Promise(resolve=>s.close(resolve)); return port;
}
const secret='test-only-demo-secret-nonproduction-1234567';
async function start(){
  const port=await freePort();
  const child=spawn(process.execPath,['server.js'],{
    cwd:require('node:path').resolve(__dirname,'..'),
    env:{...process.env,SLOT_DEMO:'1',VERCEL:'',SLOT_DEMO_SECRET:secret,PORT:String(port)},
    stdio:['ignore','pipe','pipe']
  });
  const errors=[];child.stderr.on('data',x=>errors.push(String(x)));
  const base='http://127.0.0.1:'+port;
  let done=false;
  for(let i=0;i<80;i++){
    try {const response=await fetch(base+'/static/style.css');if(response.ok){done=true;break;}}catch{}
    if(child.exitCode!==null)break;
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  if(!done){child.kill();throw Error('Demo did not start: '+errors.join(''));}
  return {base,stop:async()=>{if(child.exitCode===null){child.kill();await once(child,'exit');}}};
}
class Browser{
  constructor(base,cookie=''){this.base=base;this.cookie=cookie;}
  async request(path,form){
    const headers={};if(this.cookie)headers.cookie=this.cookie;
    if(form)headers['content-type']='application/x-www-form-urlencoded';
    const result=await fetch(this.base+path,{method:form?'POST':'GET',headers,body:form?new URLSearchParams(form):undefined,redirect:'manual'});
    const cookie=result.headers.getSetCookie().find(c=>c.startsWith('slot_demo_v1='));
    if(cookie)this.cookie=cookie.split(';')[0];
    return {status:result.status,headers:result.headers,body:await result.text()};
  }
}
function csrf(html){return html.match(/name="_csrf" value="([^"]+)"/)[1];}
test('cloud demo uses original routes, isolated signed state, read-only admin and survives cold start',async()=>{
  let server=await start();
  try{
    const browser=new Browser(server.base), other=new Browser(server.base);
    const home=await browser.request('/');
    assert.equal(home.status,200);assert.match(home.body,/К портфолио/);
    assert.match(home.body,/https:\/\/portfolio-drab-two-77ju61s0t2\.vercel\.app\//);
    assert.match(home.body,/условные очки/);
    for (const name of ['classic','egypt','space']) {
      assert.match(home.body,new RegExp(name+'-cover\\.webp'));
      const image=await browser.request('/static/images/demo/'+name+'-cover.webp');
      assert.equal(image.status,200);assert.match(image.headers.get('content-type'),/image\/webp/);
    }
    const otherHome=await other.request('/');
    assert.notEqual(csrf(home.body),csrf(otherHome.body));
    for(const slug of ['slot-classic','golden-seven','lucky-stars']){
      const game=await browser.request('/games/'+slug);
      assert.equal(game.status,200);assert.match(game.body,/slot-spin-form/);
      assert.match(game.body,/data-symbol-def/);
      assert.match(game.body,/demo-game-wallpaper/);
      const name={'slot-classic':'classic','golden-seven':'egypt','lucky-stars':'space'}[slug];
      assert.match(game.body,new RegExp(name+'-background\\.webp'));
      const background=await browser.request('/static/images/demo/'+name+'-background.webp');
      assert.equal(background.status,200);assert.match(background.headers.get('content-type'),/image\/webp/);
      const images=new Set([...game.body.matchAll(/data-image="([^\"]+)"/g)].map(match=>match[1].split('#')[0]));
      assert.ok([...game.body.matchAll(/data-image="([^\"]+)"/g)].length>=10);
      assert.ok(images.size>=10);
      assert.doesNotMatch(game.body,/data-image="[^"]+\.svg#/);
      for (const path of images) {
        const image=await browser.request(path);
        assert.equal(image.status,200,path); assert.match(image.headers.get('content-type'),/^image\//);
      }
      const response=await browser.request('/games/'+slug+'/spin',{_csrf:csrf(game.body)});
      assert.equal(response.status,200,response.body);
      const json=JSON.parse(response.body);assert.ok(Array.isArray(json.cells));assert.ok(Number.isInteger(json.balance));
    }
    const before=await browser.request('/games/slot-classic');
    const change=await browser.request('/games/slot-classic/bet',{_csrf:csrf(before.body),bet:'20'});
    // A bonus started randomly; if it is active, changing the choice is intentionally rejected.
    assert.ok([200,409].includes(change.status),change.body);
    const admin=await browser.request('/admin');assert.equal(admin.status,200);assert.match(admin.body,/только для просмотра/);
    assert.equal((await browser.request('/admin/games/1')).status,200);
    assert.equal((await browser.request('/admin/users/1/balance',{_csrf:csrf(admin.body),balance:'9999'})).status,403);
    assert.equal((await browser.request('/register')).status,302);
    const saved=browser.cookie;
    const token=csrf((await browser.request('/')).body);
    await server.stop();server=await start();
    const restarted=new Browser(server.base,saved);
    const restartHome=await restarted.request('/');assert.equal(restartHome.status,200);
    assert.equal(csrf(restartHome.body),token);
    const tampered=new Browser(server.base,saved.slice(0,-5)+(saved.endsWith('abcde')?'edcba':'abcde'));
    assert.notEqual(csrf((await tampered.request('/')).body),token);
    const reset=await restarted.request('/logout',{_csrf:token});assert.equal(reset.status,302);
    assert.notEqual(csrf((await restarted.request('/')).body),token);
  }finally{await server.stop();}
});
