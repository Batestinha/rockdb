import {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {LogbookEntrySchema} from '@topomare/rockdb-contracts';
import {LogbookEntryForm} from '../../../src/LogbookEntryForm.js';
import {logbookApi} from '../../../src/logbook-api.js';
import {initializePreferences} from '../../../src/workspace-preferences.js';
initializePreferences({language:'en',theme:'light'});
const owner={id:'00000000-0000-4000-8000-000000000001',displayName:'Fixture climber'};
function Fixture(){
  const [saved,setSaved]=useState<unknown>(null),[open,setOpen]=useState(true);
  logbookApi.putEntry=async(id,entry,version)=>{
    setSaved(entry);
    return LogbookEntrySchema.parse({...entry,id,climbRef:entry.climbId,climbName:'Fixture climb',climbPath:[],climbListed:true,
      owner,mine:true,voteIgnored:false,version:version+1,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),videos:[]});
  };
  return <><LogbookEntryForm open={open} onClose={()=>setOpen(false)} userId={owner.id} climb={{id:'fixture-climb',name:'Fixture climb',scale:'FONT',kind:'PROBLEM'}}/>
    <output data-testid="saved">{JSON.stringify(saved)}</output></>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
