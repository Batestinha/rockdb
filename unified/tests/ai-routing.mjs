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
import './packages/ui/src/palettes/workspace.css'
import './packages/rock-app/src/shell.css'
const pt=location.search==='?pt'
import {useState} from 'react'
import {AdwaitaHeaderBar,AdwaitaWindowTitle,Button} from '@topomare/ui'
import {ArrowLeft,RefreshCw} from 'lucide-react'
import {aiTitle,aiView} from './packages/rock-app/src/ai-pages'
function Fixture(){
 const [stack,setStack]=useState([new URLSearchParams()])
 const params=stack.at(-1),t=(en,other)=>pt?other:en
 const navigate=(page,fields,replace)=>setStack(old=>[...(replace?old.slice(0,-1):old),new URLSearchParams(Object.entries(fields).filter(([,v])=>v!=null))])
 return <><AdwaitaHeaderBar start={<Button aria-label="Back" variant="text" icon={<ArrowLeft size={18}/>} onClick={()=>setStack(old=>old.length>1?old.slice(0,-1):old)} />} title={<AdwaitaWindowTitle title={aiTitle(aiView(params),t)}/>} end={<Button aria-label="Refresh" icon={<RefreshCw size={17}/>} form="ai-refresh" type="submit" variant="text"/>}/>
 <div className="rock-scroll"><App lang={pt?'pt-PT':'en'} t={t} params={params} navigate={navigate} access={{ingest:{configure:true}}}/></div></>
}
createRoot(document.querySelector('main')).render(<Fixture/>)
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
    audit: [{ at: 1767352200000, actor: 'test-operator', action: 'login', ref: 'a' }],
    history: [{ id: 2, at: 1767352200000, actor: 'test-operator', action: 'settings' }],
    availability: [{ task: 'draw', state: 'ready', at: 1767352200000 }],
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
        return route.fulfill({
          contentType: 'text/html',
          body:
            '<!doctype html><html data-theme="' +
            (pt ? 'dark' : 'light') +
            '"><style>*{box-sizing:border-box}body{margin:0}</style><main></main></html>',
        })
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
    const button = (name) => page.getByRole('button', { name, exact: true })
    const back = async () => button('Back').click()
    await button('Test Codex').waitFor()
    const fits = async () =>
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    for (const text of pt
      ? ['Modo e limites', 'Avaliações', 'Consumo', 'Processos', 'Histórico de configuração']
      : ['Mode and Limits', 'Benchmarks', 'Usage', 'Workers', 'Configuration History']) {
      await button(text).click()
      await fits()
      if (
        [
          'Usage',
          'Consumo',
          'Workers',
          'Processos',
          'Configuration History',
          'Histórico de configuração',
        ].includes(text)
      )
        await page.locator('.rs-ai').getByText(/2026/).first().waitFor()
      if (text === (pt ? 'Modo e limites' : 'Mode and Limits')) {
        const input = page.getByRole('spinbutton').first()
        await input.waitFor()
        assert.ok(await input.evaluate((el) => el.offsetWidth < el.closest('label').offsetWidth * 0.5))
        await input.fill('1')
        assert.equal(await button(pt ? 'Aplicar' : 'Apply').isEnabled(), true)
        await input.fill('0')
        assert.equal(await button(pt ? 'Aplicar' : 'Apply').isEnabled(), false)
      }
      await back()
    }
    await button('Test Codex').click()
    assert.equal(await page.getByRole('switch').count(), 1)
    await button(pt ? 'Modelos' : 'Models').click()
    await page.getByText(/test-model/).waitFor()
    await back()
    await back()
    await button(pt ? 'Regras por tarefa' : 'Task Rules').click()
    await button(pt ? 'Simular' : 'Preview').click()
    await page.getByText(/chosen-model/).waitFor()
    assert.deepEqual(actions, ['state', 'preview'])
    assert.equal(await button(pt ? 'Aplicar' : 'Apply').isEnabled(), false)
    await page.getByRole('checkbox').first().check()
    await button(pt ? 'Aplicar' : 'Apply').click()
    await page.waitForFunction(() => document.querySelector('.rs-ai[aria-busy="false"]'))
    await back()
    await button(pt ? 'Adicionar conta…' : 'Add Account…').click()
    await page.getByLabel(pt ? 'Nome da conta' : 'Account name').fill('Example')
    await page.getByLabel(pt ? 'Chave de API' : 'API key').fill('not-a-secret')
    await page.getByRole('button', { name: pt ? 'Adicionar' : 'Add', exact: true }).click()
    await page.waitForFunction(() => document.querySelector('[aria-busy="false"]'))
    assert.deepEqual(actions, ['state', 'preview', 'policy', 'state', 'connect', 'state'])
    assert.deepEqual(errors, [])
    await back()
    await button('Subscription').click()
    const sign = page.getByRole('button', { name: pt ? 'Iniciar sessão' : 'Sign In', exact: true })
    const link = page.getByRole('link', { name: pt ? 'Abrir fornecedor' : 'Open Provider' })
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
    await page.getByRole('button', { name: pt ? 'Modelos' : 'Models', exact: true }).waitFor()
    await page
      .getByRole('button', { name: pt ? 'Voltar a iniciar sessão' : 'Sign In Again', exact: true })
      .click()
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
