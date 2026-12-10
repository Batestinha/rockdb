import { randomUUID } from 'node:crypto';
import type { DatabasePool } from './database.js';
import type { BearerTokenProvider } from './oidc-client-credentials-token-provider.js';

interface AscentChange {
  sequence: string; event_id: string; entry_id: string; owner_id: string; entry_version: number;
  change: 'logged' | 'updated' | 'withdrawn'; visibility: string; completion: string; recorded_at: Date;
}

/** An expired claim is retried with the same event ID. Changes for one entry
 * never pass an earlier pending change, even across concurrent workers. */
export async function deliverWorkspaceAscent(pool: DatabasePool, origin: string, tokens: BearerTokenProvider,
  fetcher: typeof fetch = fetch): Promise<boolean> {
  const claim = randomUUID();
  const result = await pool.query<AscentChange>(`WITH candidate AS (
    SELECT o.sequence FROM community.workspace_ascent_outbox o WHERE o.available_at <= clock_timestamp()
      AND NOT EXISTS (SELECT 1 FROM community.workspace_ascent_outbox p WHERE p.entry_id=o.entry_id AND p.sequence<o.sequence)
    ORDER BY o.available_at,o.sequence LIMIT 1 FOR UPDATE SKIP LOCKED)
    UPDATE community.workspace_ascent_outbox o SET claim_id=$1, attempts=attempts+1,
      available_at=clock_timestamp()+interval '60 seconds'
    FROM candidate c WHERE o.sequence=c.sequence RETURNING o.*`, [claim]);
  const row = result.rows[0];
  if (!row) return false;
  try {
    const response = await fetcher(new URL('/internal/v1/workspace-rockdb/ascents', origin), {
      method:'POST', redirect:'error', signal:AbortSignal.timeout(10000),
      headers:{authorization:`Bearer ${await tokens.getToken()}`, 'content-type':'application/json'},
      body: JSON.stringify({eventId:row.event_id, sequence:row.sequence, entryId:row.entry_id, ownerId:row.owner_id,
        version:row.entry_version, change:row.change, visibility:row.visibility, completion:row.completion,
        recordedAt:row.recorded_at.toISOString()})
    });
    await response.body?.cancel();
    if (response.status !== 204) throw new Error(`Workspace ascent receipt returned HTTP ${response.status}`);
    await pool.query('DELETE FROM community.workspace_ascent_outbox WHERE sequence=$1 AND claim_id=$2',[row.sequence,claim]);
    return true;
  } catch (error) {
    await pool.query(`UPDATE community.workspace_ascent_outbox SET claim_id=NULL,
      available_at=clock_timestamp()+make_interval(secs=>least(3600,15*(2^least(attempts,8))::integer))
      WHERE sequence=$1 AND claim_id=$2`, [row.sequence,claim]);
    throw error;
  }
}

export function startWorkspaceAscents(pool:DatabasePool, origin:string, tokens:BearerTokenProvider, onError:(e:unknown)=>void) {
  let stopping=false, idle=1000, running:Promise<void>|undefined;
  const schedule=(delay:number):NodeJS.Timeout=>setTimeout(()=>{running=drain();},delay).unref();
  let timer=schedule(idle);
  async function drain() {
    try {
      let count=0;
      while (!stopping && count<20 && await deliverWorkspaceAscent(pool,origin,tokens)) count++;
      idle=count ? 1000 : Math.min(120000, idle*2);
    } catch (error) { onError(error); idle=30000; }
    finally { if (!stopping) timer=schedule(idle); }
  }
  return async()=>{stopping=true; clearTimeout(timer); await running;};
}
