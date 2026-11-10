import type {ExplorerItemV1} from '@topomare/rockdb-contracts';
import type {OfflineSnapshot} from './OfflineDownloads.js';

/** Where a guide map's bytes come from: the download, when the place was saved with them, otherwise
 * RockDB's media route (which reads the maps RockDB provides from its own store). None until ready. */
export function sourceMapUrl(m:Pick<ExplorerItemV1['media'][number],'status'|'sha256'>,snapshot?:Pick<OfflineSnapshot,'savedMediaSha256'|'mediaUrls'>){
  if(m.status!=='READY'||!m.sha256||snapshot?.savedMediaSha256&&!snapshot.savedMediaSha256.includes(m.sha256))return undefined;
  return snapshot?.mediaUrls?.[m.sha256]??`/api/v1/explorer/media/${m.sha256}`;
}
