import {CatalogRequestError} from './catalog-request'
export type BrowserSession={authenticated:true;user:{id:string;displayName:string}}

export function endpoint(path:string) {
  const clean=path.split('?')[0]
  if (/[#\\\u0000-\u0020]/.test(path) || /%(?:25|5c|00)/i.test(clean) ||
      /(?:^|\/|%2f)(?:\.|%2e){1,2}(?:\/|%2f|$)/i.test(clean)) throw Error('Invalid API path')
  if (/^\/development\/v[1-9]\d*\/rockdev\//.test(clean)) return '/development/api'+path.slice(12)
  if (/^\/ingest\/v1\/(status|library|events|original|image|control|upload)$/.test(clean))
    return '/platform-api/v1/rockdb/reader/'+path.slice('/ingest/v1/'.length)
  if (/^\/v[1-9]\d*\//.test(clean)) return '/api'+path
  throw Error('Unsupported application route')
}

export async function send(url:string,init:RequestInit={}) {
  const headers=new Headers(init.headers)
  const method=init.method?.toUpperCase()??'GET'
  const needsCsrf=method!=='GET' && method!=='HEAD'
  if(needsCsrf){
    const token=document.cookie.split(/;\s*/).find(c=>/^(?:__Host-topomare-csrf|topomare_csrf)=/.test(c))
    if (token) headers.set('x-topomare-csrf',decodeURIComponent(token.slice(token.indexOf('=')+1)))
    if(typeof init.body==='string' && !headers.has('content-type'))headers.set('content-type','application/json')
  }
  const timer=AbortSignal.timeout(30000)
  // Firefox sends Origin: null on POST under the document's no-referrer policy.
  // Keep the origin for CSRF checks without including the page path or query.
  const referrerPolicy=needsCsrf?'strict-origin':init.referrerPolicy
  return fetch(url,{...init,headers,referrerPolicy,cache:'no-store',mode:'same-origin',credentials:'same-origin',
    redirect:'error',signal:init.signal?AbortSignal.any([init.signal,timer]):timer})
}

export function platformRequest(path:string,init?:RequestInit) {
  if(!/^\/v1\/(auth|rockdb|rockdev\/offline\/devices)\//.test(path))throw Error('Invalid platform path')
  return send('/platform-api'+path,init)
}
export async function decode<T>(response:Response):Promise<T> {
  const limit=response.ok?32*1024*1024:65536
  const reader=response.body?.getReader()
  const decoder=new TextDecoder('utf-8',{fatal:true})
  const parts:string[]=[]
  let total=0
  if(reader)try{
    for(;;){
      const {done,value}=await reader.read()
      if(done)break
      if((total+=value.byteLength)>limit){await reader.cancel();throw Error('Response too large')}
      parts.push(decoder.decode(value,{stream:true}))
    }
    parts.push(decoder.decode())
  }finally{reader.releaseLock()}
  if(!response.ok){
    let body:unknown
    try{body=total?JSON.parse(parts.join("")):undefined}catch{/* Not JSON: the status is all there is. */}
    throw new CatalogRequestError('Request failed ('+response.status+')',response.status,body)
  }
  return (total?JSON.parse(parts.join("")):undefined) as T
}
export async function network<T>(path:string,init?:RequestInit):Promise<T>{
  const response=await send(endpoint(path),init)
  if([401,403].includes(response.status))window.dispatchEvent(new Event('rockdb:reauthorize'))
  return decode<T>(response)
}
