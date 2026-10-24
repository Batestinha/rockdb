import assert from 'node:assert/strict';
import {connect} from 'node:net';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {BASELINE} from './core.mjs';
import {poll} from './browser.mjs';

// Use the already-running local ADB server and only the explicit Waydroid serial.
// No device discovery, persistent authorization or changes to another device.
async function shell(command){
  return await new Promise((resolve,reject)=>{
    const socket=connect({host:'127.0.0.1',port:5037});let stage=0,buffer=Buffer.alloc(0),output=[];
    const send=text=>socket.write(Buffer.from(Buffer.byteLength(text).toString(16).padStart(4,'0')+text));
    socket.setTimeout(15000,()=>socket.destroy(Error('Waydroid ADB command timed out')));
    socket.on('error',reject);socket.on('connect',()=>send('host:transport:192.168.240.112:5555'));
    socket.on('data',chunk=>{
      buffer=Buffer.concat([buffer,chunk]);
      while(stage<2&&buffer.length>=4){const status=buffer.subarray(0,4).toString();buffer=buffer.subarray(4);
        if(status!=='OKAY'){socket.destroy(Error('Waydroid ADB command rejected'));return;}
        stage++;if(stage===1)send('shell:'+command);
      }
      if(stage===2&&buffer.length){output.push(buffer);buffer=Buffer.alloc(0);}
    });
    socket.on('end',()=>stage===2?resolve(Buffer.concat(output).toString().trim()):reject(Error('Incomplete Waydroid ADB response')));
  });
}
const quote=s=>"'"+s.replaceAll("'","'\\''")+"'";
export async function androidUi({command,path,execute,target,output}){
  const screenshot=async name=>writeFile(join(output,'android-'+target.app+'-ui-'+name+'.png'),Buffer.from(await command(path+'/screenshot'),'base64'));
  const visible=(selector)=>execute(selector=>{const e=[...document.querySelectorAll(selector)].find(e=>e.getBoundingClientRect().width&&e.getBoundingClientRect().height);if(!e)return null;const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};},[selector]);
  const tap=async selector=>{
    let previous;
    await poll(async()=>{const point=await visible(selector);if(!point)return false;
      const uncovered=await execute((selector,p)=>{const e=document.elementFromPoint(p.x,p.y);return !!e?.closest(selector);},[selector,point]);
      const stable=previous&&Math.hypot(point.x-previous.x,point.y-previous.y)<.5;previous=point;return stable&&uncovered;
    },'Android control did not settle uncovered: '+selector);
    await command(path+'/actions',{actions:[{type:'pointer',id:'tap',parameters:{pointerType:'touch'},actions:[
      {type:'pointerMove',duration:0,x:Math.round(previous.x),y:Math.round(previous.y)},
      {type:'pointerDown',button:0},{type:'pause',duration:100},{type:'pointerUp',button:0}]}]});
  };
  // Marionette's web-content touch focuses the DOM but does not consistently
  // engage Android's IME. Enter editable controls through Android's input stack.
  const nativeInputTap=async selector=>{
    const point=await visible(selector);assert(point,'Native input is not visible');
    await shell('uiautomator dump /data/local/tmp/rockexplorer-performance-20261023-window.xml');
    const xml=await shell('cat /data/local/tmp/rockexplorer-performance-20261023-window.xml');
    const bounds=/resource-id="org\.mozilla\.firefox:id\/engineView"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/u.exec(xml);
    assert(bounds,'Firefox native content bounds unavailable');
    const dpr=await execute(()=>devicePixelRatio),x=Math.round(Number(bounds[1])+point.x*dpr),y=Math.round(Number(bounds[2])+point.y*dpr);
    assert(x>=Number(bounds[1])&&x<Number(bounds[3])&&y>=Number(bounds[2])&&y<Number(bounds[4]),'Native tap falls outside Firefox content');
    await shell('input tap '+x+' '+y);
  };
  const fit=async()=>{const m=await execute(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth,canvas:document.querySelectorAll('canvas.maplibregl-canvas').length}));assert(m.scroll<=m.width+2,JSON.stringify(m));assert.equal(m.canvas,1);return m;};
  const keyboard={};for(const key of ['enabled_input_methods','default_input_method','show_ime_with_hard_keyboard'])keyboard[key]=await shell('settings get secure '+key);
  const size=await shell('wm size'),override=/Override size: (\d+x\d+)/u.exec(size)?.[1];
  const report={};
  try{
    report.portrait=await fit();
    await shell('ime enable com.android.inputmethod.latin/.LatinIME');
    await shell('ime set com.android.inputmethod.latin/.LatinIME');
    await shell('settings put secure show_ime_with_hard_keyboard 1');
    if(await visible('button[aria-label="Open search"]'))await tap('button[aria-label="Open search"]');
    const input='input[aria-label="Search places, towns, beaches and points of interest"]';
    const before=await execute(()=>visualViewport.height);await nativeInputTap(input);
    await poll(()=>execute(selector=>document.activeElement?.matches(selector),[input]),'Native search tap did not focus the input');
    await poll(()=>execute(before=>visualViewport.height<before-80,[before]),'Native Android keyboard did not resize the visual viewport',{timeout:15000});
    report.keyboard=await fit();await screenshot('keyboard');
    await shell('input keyevent KEYCODE_BACK');
    if(await visible('button[aria-label="Close search"]'))await tap('button[aria-label="Close search"]');
    await shell('wm size 2340x1080');
    await poll(()=>execute(()=>innerWidth>innerHeight),'Android landscape viewport unavailable');
    report.landscape=await fit();await screenshot('landscape');
    await shell('wm size '+(override??'reset'));
    await poll(()=>execute(()=>innerHeight>innerWidth),'Android portrait viewport not restored');
    const zoom=()=>execute(app=>{const q=new URLSearchParams(location.search);return Number(app==='rockdb'?q.get('zoom'):q.get('map')?.split(',')[2]);},[target.app]);
    const previous=await zoom();const bounds=await execute(()=>{const r=document.querySelector('canvas.maplibregl-canvas').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height*.55};});
    const fingers=[-1,1].map((sign,index)=>({type:'pointer',id:'pinch-'+index,parameters:{pointerType:'touch'},actions:[{type:'pointerMove',duration:0,x:Math.round(bounds.x+sign*25),y:Math.round(bounds.y)},{type:'pointerDown',button:0},...Array.from({length:20},(_,i)=>({type:'pointerMove',duration:16,x:Math.round(bounds.x+sign*(25+(i+1)*3)),y:Math.round(bounds.y)})),{type:'pointerUp',button:0}]}));
    await command(path+'/actions',{actions:fingers});await poll(async()=>Math.abs(await zoom()-previous)>.2,'Native pinch did not change map zoom');
    report.pinch={before:previous,after:await zoom()};await screenshot('pinch');
    const query=target.app==='rockdb'?new URLSearchParams({view:'map',selected:BASELINE,tab:'media',lng:'-9.09',lat:'38.44',zoom:'17'}):new URLSearchParams({view:'map',place:BASELINE.split(':').at(-1),tab:'media',map:'-9.09,38.44,17,0'});
    await command(path+'/url',{url:target.origin+'/?'+query});
    await poll(()=>execute(()=>[...document.querySelectorAll('.rockexplorer-topo img')].some(i=>i.complete&&i.naturalWidth>0)),'Native topo panel unavailable',{timeout:60000});
    const panel=await execute(()=>{const p=document.querySelector('.explorer-panel-host:not([hidden])');return p&&{width:p.clientWidth,scroll:p.scrollWidth};});assert(panel&&panel.scroll<=panel.width+2);report.panel=panel;await screenshot('topo-panel');
    await tap('button[aria-label="Close selection"]');
    await tap('.rockexplorer-views-nav button:nth-child(2)');
    await poll(()=>visible('.rockexplorer-list-surface'),'Native shared list unavailable');
    report.list=await execute(()=>{const p=document.querySelector('.rockexplorer-list-surface');return {width:p.clientWidth,scroll:p.scrollWidth};});assert(report.list.scroll<=report.list.width+2);await screenshot('list');
    return {...report,passed:true};
  }catch(error){
    await screenshot('failure').catch(()=>{});
    report.failure=await execute(()=>({active:document.activeElement?.outerHTML.slice(0,500),height:innerHeight,visualHeight:visualViewport.height})).catch(()=>null);
    await writeFile(join(output,'android-'+target.app+'-ui-failure.json'),JSON.stringify({message:error.message,report},null,2)+'\n');
    throw error;
  }finally{
    await shell('wm size '+(override??'reset'));
    for(const [key,value] of Object.entries(keyboard))await shell(value==='null'?'settings delete secure '+key:'settings put secure '+key+' '+quote(value));
  }
}
