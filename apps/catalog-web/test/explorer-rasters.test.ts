import {expect,it,vi} from 'vitest';
vi.stubGlobal('window',{location:{origin:'https://x'}});
const {explorerRasters}=await import('../src/explorer-map-style.js');
const manifest={sources:[{id:'lneg-geological-sheets',revision:'vector-7',minzoom:8,maxzoom:15,attribution:'LNEG',kind:'raster',role:'GEOLOGY_OVERLAY'}]} as never;
it('draws geology from vector tiles online, with its rock filter',()=>{
 const [layer]=explorerRasters(manifest,true,['granite']);
 expect(layer!.tiles).toContain('rockexplorer-tile://vector/');expect(layer!.tiles).toContain('/mvt2-7/');
 expect(layer!.vectorSourceLayer).toBe('units');expect(layer!.visibleRockTypes).toEqual(['granite']);
});
it('keeps downloaded images in saved areas',()=>{
 const [layer]=explorerRasters(manifest,false);
 expect(layer!.tiles).toContain('rockexplorer-tile://raster/');expect(layer!.tiles).toContain('/vector-7/');expect(layer!.vectorSourceLayer).toBeUndefined();
});
