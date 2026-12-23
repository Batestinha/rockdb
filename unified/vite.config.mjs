import {offlineShell} from "./shell-build.mjs"
import {uiNotices} from "../packages/ui/src/asset-notices.ts"
import {defineConfig} from 'vite'
import react from '@vitejs/plugin-react'
import tailwind from '@tailwindcss/vite'
import {resolve} from 'node:path'
export default defineConfig({
  plugins:[react(),tailwind(),uiNotices(resolve('../packages/ui/src')),offlineShell()],
  resolve:{alias:{
    '@topomare/rockdev-contracts':resolve('modules/app/rockdev-offline-permit.ts'),
    '@topomare/rockdev-web-ui':resolve('modules/app/transport.ts'),
    '@rock/contract':resolve('modules/app/contract.ts'),
    '@rock/explorer':resolve('modules/explorer/index.tsx'),
    '@rock/development':resolve('modules/development/index.tsx'),
    '@rock/reader':resolve('modules/reader/index.tsx'),
    '@topomare/rockdb-web-ui':resolve('modules/app/transport.ts'),
    '@topomare/rockexplorer/map/offline-key':resolve('modules/app/offline-key.ts')
  }},
  build:{target:'es2022',reportCompressedSize:false}
})
