// Opt-in only. Run inside the leased RockDB browser container with fresh profiles.
// Start device flows only on disconnected accounts. Never authorize a provider,
// log URLs or codes, save browser state, or change configuration.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { login } from '../../scripts/e2e/browser.mjs'
import { ORIGIN } from '../../scripts/e2e/core.mjs'

const endpoint = '/platform-api/v1/rockdb/ai-routing'
const credentials = '/run/private/credentials'
const target = ORIGIN + '/?page=ai-routing'
let stage = 'start'
const pass = () => console.log('PASS', stage)
async function state(page, csrf = true) {
  return page.evaluate(
    async ({ endpoint, csrf }) => {
      const token = document.cookie
        .split(/;\s*/)
        .find((c) => /^(?:__Host-topomare-csrf|topomare_csrf)=/.test(c))
      if (!token) throw Error('Missing CSRF cookie')
      const headers = { 'content-type': 'application/json' }
      if (csrf) headers['x-topomare-csrf'] = decodeURIComponent(token.slice(token.indexOf('=') + 1))
      const res = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({ action: 'state' }),
        cache: 'no-store',
        referrerPolicy: 'strict-origin',
      })
      if (!res.ok) return { status: res.status, error: (await res.json()).error }
      const data = await res.json()
      return { status: res.status, rev: data.rev, mode: data.config.mode }
    },
    { endpoint, csrf },
  )
}
async function journey(browser, role) {
  const context = await browser.newContext({ locale: 'en-GB', viewport: { width: 1440, height: 960 } })
  try {
    const page = await context.newPage()
    page.setDefaultTimeout(25000)
    stage = role + ' Keycloak login and MFA'
    const session = await login(page, credentials, role)
    assert.ok(session.authenticated)
    pass()
    let errors = 0
    page.on('pageerror', () => errors++)
    stage = role + ' routing permissions'
    await page.goto(role === 'viewer' ? target : ORIGIN + '/?page=review', { waitUntil: 'domcontentloaded' })
    const result = await state(page)
    const panel = page.locator('.rs-ai')
    if (role === 'viewer') {
      assert.deepEqual(result, { status: 403, error: 'routing_denied' })
      await page.waitForURL((u) => u.origin === ORIGIN && u.searchParams.get('page') !== 'ai-routing')
      assert.equal(await panel.count(), 0)
      pass()
      return
    }
    assert.equal(result.status, 200)
    assert.equal(result.mode, 'shadow')
    await page.getByRole('button', { name: /^(AI Routing|Encaminhamento de IA)$/ }).click()
    await page.waitForURL((u) => u.searchParams.get('page') === 'ai-routing')
    await panel.getByRole('heading', { name: /^(Accounts|Contas)$/ }).waitFor()
    pass()
    stage = 'CSRF required'
    assert.deepEqual(await state(page, false), { status: 403, error: 'csrf_validation_failed' })
    pass()
    stage = 'settings navigation without changes'
    const back = page.locator('[data-keyboard-back]:visible').first()
    await panel.getByRole('button', { name: /^(Mode and Limits|Modo e limites)$/ }).click()
    assert.equal(await panel.getByRole('radio', { checked: true }).count(), 1)
    assert.equal(await panel.getByRole('spinbutton').count(), 3)
    await back.click()
    await panel.getByRole('heading', { name: /^(Accounts|Contas)$/ }).waitFor()
    pass()
    const records = []
    page.on('response', (resp) => {
      if (resp.url() === ORIGIN + endpoint)
        records.push([resp.request().postDataJSON().action, resp.status()])
    })
    for (const provider of ['openai', 'anthropic']) {
      const device = provider === 'openai'
      if (!device) await page.setViewportSize({ width: 390, height: 844 })
      stage = provider + ' disconnected account'
      const account = panel.locator('button[data-endpoint="' + provider + '-login"]')
      await account.click()
      const card = panel
      const manual = card.getByRole('button', { name: /^(Check Sign-In|Verificar sessão)$/ })
      const response = page.waitForResponse(
        (r) => r.url() === ORIGIN + endpoint && r.request().postDataJSON().action === 'status',
      )
      await manual.click()
      assert.equal((await response).status(), 200)
      const status = card.getByRole('status')
      await status.filter({ hasNotText: /Sign in to set up|Inicia sessão para configurar/ }).waitFor()
      // Leave an existing login and any provider credentials alone.
      if (
        !/^(Disconnected|Desligada|Sign-in failed|O início de sessão falhou)/.test(await status.innerText())
      )
        throw Error('Account already connected or in use')
      pass()
      records.length = 0
      stage = provider + ' sign-in button and automatic refresh'
      await card.getByRole('button', { name: /^(Sign In|Iniciar sessão)$/ }).click()
      const link = card.getByRole('link', { name: /^(Open Provider|Abrir fornecedor)$/ })
      await link.waitFor()
      assert.equal(records.filter(([action, code]) => action === 'login' && code === 200).length, 1)
      assert.ok(records.some(([action, code]) => action === 'status' && code === 200))
      assert.ok(records.every(([, code]) => code === 200))
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true)
      pass()
      stage = provider + ' authorization link and code controls'
      const url = new URL(await link.getAttribute('href'))
      assert.equal(url.protocol, 'https:')
      assert.ok(!url.username && !url.password && !url.port && !/%(?:07|1b)/i.test(url.href))
      if (device) {
        assert.equal(url.hostname, 'auth.openai.com')
        assert.equal(url.pathname, '/codex/device')
        assert.match(await card.locator('.rs-code').innerText(), /^[A-Z0-9]{4}-[A-Z0-9]{4,6}$/)
      } else {
        assert.ok(
          ['claude.com', 'claude.ai', 'console.anthropic.com', 'platform.claude.com'].includes(url.hostname),
        )
        for (const field of ['client_id', 'state', 'redirect_uri', 'code_challenge'])
          assert.ok(url.searchParams.getAll(field).length === 1 && url.searchParams.get(field))
        await card.locator('input[name=code][type=password]').waitFor()
      }
      pass()
      stage = provider + ' provider handoff'
      const [external] = await Promise.all([context.waitForEvent('page', { timeout: 25000 }), link.click()])
      try {
        await external.waitForLoadState('domcontentloaded', { timeout: 25000 })
        const dest = new URL(external.url())
        assert.equal(dest.protocol, 'https:')
        assert.ok(
          device
            ? /(^|\.)(openai\.com|chatgpt\.com)$/.test(dest.hostname)
            : /(^|\.)(claude\.com|claude\.ai|anthropic\.com)$/.test(dest.hostname),
        )
        assert.ok(await external.evaluate(() => window.opener === null && !document.referrer))
        const code = await external.evaluate(
          () => performance.getEntriesByType('navigation')[0]?.responseStatus,
        )
        console.log(provider, 'landing HTTP', Number(code))
        assert.ok(code >= 200 && code < 400)
        pass()
      } catch (error) {
        console.error('FAIL', stage, error.name)
        process.exitCode = 1
      } finally {
        await external.close()
      }
      await back.click()
      await account.waitFor()
    }
    stage = 'unchanged routing settings and clean browser'
    assert.deepEqual(await state(page), result)
    assert.equal(errors, 0)
    pass()
  } finally {
    await context.close()
  }
}

assert.equal(process.env.ROCKDB_AI_LIVE, 'cohort')
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
  headless: true,
  args: ['--disable-background-networking'],
})
try {
  for (const role of ['viewer', 'admin']) await journey(browser, role)
} catch (e) {
  // Assertion errors and browser exceptions can contain sign-in links.
  console.error('FAIL', stage, e.authStage || e.name)
  process.exitCode = 1
} finally {
  await browser.close()
}
