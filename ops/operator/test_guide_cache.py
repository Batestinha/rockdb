import hashlib
import hmac
import json
import unittest
from guide_cache import envelope, verify_links


class CacheTests(unittest.TestCase):
    def test_signed_job(self):
        key=b'x'*32
        run,job='a'*64,'b'*64
        body=json.dumps(dict(contract='rockingest.verified-figures.v1',run=run,job=job,
                             passes=['c'*64,'d'*64],figures=[])).encode()
        raw=hmac.digest(key,body,'sha256').hex().encode()+b'\n'+body
        self.assertEqual(envelope(raw,key,run,job)[0],hashlib.sha256(body).hexdigest())
        for data,expected in [(raw+b' ',job),(raw,'c'*64)]:
            with self.assertRaises(ValueError):
                envelope(data,key,run,expected)

    def test_link_set_is_exact(self):
        owner=dict(original='c'*64,routes=[dict(climbId='a',number=2,start=[20,32])])
        p=dict(width=100,height=100,info=dict(kind='panel',box=[10,20,110,120],
                original='c'*64,links=[dict(id='a',number=2,x=10,y=12)]))
        verify_links(owner,[p])
        for group in [[],[p,p]]:
            with self.assertRaises(ValueError):
                verify_links(owner,group)
        p['info']['links'][0]['x']=11
        with self.assertRaises(ValueError):
            verify_links(owner,[p])
