import {AuthGate} from '@topomare/rockdb-web-ui';
import {useWorkspacePreferences} from './use-workspace-preferences.js';
import {ApplicationUpdateNotice} from './ApplicationUpdateNotice.js';
import {Explorer} from './Explorer.js';
import {OfflineUnlock} from './OfflineDownloads.js';
export function App(){useWorkspacePreferences();return <AuthGate offlineFallback={<OfflineUnlock/>}>{session=><><ApplicationUpdateNotice/><Explorer session={session}/></>}</AuthGate>;}
