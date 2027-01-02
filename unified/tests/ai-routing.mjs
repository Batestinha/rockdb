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
      accounts: [account, { ...account, label: 'Subscription', id: 'extra', endpoint: 'openai-login' }],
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
    Object.assign(
      fixture.config.accounts[1],
      pt ? { provider: 'anthropic', endpoint: 'anthropic-login' } : {},
    )
    const page = await browser.newPage({ viewport: { width: pt ? 390 : 1100, height: 770 } })
    const errors = [],
      actions = []
    let checks = 0,
      submitted = false,
      logins = 0
    const url = pt
      ? 'https://claude.com/cai/oauth/authorize?state=fixture'
      : 'https://auth.openai.com/codex/device'
    page.setDefaultTimeout(7000)
    page.on('pageerror', (err) => errors.push(err.message))
    await page.route('**/*', (route) => {
      if (route.request().isNavigationRequest())
        return route.fulfill({ contentType: 'text/html', body: '<main></main>' })
      if (!route.request().url().endsWith('/platform-api/v1/rockdb/ai-routing')) return route.abort()
      const op = route.request().postDataJSON().action
      actions.push(op)
      if (['login', 'status', 'code'].includes(op)) {
        const data = route.request().postDataJSON()
        assert.equal(data.account, 'extra')
        assert.equal(data.rev, 2)
        if (op === 'login') {
          logins++
          if (logins === 2) return route.fulfill({ json: { state: 'failed' } })
          if (logins === 3) return route.fulfill({ status: 409, json: { error: 'routing_conflict' } })
          return route.fulfill({ json: { state: 'pending' } })
        }
        if (op === 'code') {
          assert.equal(data.code, 'fixture')
          submitted = true
        }
        if (op === 'status') checks++
        const done = pt ? submitted && op === 'status' : checks > 1
        return route.fulfill({
          json: done
            ? { state: 'connected' }
            : { state: 'pending', url, needsCode: pt, code: pt ? undefined : 'ABCD-12345' },
        })
      }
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
    const sign = page.getByRole('button', { name: pt ? 'Iniciar sessão' : 'Sign in', exact: true })
    const link = page.getByRole('link', { name: pt ? 'Abrir fornecedor' : 'Open provider' })
    await sign.click()
    await page
      .getByText(pt ? 'A preparar a ligação para iniciar sessão…' : 'Preparing the sign-in link…')
      .waitFor()
    await link.waitFor()
    assert.equal(await link.getAttribute('href'), url)
    assert.equal(await link.getAttribute('target'), '_blank')
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true)
    if (pt) {
      const field = page.getByLabel('Código de acesso')
      await field.fill('fixture')
      await page.getByRole('button', { name: 'Enviar código' }).click()
    } else await page.getByText('ABCD-12345', { exact: true }).waitFor()
    await page
      .getByRole('status')
      .filter({ hasText: pt ? 'Ligada' : 'Connected' })
      .waitFor()
    assert.equal(await link.count(), 0)
    assert.equal(logins, 1)
    assert.equal(checks, 2)
    assert.equal(submitted, pt)
    await sign.click()
    await page.getByText(/Sign-in failed|sessão falhou/).waitFor()
    await sign.click()
    await page.getByText(/Settings changed|definições mudaram/).waitFor()
    assert.deepEqual(errors, [])
    console.log(pt ? 'Portuguese mobile OK' : 'English desktop OK')
    await page.close()
  }
} finally {
  await browser.close()
}
