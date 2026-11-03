import {Alert,Button} from 'antd';
import {useEffect,useState} from 'react';
import {subscribeToApplicationUpdates} from './application-shell.js';
import {t} from './i18n.js';

export function ApplicationUpdateNotice(){
  const [available,setAvailable]=useState(false);
  useEffect(()=>subscribeToApplicationUpdates(()=>setAvailable(true)),[]);
  if(!available)return null;
  return <Alert className="application-update" type="warning" showIcon message={t('Update RockDB')}
    description={t('An update is ready for this page. Finish anything unsaved, then update. Downloaded maps and saved data are kept.')}
    action={<Button type="primary" onClick={()=>window.location.reload()}>{t('Update RockDB')}</Button>}/>;
}
