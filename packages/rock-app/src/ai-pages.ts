import type { Context } from './contract'
const titles = {
  home: ['AI Routing', 'Encaminhamento de IA'],
  account: ['Account', 'Conta'],
  add: ['Add Account', 'Adicionar conta'],
  mode: ['Mode and Limits', 'Modo e limites'],
  models: ['Models', 'Modelos'],
  rules: ['Task Rules', 'Regras por tarefa'],
  benchmarks: ['Benchmarks', 'Avaliações'],
  workers: ['Workers', 'Processos'],
  history: ['Configuration History', 'Histórico de configuração'],
  usage: ['Usage', 'Consumo'],
} as const
export type AiView = keyof typeof titles
export function aiView(params: URLSearchParams): AiView {
  const key = params.get('aiView')
  return key && Object.hasOwn(titles, key) ? (key as AiView) : 'home'
}
export function aiTitle(key: AiView, t: Context['t']) {
  const [en, pt] = titles[key]
  return t(en, pt)
}
