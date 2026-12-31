import {test} from 'node:test'
import assert from 'node:assert/strict'
import {openBrowser,closeBrowser,runBatch} from './chromium.mjs'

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
