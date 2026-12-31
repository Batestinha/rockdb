import {networkInterfaces} from 'node:os'

// In a network-none container the local fixture is reachable, but Chromium
// sees no online interface. Keep its connectivity indicator in sync with
// Playwright. Only context.setOffline controls whether requests can run.
const loopbackOnly=Object.values(networkInterfaces()).flat().every(link=>link.internal)
const sessions=new WeakMap()
async function reportConnectivity(page,offline){
  const session=sessions.get(page)
  if(session)await session.send('Network.overrideNetworkState',{
    offline,connectionType:offline?'none':'wifi',latency:1,downloadThroughput:10000000,uploadThroughput:10000000
  })
}

export async function connectFixture(page){
  const context=page.context()
  if(loopbackOnly&&!await page.evaluate(()=>navigator.onLine)){
    sessions.set(page,await context.newCDPSession(page))
    await reportConnectivity(page,false)
  }
}

export async function setFixtureOffline(page,offline){
  await page.context().setOffline(offline)
  await reportConnectivity(page,offline)
}
