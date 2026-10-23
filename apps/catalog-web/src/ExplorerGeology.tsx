import {GeologyContextDetails} from '@topomare/rockexplorer';
import {useEffect,useState} from 'react';
import {Alert,Typography} from 'antd';
import {LnegContextResponseSchema,type LnegContextResponse} from '@topomare/rockdb-contracts';
import {loadExplorerGeology} from './explorer-tools.js';
import {t} from './i18n.js';
export function ExplorerGeology({coordinate,online,revision}:{coordinate:[number,number];online:boolean;revision:number}){
  const [value,setValue]=useState<LnegContextResponse>(),[error,setError]=useState(''),[loading,setLoading]=useState(false);
  useEffect(()=>{if(!online){setError(t('Details unavailable offline'));return;}const c=new AbortController();setLoading(true);setError('');setValue(undefined);
    void loadExplorerGeology(coordinate,c.signal).then(raw=>{if(!c.signal.aborted)setValue(LnegContextResponseSchema.parse(raw));}).catch(()=>{if(!c.signal.aborted)setError(t('Geological context unavailable'));})
      .finally(()=>{if(!c.signal.aborted)setLoading(false);});return()=>c.abort();
  },[coordinate,online,revision]);
  return <GeologyContextDetails {...(value?.samples[0]?{context:value.samples[0]}:{})} contextLoading={loading} {...(error?{contextError:error}:{})}/>;
}
