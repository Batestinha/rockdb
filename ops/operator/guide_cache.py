"""RockDB private rendering cache. No changes to owner records or media grants."""
import base64
from collections import defaultdict
import hashlib
import hmac
import io
import json
import os
from pathlib import Path
import re
import sys
import time
import uuid

from PIL import Image
import psycopg
from psycopg.types.json import Jsonb


def require(condition):
    if not condition:
        raise ValueError('invalid guide cache delivery')


def sha(data):
    return hashlib.sha256(data).hexdigest()


def valid(value):
    return isinstance(value,str) and re.fullmatch('[a-f0-9]{64}',value)


def envelope(raw, key, run, job):
    signature, data = raw.split(b'\n',1)
    require(hmac.compare_digest(signature,hmac.digest(key,data,'sha256').hex().encode()))
    obj=json.loads(data)
    require(obj['contract']=='rockingest.verified-figures.v1' and obj['run']==run and obj['job']==job)
    require(len(obj['passes'])==2 and all(valid(h) for h in obj['passes']))
    require(len(obj['figures'])<=512)
    return sha(data),obj


def asset(db, row):
    data=base64.b64decode(row['jpeg'],validate=True)
    require(0<len(data)<=32*1024**2 and sha(data)==row['sha'])
    with Image.open(io.BytesIO(data)) as im:
        require(im.format=='JPEG' and im.size==(row['width'],row['height']) and im.width*im.height<=24000000)
        im.load()
    key=uuid.uuid5(uuid.NAMESPACE_URL,'guide-visual:'+row['sha'])
    db.execute("""INSERT INTO catalog.climb_assets(asset_id,sha256,mime_type,width,height,bytes)
      VALUES(%s,%s,'image/jpeg',%s,%s,%s) ON CONFLICT(asset_id) DO NOTHING""",
      (key,row['sha'],row['width'],row['height'],data))
    require(db.execute("SELECT sha256 FROM catalog.climb_assets WHERE asset_id=%s",(key,)).fetchone()==(row['sha'],))
    return key


