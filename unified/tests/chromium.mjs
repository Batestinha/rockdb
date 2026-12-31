import {join} from 'node:path'
import {chromium} from 'playwright-core'

function launch(){
  return chromium.launch({
    executablePath:process.env.CHROME_BIN||join(process.env.HOME,'.local','bin','chromium'),
    headless:true,
    args:['--disable-dev-shm-usage','--enable-unsafe-swiftshader','--disable-background-networking']
  })
}

// Standalone files still own their browser. A batch owns one process and
// closes all contexts after each file, including on an assertion failure.
let shared
export function openBrowser(){
  return shared??launch()
}

export async function closeBrowser(browser){
  if(browser!==shared)await browser.close()
}

export async function runBatch(checks){
  if(shared)throw Error('Nested browser batch')
  const browser=await launch()
  shared=browser
  try{
    for(const check of checks){
      try{await check()}
      finally{
        for(const context of browser.contexts())await context.close()
      }
    }
  }finally{
    shared=undefined
    await browser.close()
  }
}
