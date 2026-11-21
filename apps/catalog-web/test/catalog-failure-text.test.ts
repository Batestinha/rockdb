import {describe,expect,it} from 'vitest';
import {CatalogRequestError,catalogFailureText,changedDuringRead} from '../src/catalog-request.js';

describe('the place panel never shows an error code (user screenshot, 11-21)',()=>{
  it('says a record being rewritten is being updated, and tries it again',()=>{
    const changed=new CatalogRequestError('climbing_changed_during_read',409);
    expect(changedDuringRead(changed)).toBe(true);
    expect(catalogFailureText(changed,'Could not load this place.')).toBe('This place is being updated. Try again in a moment.');
    expect(changedDuringRead(new CatalogRequestError('climbing_changed_during_read',503))).toBe(false);
  });
  it('words a missing place and any other code, and keeps a sentence as it is',()=>{
    expect(catalogFailureText(new CatalogRequestError('place_unavailable',404),'x')).toBe('Place is unavailable.');
    expect(catalogFailureText(new CatalogRequestError('climbing_unavailable',503),'Could not load this place.')).toBe('Could not load this place.');
    expect(catalogFailureText(new Error('RockDB request timed out; retry the same action.'),'x')).toBe('RockDB request timed out; retry the same action.');
    expect(catalogFailureText(undefined,'Could not load this place.')).toBe('Could not load this place.');
  });
});