def install(db, receipt, batch, refs):
    # The run/job uniqueness constraint also protects concurrent retries.
    params=(batch['run'],batch['job'])
    inserted=db.execute("""INSERT INTO catalog.guide_figure_batches
      (run_sha256,job_sha256,receipt_sha256,readings,figure_count)
      VALUES(%s,%s,%s,%s,%s) ON CONFLICT(run_sha256,job_sha256) DO NOTHING RETURNING receipt_sha256""",
      (*params,receipt,batch['passes'],len(batch['figures']))).fetchone()
    if not inserted:
        require(db.execute("""SELECT receipt_sha256 FROM catalog.guide_figure_batches
          WHERE run_sha256=%s AND job_sha256=%s""",params).fetchone()==(receipt,))
        return 'replay'
    panels=defaultdict(list)
    maps=0
    for row in batch['figures']:
        require(all(valid(row[k]) for k in ('proof','image','source')))
        l,t,r,b=row['box']
        w,h=row['size']
        require(0<=l<r<=1000 and 0<=t<b<=1000 and 0<w*h<=24000000)
        require(row['width']==(r*w+999)//1000-l*w//1000 and row['height']==(b*h+999)//1000-t*h//1000)
        key=asset(db,row)
        db.execute("""INSERT INTO catalog.guide_figure_cache
          (receipt_sha256,proof_sha256,source_sha256,page_number,image_sha256,kind,box,asset_id)
          VALUES(%s,%s,%s,%s,%s,%s,%s,%s)""",
          (receipt,row['proof'],row['source'],row['page'],row['image'],row['kind'],row['box'],key))
        for ref in row['display']:
            args=(ref['place'],ref['original'])
            owner=refs[args]
            require(not owner.get('routes') and row['page']==owner['page'] and row['kind']=='map'
                    and ref['original']!=row['sha'] and len(row['display'])==1)
            # Hand-reviewed views, covered originals and joined maps take precedence.
            maps+=db.execute("""INSERT INTO catalog.guide_map_views
              (place_id,source_sha256,asset_id,crop,receipt_sha256)
              SELECT %s,%s,%s,%s,%s
              WHERE NOT EXISTS(SELECT FROM catalog.guide_visuals WHERE place_id=%s AND %s=ANY(originals))
              AND NOT EXISTS(SELECT FROM catalog.guide_map_views WHERE place_id=%s AND %s=ANY(covered))
              ON CONFLICT(place_id,source_sha256) DO NOTHING""",
              (*args,key,Jsonb([l/1000,t/1000,(r-l)/1000,(b-t)/1000]),receipt,*args,*args)).rowcount
        panel=row['panel']
        if panel:
            require(row['kind']!='map' and row['page']==refs[(panel['place'],panel['original'])]['page'])
            panels[panel['place'],panel['original']].append(panel)
    added=0
    for args, group in panels.items():
        owner=refs[args]
        if db.execute("""SELECT 1 FROM catalog.guide_visuals WHERE place_id=%s
                        AND %s=ANY(originals) LIMIT 1""",args).fetchone():
            continue
        verify_links(owner,group)
        for panel in group:
            key=asset(db,panel)
            db.execute("""INSERT INTO catalog.guide_visuals(asset_id,place_id,originals,info,receipt_sha256)
               VALUES(%s,%s,ARRAY[%s]::text[],%s,%s)""", (key,*args,Jsonb(panel['info']),receipt))
            added+=1
    return dict(cached=len(batch['figures']),maps=maps,panels=added)


def verify_links(owner, panels):
    expected=[(r['climbId'],r['number'],*r['start']) for r in owner['routes']]
    actual=[]
    for panel in panels:
        info=panel['info']
        require(info['kind']=='panel' and info['original']==owner['original'] and info['links'])
        l,t,r,b=info['box']
        require((r-l,b-t)==(panel['width'],panel['height']))
        for link in info['links']:
            x,y=link['x']+l,link['y']+t
            require(l<=x<r and t<=y<b)
            actual.append((link['id'],link['number'],x,y))
    require(sorted(actual)==sorted(expected))


def main(run):
    key=Path('/key').read_bytes()
    password=Path('/password').read_text().strip()
    refs={(r['id'],r['sha']):r for r in json.loads(Path('/eligible.json').read_bytes())}
    inbox=Path('/inbox')
    acks=Path('/acks')
    failed=set()
    while True:
        pending=False
        for path in sorted(inbox.glob('*.batch')):
            job=path.stem
            if not valid(job) or (acks/job).exists() or job in failed:
                continue
            pending=True
            try:
                # Read only atomic, signed deliveries. No producer-chosen SQL,
                # paths, application identity, access or catalog changes.
                with os.fdopen(os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK),'rb') as f:
                    require(os.fstat(f.fileno()).st_size<=48*1024**2+65)
                    receipt,batch=envelope(f.read(48*1024**2+66),key,run,job)
                with psycopg.connect(host='rockdb-database-1',dbname='rockdb',user='rockdb_guide_cache',
                                     password=password,connect_timeout=8,
                                     options='-c statement_timeout=15000 -c lock_timeout=3000') as db:
                    result=install(db,receipt,batch,refs)
                tmp=acks/(job+'.next')
                tmp.write_text(receipt+'\n')
                os.replace(tmp,acks/job)
                print(job[:12],result,flush=True)
            except (ValueError,TypeError,KeyError,psycopg.IntegrityError) as e:
                failed.add(job)
                (acks/(job+'.rejected')).touch()
                print('rejected',job[:12],type(e).__name__,flush=True)
            except psycopg.Error as e:
                print('deferred',job[:12],type(e).__name__,e.sqlstate,flush=True)
                time.sleep(60)
                break
        if not pending and (inbox/'done').exists():
            return
        time.sleep(5 if pending else 20)


if __name__=='__main__':
    os.umask(0o027)
    main(sys.argv[1])
