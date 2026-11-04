import wasmUrl from '@stadiamaps/ferrostar/ferrostar_bg.wasm?url';
import {createFerrostarLoader} from '@topomare/rockexplorer/map/ferrostar-loader';
/** Vite resolves the WebAssembly asset; the shared loader instantiates it once. */
export const loadFerrostar=createFerrostarLoader(wasmUrl);
