import { Alert, Button } from "@topomare/ui";

import {useEffect,useState} from 'react';
import {subscribeToApplicationUpdates} from './application-shell.js';
import {t} from './i18n.js';

export function ApplicationUpdateNotice(){
  const [available,setAvailable]=useState(false);
  useEffect(()=>subscribeToApplicationUpdates(()=>setAvailable(true)),[]);
  if(!available)return null;
  return <Alert className="application-update" tone="warning" withIcon title={t('Update RockDB')} detail={t('An update is ready for this page. Finish anything unsaved, then update. Downloaded maps and saved data are kept.')} action={<Button variant="primary" onClick={()=>window.location.reload()}>{t('Update RockDB')}</Button>} />;
}
