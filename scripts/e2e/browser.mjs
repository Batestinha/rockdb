import assert from 'node:assert/strict';
import {join} from 'node:path';
import {credential,totp,ORIGIN,ISSUER,sha256,scrub} from './core.mjs';
const usedOtpWindows=new Map();
export const escape=value=>value.replace(/[.*+?^${}()|[\]\\]/gu,'\\$&');
export async function poll(fn,message,{timeout=45000,interval=200}={}){
  const until=Date.now()+timeout;let last;
  while(Date.now()<until){try{const value=await fn();if(value)return value;}catch(e){last=e;}await new Promise(r=>setTimeout(r,interval));}
  throw Error(message+(last?': '+last.message:''));
}
export async function login(page,directory,role){
  let stage='credential-validation';try{
  let c=await credential(directory,role);await page.goto(ORIGIN,{waitUntil:'domcontentloaded'});
  stage='rockdb-sign-in';
  const signIn=page.getByRole('button',{name:/^(Sign in|Iniciar sessão)$/i});
  const link=page.locator('a[href*="/platform-api/v1/auth/login"]').first();
  const issuer=new URL(ISSUER);
  await poll(async()=>{
    const here=new URL(page.url());
    if(here.origin===issuer.origin)return true;
    if(here.origin!==ORIGIN)return false;
    const entry=await signIn.isVisible()?signIn:link;
    if(await entry.isVisible())await entry.click();
    return false;
  },'Login form unavailable');
  stage='password-form';
  const here=new URL(page.url());
  assert.equal(here.origin,issuer.origin);
  assert(here.pathname.startsWith(issuer.pathname+'/'));
  await page.locator('#username').fill(c.username);await page.locator('#password').fill(c.password);await page.locator('#kc-login').click();
  stage='mfa-selection';
  await page.locator('#topomare-mfa-select-form').waitFor();await page.locator('input[name="method"][value="totp"]').check();await page.locator('#topomare-mfa-continue').click();
  stage='mfa-code';await page.locator('#topomare-mfa-code').waitFor();const phase=Date.now()%30000;
  if(phase>18000||usedOtpWindows.get(c.username)===Math.floor(Date.now()/30000))await new Promise(r=>setTimeout(r,30300-phase));
  usedOtpWindows.set(c.username,Math.floor(Date.now()/30000));
  await page.locator('#topomare-mfa-code').fill(totp(c.totpSeed));await page.locator('#topomare-mfa-verify').click();c=undefined;
  stage='application-return';await page.waitForURL(u=>u.origin===ORIGIN);
  stage='session-readback';
  return api(page,'/platform-api/v1/auth/session');
  }catch{const where=new URL(page.url()),state=await page.evaluate(()=>({title:document.title,forms:Array.from(document.forms,f=>f.id),fields:Array.from(document.querySelectorAll('input'),e=>({id:e.id,name:e.name,type:e.type})),buttons:Array.from(document.querySelectorAll('button,input[type="submit"]'),e=>({id:e.id,text:e.tagName==='BUTTON'?e.textContent?.slice(0,120):undefined})),message:Array.from(document.querySelectorAll('.alert-error,.alert-warning,.kc-feedback-text,#input-error,#kc-error-message'),e=>e.textContent?.slice(0,200)).join(' ')})).catch(()=>({}));const error=new Error('Machine login failed during '+stage+'; host='+where.hostname+'; path='+where.pathname+'; state='+scrub(JSON.stringify(state)));error.authStage=stage;throw error;}
}
export async function signOut(page){
  let stage='button';try{
  const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/platform-api/v1/auth/logout/workspace'&&r.request().method()==='POST');
  const navigation=page.waitForRequest(r=>{const u=new URL(r.url());return r.isNavigationRequest()&&r.frame()===page.mainFrame()&&u.origin==='https://auth.topomare.de'&&u.pathname==='/realms/topomare/protocol/openid-connect/logout'&&u.searchParams.has('post_logout_redirect_uri');});
  stage='workspace-response';const [,result,request]=await Promise.all([page.getByRole('button',{name:'Sign out of Topo & Maré',exact:true}).click(),response,navigation]);assert.equal(result.status(),200);
  stage='issuer-confirmation';
  const url=new URL(request.url()),target=new URL(url.searchParams.get('post_logout_redirect_uri'));
  assert.equal(url.origin,'https://auth.topomare.de');assert(target.protocol==='https:'&&(target.hostname==='topomare.de'||target.hostname.endsWith('.topomare.de'))&&target.pathname==='/signed-out');
  await poll(async()=>{if(page.url()===target.href)return true;const confirm=page.locator('#kc-logout');if(await confirm.isVisible())await confirm.click();
    const next=page.locator('a#continue');if(await next.isVisible()){const destination=new URL(await next.getAttribute('href'),page.url());assert([url.origin,target.origin].includes(destination.origin));await next.click();}return false;},'Workspace logout did not complete through the issuer');
  await page.waitForLoadState('domcontentloaded');
  }catch(cause){const where=new URL(page.url()),state=await page.evaluate(()=>({title:document.title,links:Array.from(document.querySelectorAll('a'),e=>{const u=new URL(e.href);return {id:e.id,text:e.textContent?.slice(0,100),host:u.hostname,path:u.pathname};}),forms:Array.from(document.forms,f=>f.id),buttons:Array.from(document.querySelectorAll('button,input[type="submit"]'),e=>({id:e.id,name:e.getAttribute('name'),text:e.tagName==='BUTTON'?e.textContent?.slice(0,120):undefined})),message:Array.from(document.querySelectorAll('.alert-error,.alert-warning,#kc-error-message,#kc-info-message'),e=>e.textContent?.slice(0,300)).join(' ')})).catch(()=>({}));
    const error=new Error('Workspace logout failed during '+stage+'; host='+where.hostname+'; path='+where.pathname+'; cause='+scrub(cause.message).slice(0,500)+'; state='+JSON.stringify(state));error.authStage='workspace-logout-'+stage;throw error;}
}
export async function api(page,path,method='GET'){
  assert(path.startsWith('/api/v1/explorer/')||path.startsWith('/platform-api/v1/'));
  const value=await page.evaluate(async({path,method})=>{
    const headers={};if(method!=='GET'){for(const part of document.cookie.split(';')){const [key,...v]=part.trim().split('=');if(['__Host-topomare-csrf','topomare_csrf'].includes(key))headers['x-topomare-csrf']=decodeURIComponent(v.join('='));}}
    const response=await fetch(path,{method,headers,signal:AbortSignal.timeout(30000),cache:'no-store'});
    return {status:response.status,body:await response.json().catch(()=>null)};
  },{path,method});assert.equal(value.status,200,'Unexpected API status for '+path.split('?')[0]);return value.body;
}
export async function verifyBuild(page,proof,origin=ORIGIN){
  const entry=await page.locator('script[type="module"]').first().getAttribute('src');assert.equal(entry,proof.entry);
  const response=await page.context().request.get(origin+entry);assert.equal(response.status(),200);assert.equal(sha256(await response.body()),proof.entrySha256);await response.dispose();
}
export async function settled(page){await page.locator('.explorer-list [data-ui=spin]').waitFor({state:'hidden'});await page.locator('.explorer-count').filter({hasText:/\d+ results/u}).waitFor({state:'attached'});}
export async function navigate(page,query=''){
  await page.goto(ORIGIN+'/'+(query?'?'+query:''),{waitUntil:'domcontentloaded'});await page.locator('.explorer-map canvas').waitFor();await settled(page);
}
export async function mobileView(page,mode){
  await page.locator('.explorer-workspace').waitFor();
  const switcher=page.locator('.mobile-view-toggle');if(await switcher.isVisible()){await switcher.getByText(mode,{exact:true}).click();await page.locator('.explorer-workspace.mobile-'+mode.toLowerCase()).waitFor();}
}
export async function search(page,text){
  const response=page.waitForResponse(r=>{const u=new URL(r.url());return u.pathname==='/api/v1/explorer/items'&&u.searchParams.has('limit')&&(u.searchParams.get('q')??'')===text;});
  await page.getByRole('textbox',{name:'Search places',exact:true}).fill(text);assert.equal((await response).status(),200);await settled(page);
}
export async function pick(page,label,value){
  const control=page.locator('[data-ui=select]').filter({has:page.getByRole('combobox',{name:label,exact:true})}).filter({visible:true}).first();
  await control.click();
  const option=page.locator('[data-ui=select-menu]:not([hidden]) [data-ui=select-option]').filter({hasText:new RegExp('^'+escape(value)+'$','u')});
  await option.click();await option.waitFor({state:'hidden'});
}
export async function select(page,item){
  const title=page.locator('[data-ui=drawer-title]').filter({hasText:new RegExp('^'+escape(item.name)+'$','u')});
  if(new URL(page.url()).searchParams.get('selected')===item.id&&await title.isVisible())return;
  await mobileView(page,'List');await settled(page);
  const row=page.locator('.explorer-result').filter({has:page.locator('strong').filter({hasText:new RegExp('^'+escape(item.name)+'$','u')})}).filter({hasText:item.kind.charAt(0)+item.kind.slice(1).toLowerCase()});
  assert.equal(await row.count(),1,'Ambiguous live place selector');await row.click();
  await title.waitFor();
  assert.equal(new URL(page.url()).searchParams.get('selected'),item.id);
}
export async function closeDrawer(page,title){
  const drawer=title?page.locator('[data-ui=drawer]').filter({has:page.locator('[data-ui=drawer-title]').filter({hasText:new RegExp('^'+escape(title)+'$','u')})}):page.locator('[data-ui=drawer]').filter({visible:true}).last();
  await drawer.locator('[data-ui=drawer-close]').click();await drawer.waitFor({state:'hidden'});
}
export async function screenshot(ctx,name){
  assert([ORIGIN,'https://rockdev.topomare.de'].includes(new URL(ctx.page.url()).origin)&&ctx.authenticated,'Screenshots require an authenticated application page');
  await ctx.page.screenshot({path:join(ctx.output,name+'.png'),animations:'disabled',mask:[ctx.page.locator('.app-header-user'),ctx.page.locator('input[type="password"]')]});
}
export async function photos(page,item){
  const ready=item.media.filter(m=>m.status==='READY');assert(ready.length,'Baseline has no ready photos');
  for(let i=0;i<ready.length;i++){const image=page.locator('.explorer-photo').nth(i);await image.scrollIntoViewIfNeeded();await poll(()=>image.evaluate(i=>i.complete&&i.naturalWidth>0),'Photo did not decode',{timeout:90000});}
  assert.equal(await page.locator('.explorer-photo').count(),ready.length);return ready.length;
}
export async function records(page,prefix){return page.evaluate(prefix=>new Promise((resolve,reject)=>{
  const r=indexedDB.open('topomare-rockdb-offline-v1',1);r.onerror=()=>reject(Error('Offline storage unavailable'));r.onsuccess=()=>{const db=r.result;if(!db.objectStoreNames.contains('records')){db.close();resolve([]);return;}
    const q=db.transaction('records').objectStore('records').openCursor();const values=[];q.onerror=()=>reject(Error('Offline storage read failed'));q.onsuccess=()=>{const c=q.result;if(c){if(String(c.key).startsWith(prefix))values.push({key:c.key,value:c.value,cipher:c.value?.iv instanceof Uint8Array&&c.value.iv.length===12&&c.value?.data instanceof ArrayBuffer&&c.value.data.byteLength>=16});c.continue();}else{db.close();resolve(values);}};};
}),prefix);}
export async function revoke(page,device){
  const user=await api(page,'/platform-api/v1/auth/session');assert.equal(user.user.id,device.userId,'Cleanup subject differs from device owner');
  await api(page,`/platform-api/v1/rockdb/offline/devices/${device.id}/revoke`,'POST');
  const status=await api(page,`/platform-api/v1/rockdb/offline/devices/${device.id}/status`);assert.equal(status.revoked,true);
}
