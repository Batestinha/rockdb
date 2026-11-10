import {test} from 'node:test';
import assert from 'node:assert/strict';
import {validateCatalogMediaProviderBoundary} from './validate-deployment.mjs';
const binding={source:'catalog_media_provider_token',target:'catalog-media-provider-token',uid:'62006',gid:'62006',mode:256};
const model=()=>({services:{api:{environment:{ROCKDB_CATALOG_MEDIA_PROVIDER_TOKEN_FILE:'/run/secrets/catalog-media-provider-token'},secrets:[binding]},web:{}},
  secrets:{catalog_media_provider_token:{file:'/etc/topomare/rockdb/secrets/catalog-media-provider-token'}}});
test('the owner media credential reaches the API alone, from the private secrets directory',()=>{
  assert.doesNotThrow(()=>validateCatalogMediaProviderBoundary(model()));
  const shared=model();shared.services.web={secrets:[binding]};
  assert.throws(()=>validateCatalogMediaProviderBoundary(shared),/catalog_media_provider_token_scope_invalid/);
  const loose=model();loose.services.api.secrets=[{...binding,mode:'0444'}];
  assert.throws(()=>validateCatalogMediaProviderBoundary(loose),/catalog_media_provider_token_scope_invalid/);
  const elsewhere=model();elsewhere.secrets.catalog_media_provider_token.file='/tmp/catalog-media-provider-token';
  assert.throws(()=>validateCatalogMediaProviderBoundary(elsewhere),/catalog_media_provider_token_file_invalid/);
  const unbound=model();delete unbound.services.api.environment.ROCKDB_CATALOG_MEDIA_PROVIDER_TOKEN_FILE;
  assert.throws(()=>validateCatalogMediaProviderBoundary(unbound),/catalog_media_provider_token_target_invalid/);
});
