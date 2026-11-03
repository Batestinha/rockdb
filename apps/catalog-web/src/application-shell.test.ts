import {describe,expect,it,vi} from 'vitest';
vi.mock('@topomare/rockexplorer/map/offline-preparation',()=>({afterExplorerReady:vi.fn(),prepareShellInBackground:vi.fn(),ensureOfflineShell:vi.fn()}));
import {watchWorkerChanges} from './application-shell.js';

function worker(controller:object|null){
  const events=new EventTarget();
  return {controller,addEventListener:events.addEventListener.bind(events),fire(){events.dispatchEvent(new Event('controllerchange'));}};
}
describe('application update notice',()=>{
  it('announces when a controlling worker is replaced',()=>{
    const container=worker({}),found=vi.fn();
    watchWorkerChanges(container as never,found);container.fire();
    expect(found).toHaveBeenCalledOnce();
  });
  it('stays quiet on the first install',()=>{
    const container=worker(null),found=vi.fn();
    watchWorkerChanges(container as never,found);container.controller={};container.fire();
    expect(found).not.toHaveBeenCalled();
    container.fire();expect(found).toHaveBeenCalledOnce();
  });
});
