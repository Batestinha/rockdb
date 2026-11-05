import {randomUUID} from 'node:crypto';
import {afterAll,beforeAll,describe,expect,it,vi} from 'vitest';
import {createDatabasePool,type DatabasePool} from '../src/database.js';
import {ApprovedFactDeliveryService} from '../src/approved-fact-delivery.js';
import {ApprovedSourceReviewService} from '../src/approved-source-review.js';
import {approvedSource,approvalProof,hash} from './fixtures/approved-facts.js';

const url=process.env.ROCKDB_TEST_DATABASE_URL;
describe.skipIf(!url)('approved facts against migrated PostgreSQL',()=>{
  let pool:DatabasePool;
  beforeAll(()=>{
    if(!/unattended|rockdb_test/.test(new URL(url!).pathname))throw new Error('Use the isolated unattended test database.');
    pool=createDatabasePool(url!);
  });
  afterAll(async()=>{if(pool)await pool.end();});
  const fixture=()=>{
    const source=approvedSource(),authority={verify:vi.fn(async()=>{})},copy={verify:vi.fn(async()=>{})};
    const proof={verify:vi.fn(async()=>approvalProof(source.payload,source.authorizationId))};
    return {...source,authority,copy,proof,service:new ApprovedFactDeliveryService(pool,authority,proof,copy)};
  };
  it('persists the actual approval once, resumes repeated transport, and leaves canonical tables untouched',async()=>{
    const f=fixture();
    const before=(await pool.query('SELECT count(*)::int AS count FROM catalog.entities')).rows[0].count;
    const receipt=await f.service.receive(f.wire),replay=await f.service.receive(f.wire);
    expect(replay).toEqual(receipt);
    const row=(await pool.query('SELECT * FROM catalog.approved_source_deliveries WHERE id=$1',[receipt.id])).rows[0];
    expect(row.approving_user_id).toBe(f.payload.submittedByUserId);
    expect(row.payload).toEqual(f.payload);expect(row.payload_sha256).toBe(hash(f.payload));
    expect(f.authority.verify).toHaveBeenCalledTimes(4);
    expect(f.copy.verify.mock.calls[0]?.[0]).toEqual([{kind:'SOURCE_DOCUMENT',reference:`sha256:${f.payload.sourceSha256}`,
      citation:JSON.stringify({sourceDocumentId:f.payload.sourceDocumentId})}]);
    expect((await pool.query('SELECT count(*)::int AS count FROM catalog.entities')).rows[0].count).toBe(before);
    await expect(pool.query('UPDATE catalog.approved_source_deliveries SET payload=$2 WHERE id=$1',[receipt.id,{}])).rejects.toThrow();
    await expect(pool.query('DELETE FROM catalog.approved_source_deliveries WHERE id=$1',[receipt.id])).rejects.toThrow();
    await expect(f.service.receive({...f.wire,payload:{...f.payload,facts:[{...f.payload.facts[0]!,value:'6c'}]}}))
      .rejects.toMatchObject({code:'delivery_idempotency_conflict'});
  });
  it('waits when a source copy is absent and rechecks revocation after source transfer',async()=>{
    const f=fixture();f.copy.verify.mockRejectedValueOnce(new Error('source copy unavailable'));
    await expect(f.service.receive(f.wire)).rejects.toThrow('source copy unavailable');
    expect((await pool.query('SELECT 1 FROM catalog.approved_source_deliveries WHERE idempotency_key=$1',[f.payload.idempotencyKey])).rowCount).toBe(0);
    f.authority.verify.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('permission revoked during transfer'));
    await expect(f.service.receive(f.wire)).rejects.toThrow('permission revoked during transfer');
    expect((await pool.query('SELECT 1 FROM catalog.approved_source_deliveries WHERE idempotency_key=$1',[f.payload.idempotencyKey])).rowCount).toBe(0);
    await expect(f.service.receive(f.wire)).resolves.toHaveProperty('id');
  });
  it('applies central resource scope before search, counts and curation, and binds decisions to the real curator',async()=>{
    const f=fixture(),other=fixture(),receipt=await f.service.receive(f.wire),otherReceipt=await other.service.receive(other.wire);
    const service=new ApprovedSourceReviewService(pool);
    const scope={resourceType:'catalog.proposal' as const,allowAll:false,allowedResourceIds:[receipt.id,otherReceipt.id],deniedResourceIds:[otherReceipt.id]};
    const page=await service.list('Atlantic',30,0,scope);
    expect(page.total).toBe(1);expect(page.items.map(item=>item.id)).toEqual([receipt.id]);
    const curator=randomUUID(),decision=randomUUID();
    await pool.query(`INSERT INTO catalog.actor_snapshots(provider_decision_id,topomare_user_id,display_name,provider_decision_sha256)
      VALUES($1,$2,'Isolated curator',$3)`,[decision,curator,hash({decision})]);
    const input={requestId:randomUUID(),factSha256s:[f.payload.facts[0]!.factSha256],disposition:'DECLINED' as const,note:'Source discrepancy'};
    await service.decide(receipt.id,input,curator,decision);
    await service.decide(receipt.id,input,curator,decision);
    expect((await service.detail(receipt.id)).dispositions).toEqual([expect.objectContaining({curatorUserId:curator,disposition:'DECLINED'})]);
    await expect(service.decide(receipt.id,{...input,requestId:randomUUID()},randomUUID(),decision)).rejects.toThrow();
    await expect(service.decide(receipt.id,{...input,note:'Different decision'},curator,decision)).rejects.toMatchObject({code:'source_decision_idempotency_conflict'});
    expect((await service.list('',30,0,{...scope,allowedResourceIds:[receipt.id]})).items[0]?.pendingCount).toBe(0);
  });
});
