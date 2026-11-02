import {cp,mkdir} from 'node:fs/promises';
import {defineConfig} from 'vite';
/** The print map page ships inside the API image; it runs in the API's own renderer with no web container. */
const out='../../services/api/guidebook-map';
export default defineConfig({
  worker:{format:'es'},publicDir:false,
  build:{outDir:out,emptyOutDir:true,rollupOptions:{input:'guidebook-map.html'}},
  plugins:[{name:'guidebook-map-fonts',async closeBundle(){
    const fonts=out+'/map-assets/fonts/Noto Sans Regular';await mkdir(fonts,{recursive:true});
    await cp('public/map-assets/fonts/Noto Sans Regular',fonts,{recursive:true});
  }}],
});
