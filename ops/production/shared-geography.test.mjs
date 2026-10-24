import {test} from 'node:test';
import assert from 'node:assert/strict';
import {validateSharedGeographyBoundary,productionComposeFiles} from './validate-deployment.mjs';
const environment=new Map([['ROCKEXPLORER_PROVIDER_ORIGIN','https://rockexplorer:8443'],['ROCKEXPLORER_PROVIDER_TOKEN_FILE','/etc/topomare/rockdb/secrets/geography-provider-token']]);
const model=()=>({services:{api:{environment:{ROCKEXPLORER_PROVIDER_ORIGIN:environment.get('ROCKEXPLORER_PROVIDER_ORIGIN'),ROCKEXPLORER_PROVIDER_TOKEN_FILE:'/run/secrets/geography-provider-token',NODE_EXTRA_CA_CERTS:'/run/secrets/explorer-provider-ca'},secrets:[{source:'geography_provider_token',target:'geography-provider-token',uid:'62006',gid:'62006',mode:256}]}},secrets:{geography_provider_token:{file:environment.get('ROCKEXPLORER_PROVIDER_TOKEN_FILE')}}});
test('private shared provider has one app capability and no geographic runtime mount',()=>{
  assert.doesNotThrow(()=>validateSharedGeographyBoundary(model(),environment));
  const mutable=model();mutable.services.api.volumes=[{target:'/geography-maps'}];
  assert.throws(()=>validateSharedGeographyBoundary(mutable,environment),/foreign_runtime_mount/);
  const other=model();other.services.web={secrets:other.services.api.secrets};
  assert.throws(()=>validateSharedGeographyBoundary(other,environment),/token_scope/);
});
