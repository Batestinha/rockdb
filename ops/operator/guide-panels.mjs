// Run from the RockDB API runtime. Only a pinned edition page can supply pixels.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFileSync as read, writeFileSync as write} from 'node:fs'
import pg from 'pg'
import sharp from 'sharp'
import {ClimbAssets} from './dist/climb-assets.js'
const sha=x=>createHash('sha256').update(x).digest('hex')
const [mode,expected]=process.argv.slice(2)
assert(['preview','stage'].includes(mode))
const bytes=read('/review/request.json')
assert.equal(sha(bytes),expected)
const request=JSON.parse(bytes)
const {book,assetId,group:g}=request
const manifest=JSON.parse(read('./dist/private-topos.json'))
const edition=manifest.books.find(b=>b.id===g.book)
const page=edition.pages[g.sheet-1]
assert(edition.title===book && !edition.web && page.sha256===g.sha256 && page.assetId===assetId &&
       page.number===request.page && page.part===request.chapter)
assert(g.provenance.readings.length===2 && new Set(g.provenance.readings).size===2)
const pool=new pg.Pool({connectionString:read('/run/secrets/db','utf8').trim(),max:1,
  options:'-c statement_timeout=6000 -c lock_timeout=1500 -c jit=off'})
const assets=new ClimbAssets(pool)
try {
 const original=await assets.read(assetId,page.sha256)
 assert.equal(original.type,'image/jpeg')
 sharp.cache(false)
 sharp.concurrency(1)
 const {width:w,height:h}=await sharp(original.bytes).metadata()
 const out=[]
 for(const [i,p] of g.panels.entries()){
  assert(p.observations.length===2 && p.children.length===p.listings.length && p.children.length>0)
  const [a,b]=p.observations
  const proposed=['left','top','right','bottom'].map((k,j)=>{
    assert(Math.abs(a[k]-b[k])<=12)
    return (j<2?Math.min:Math.max)(a[k],b[k])
  })
  assert.deepEqual(proposed,p.bounds)
  assert(p.bounds.every(x=>Number.isSafeInteger(x)&&x>=0&&x<=1000))
  const [l,t,r,d]=proposed
  assert(l<r&&t<d)
  const left=Math.max(0,Math.floor(w*(l-3)/1000)),top=Math.max(0,Math.floor(h*(t-3)/1000))
  const width=Math.min(w,Math.ceil(w*(r+3)/1000))-left,height=Math.min(h,Math.ceil(h*(d+3)/1000))-top
  const image=await sharp(original.bytes).extract({left,top,width,height}).jpeg({quality:96,chromaSubsampling:'4:4:4'}).toBuffer()
  const hash=sha(image),id=[hash.slice(0,8),hash.slice(8,12),'5'+hash.slice(13,16),'a'+hash.slice(17,20),hash.slice(20,32)].join('-')
  const item={assetId:id,sha256:hash,width,height,byteSize:image.length,box:[left,top,width,height]}
  if(mode==='preview')write('/preview/'+i+'.jpg',image)
  else{
   const preview=read('/preview/'+i+'.jpg')
   assert.equal(sha(preview),hash)
   const receipt=await assets.stage({schemaVersion:1,contract:'rocksuite.photo-asset.v1',assetId:id,sha256:hash,
      mimeType:'image/jpeg',width,height,imageBase64:image.toString('base64')})
   assert.equal(receipt.sha256,hash)
   assert((await assets.read(id,hash))?.bytes.equals(image))
   item.receipt=receipt.receiptSha256
  }
  out.push(item)
 }
 console.log(JSON.stringify(out))
}finally{await pool.end()}
