import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import assert from 'node:assert/strict'
const require = createRequire(import.meta.url)
const { build } = require('esbuild')
const { chromium } = require('playwright-core')
const root = fileURLToPath(new URL('../..', import.meta.url))
const output = await build({
  stdin: {
    resolveDir: root,
    loader: 'tsx',
    contents: `
import {createRoot} from 'react-dom/client'
import App from './packages/rock-app/src/AiRouting'
import './packages/ui/src/styles.css'
const pt=location.search==='?pt'
createRoot(document.querySelector('main')).render(<App lang={pt?'pt-PT':'en'} t={(en,other)=>pt?other:en} access={{ingest:{configure:true}}}/>)
`,
  },
  write: false,
  bundle: true,
  outdir: 'out',
  jsx: 'automatic',
  nodePaths: [
    join(root, 'unified/node_modules'),
    ...(process.env.NODE_PATH || '').split(':').filter(Boolean),
  ],
  alias: { '@topomare/ui': join(root, 'packages/ui/src/index.ts') },
  define: { 'process.env.NODE_ENV': '"production"' },
  loader: { '.ttf': 'empty', '.woff2': 'empty', '.woff': 'empty' },
})
const app = output.outputFiles.find((f) => f.path.endsWith('.js')).text
const css = output.outputFiles.find((f) => f.path.endsWith('.css')).text
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN || join(process.env.HOME, '.local/bin/chromium'),
  headless: true,
  args: ['--disable-background-networking'],
})
try {
  const account = {
    id: 'a',
    kind: 'subscription',
    label: 'Test Codex',
    provider: 'openai',
    models: [{ model: 'test-model', effort: 'high' }],
    endpoint: 'native',
    enabled: true,
    slots: 5,
  }
  const fixture = {
    rev: 2,
    config: {
      accounts: [account],
      mode: 'shadow',
      benchLimit: 0,
      limit: 0,
      benchCalls: 0,
      policies: {
        draw: { minimum: 'high', tier: 'frontier', effort: 'high', prefer: '', allow: [], limit: 0 },
      },
    },
    tasks: ['draw'],
    targets: [{ id: 'cloud', kind: 'api' }],
    audit: [],
    history: [],
    attempts: [],
    pauses: [],
    usage: [],
    grades: [],
  }
  for (const pt of [false, true]) {
    const page = await browser.newPage({ viewport: { width: pt ? 390 : 1100, height: 770 } })
    const errors = [],
      actions = []
    page.setDefaultTimeout(5000)
    page.on('pageerror', (err) => errors.push(err.message))
    await page.route('**/*', (route) => {
      if (route.request().isNavigationRequest())
        return route.fulfill({ contentType: 'text/html', body: '<main></main>' })
      if (!route.request().url().endsWith('/platform-api/v1/rockdb/ai-routing')) return route.abort()
      const op = route.request().postDataJSON().action
      actions.push(op)
      return route.fulfill({
        json:
          op === 'preview'
            ? {
                candidates: [
                  { ...account, model: 'chosen-model', effort: 'high', tier: 'frontier', cost: 0 },
                ],
              }
            : fixture,
      })
    })
    await page.goto('https://rock.invalid/' + (pt ? '?pt' : ''))
    await page.addStyleTag({ content: css })
    await page.addScriptTag({ content: app })
    await page.getByText(pt ? 'Guardar definições' : 'Save settings').waitFor()
    for (const text of pt
      ? ['Contas', 'Modelos', 'Avaliações', 'Consumo', 'Encaminhamento']
      : ['Accounts', 'Models', 'Benchmarks', 'Usage', 'Routing']) {
      await page.getByRole('button', { name: text, exact: true }).click()
      assert.deepEqual(errors, [])
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        true,
        text,
      )
    }
    await page.getByRole('button', { name: pt ? 'Simular' : 'Preview', exact: true }).click()
    await page.getByText(/chosen-model/).waitFor()
    assert.deepEqual(actions, ['state', 'preview'])
    await page.getByRole('button', { name: pt ? 'Guardar política' : 'Save policy', exact: true }).click()
    await page.waitForFunction(() => document.querySelector('[aria-busy="false"]'))
    await page.getByRole('button', { name: pt ? 'Contas' : 'Accounts', exact: true }).click()
    await page.getByLabel(pt ? 'Nome da conta' : 'Account name').fill('Example')
    await page.getByLabel(pt ? 'Chave de API' : 'API key').fill('not-a-secret')
    await page.getByRole('button', { name: pt ? 'Ligar' : 'Connect', exact: true }).click()
    await page.waitForFunction(() => document.querySelector('[aria-busy="false"]'))
    assert.deepEqual(actions, ['state', 'preview', 'policy', 'state', 'connect', 'state'])
    assert.deepEqual(errors, [])
    console.log(pt ? 'Portuguese mobile OK' : 'English desktop OK')
    await page.close()
  }
} finally {
  await browser.close()
}
