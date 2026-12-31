import {test} from 'node:test'
import assert from 'node:assert/strict'
import {openBrowser,closeBrowser,runBatch} from './chromium.mjs'
import {createServer} from 'node:http'
import {connectFixture,setFixtureOffline} from './fixture-network.mjs'

test('reuse the process, isolate contexts and clean up on failure',async()=>{
  let first
  await assert.rejects(runBatch([
    async()=>{
      first=await openBrowser()
      const context=await first.newContext()
      await context.addCookies([{name:'fixture',value:'one',url:'https://example.invalid/'}])
      await closeBrowser(first)
    },
    async()=>{
      const next=await openBrowser()
      assert.equal(first,next)
      assert.deepEqual(next.contexts(),[])
      assert.deepEqual(await (await next.newContext()).cookies(),[])
      throw Error('simulated test failure')
    }
  ]),/simulated test failure/)
  assert.equal(first.isConnected(),false)
  const standalone=await openBrowser()
  await closeBrowser(standalone)
  assert.equal(standalone.isConnected(),false)
})


test('loopback fixture reports connectivity and blocks actual offline requests',async()=>{
  const server=createServer((_,response)=>response.end('ok'))
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  try{
    await runBatch([async()=>{
      const browser=await openBrowser()
      const page=await (await browser.newContext()).newPage()
      await connectFixture(page)
      await page.goto('http://127.0.0.1:'+server.address().port)
      assert.equal(await page.evaluate(()=>navigator.onLine),true)
      // A cached document can still load offline. Chromium must keep the
      // requested connectivity indicator across document replacements.
      await page.route('**/cached',r=>r.fulfill({contentType:'text/html',body:'cached'}))
      for(const offline of [true,false,true,false]){
        await setFixtureOffline(page,offline)
        assert.equal(await page.evaluate(()=>navigator.onLine),!offline)
        assert.equal(await page.evaluate(()=>fetch('/',{cache:'no-store'}).then(()=>true,()=>false)),!offline)
        await page.goto('http://127.0.0.1:'+server.address().port+'/cached')
        assert.equal(await page.evaluate(()=>navigator.onLine),!offline)
        assert.equal(await page.evaluate(()=>fetch('/',{cache:'no-store'}).then(()=>true,()=>false)),!offline)
      }
    }])
  }finally{server.close()}
})
