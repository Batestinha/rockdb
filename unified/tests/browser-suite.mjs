import {runBatch} from './chromium.mjs'

// Preserve the original order and run the offline and contribution
// tests with their own browser options and separate processes.
const batches={
  viewer:['browser','access','finding','tools','drawing'],
  editor:['datasets','exploration','leads','detection']
}
const files=batches[process.argv[2]]
if(!Array.isArray(files))throw Error('Specify viewer or editor')
await runBatch(files.map(name=>async()=>{
  console.log('Checking',name)
  if(name==='browser')process.env.MATRIX='1'
  try{await import('./'+name+'.mjs')}
  finally{if(name==='browser')delete process.env.MATRIX}
}))
