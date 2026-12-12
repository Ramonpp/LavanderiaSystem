import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.105.1'

type PluggyEvent = {
  event: string
  eventId: string
  clientId?: string
  itemId?: string
  accountId?: string
  transactionIds?: string[]
  createdTransactionsLink?: string
  createdTransactionsLinkV2?: string
  [key: string]: unknown
}

type StoredEvent = {
  event_id: string
  event_type: string
  payload: PluggyEvent
  tentativas: number
}

type PluggyPage = {
  results?: Record<string, unknown>[]
  next?: string | null
}

declare const EdgeRuntime: {
  waitUntil(promise: Promise<unknown>): void
}

const JSON_HEADERS = { 'Content-Type': 'application/json; charset=utf-8' }
const PLUGGY_API_BASE = 'https://api.pluggy.ai'
const SIGNATURE_TOLERANCE_SECONDS = 5 * 60

let cachedApiKey: { value: string; expiresAt: number } | null = null

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS })
}

function getAdminClient(): SupabaseClient {
  const url = Deno.env.get('SUPABASE_URL')
  let secretKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')

  if (!secretKey) {
    const keyMap = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}') as Record<string, string>
    secretKey = keyMap.default
  }

  if (!url || !secretKey) throw new Error('Credenciais administrativas do Supabase não disponíveis')
  return createClient(url, secretKey, { auth: { persistSession: false, autoRefreshToken: false } })
}

function constantTimeEqual(left: string, right: string): boolean {
  const encoder = new TextEncoder()
  const a = encoder.encode(left)
  const b = encoder.encode(right)
  if (a.length !== b.length) return false

  let difference = 0
  for (let index = 0; index < a.length; index += 1) difference |= a[index] ^ b[index]
  return difference === 0
}

function parseSignatureHeader(header: string | null): { timestamp: string; signature: string } | null {
  if (!header) return null
  const parts = new Map(
    header.split(',').map((part) => {
      const separator = part.indexOf('=')
      return [part.slice(0, separator).trim(), part.slice(separator + 1).trim()]
    }),
  )
  const timestamp = parts.get('t')
  const signature = parts.get('v1')
  if (!timestamp || !signature || !/^[0-9]{1,12}$/.test(timestamp) || !/^[0-9a-f]{64}$/.test(signature)) return null
  return { timestamp, signature }
}

async function hmacHex(secret: string, message: string): Promise<string> {
  const encoder = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(message))
  return [...new Uint8Array(signature)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

async function verifyPluggySignature(rawBody: string, header: string | null): Promise<boolean> {
  const parsed = parseSignatureHeader(header)
  if (!parsed) return false

  const age = Math.abs(Math.floor(Date.now() / 1000) - Number(parsed.timestamp))
  if (age > SIGNATURE_TOLERANCE_SECONDS) return false

  const secrets = [
    Deno.env.get('PLUGGY_WEBHOOK_SIGNING_SECRET'),
    Deno.env.get('PLUGGY_WEBHOOK_SIGNING_SECRET_PREVIOUS'),
  ].map((secret) => secret?.trim()).filter((secret): secret is string => Boolean(secret))

  if (secrets.length === 0) throw new Error('PLUGGY_WEBHOOK_SIGNING_SECRET não configurado')

  for (const secret of secrets) {
    const expected = await hmacHex(secret, `${parsed.timestamp}.${rawBody}`)
    if (constantTimeEqual(expected, parsed.signature)) return true
  }
  return false
}

function assertExpectedClient(event: PluggyEvent): void {
  const expectedClientId = Deno.env.get('PLUGGY_CLIENT_ID')?.trim()
  if (event.clientId && expectedClientId && event.clientId !== expectedClientId) {
    throw new Error('clientId do evento não pertence a esta aplicação')
  }
}

function assertAllowedAccount(accountId: string | undefined): void {
  const configured = (Deno.env.get('PLUGGY_ACCOUNT_IDS') ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean)
  if (configured.length > 0 && (!accountId || !configured.includes(accountId))) {
    throw new Error('accountId não autorizado para conciliação')
  }
}

async function getPluggyApiKey(): Promise<string> {
  if (cachedApiKey && cachedApiKey.expiresAt > Date.now() + 60_000) return cachedApiKey.value

  const clientId = Deno.env.get('PLUGGY_CLIENT_ID')?.trim()
  const clientSecret = Deno.env.get('PLUGGY_CLIENT_SECRET')?.trim()
  if (!clientId || !clientSecret) throw new Error('PLUGGY_CLIENT_ID ou PLUGGY_CLIENT_SECRET não configurado')

  const response = await fetch(`${PLUGGY_API_BASE}/auth`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ clientId, clientSecret }),
  })
  if (!response.ok) {
    const errorText = await response.text()
    let detail = errorText.slice(0, 300)
    try {
      const parsed = JSON.parse(errorText) as { codeDescription?: string; message?: string }
      detail = [parsed.codeDescription, parsed.message].filter(Boolean).join(' - ') || detail
    } catch {
      // Mantém somente o corpo textual limitado, sem registrar credenciais enviadas.
    }
    throw new Error(`Falha ao autenticar na Pluggy: HTTP ${response.status}${detail ? ` - ${detail}` : ''}`)
  }

  const body = await response.json() as { apiKey?: string }
  if (!body.apiKey) throw new Error('A Pluggy não retornou apiKey')
  cachedApiKey = { value: body.apiKey, expiresAt: Date.now() + 110 * 60_000 }
  return body.apiKey
}

function validatePluggyUrl(rawUrl: string): URL {
  const url = new URL(rawUrl)
  if (url.protocol !== 'https:' || url.hostname !== 'api.pluggy.ai' || url.pathname !== '/v2/transactions') {
    throw new Error('URL de transações da Pluggy inválida ou obsoleta')
  }
  return url
}

async function fetchPluggyPage(url: URL, apiKey: string): Promise<PluggyPage> {
  const response = await fetch(url, { headers: { 'X-API-KEY': apiKey, Accept: 'application/json' } })
  if (!response.ok) throw new Error(`Falha ao consultar transações Pluggy: HTTP ${response.status}`)
  return await response.json() as PluggyPage
}

async function reconcileBatch(
  admin: SupabaseClient,
  transactions: Record<string, unknown>[],
  itemId?: string,
): Promise<void> {
  if (transactions.length === 0) return
  const { data, error } = await admin.rpc('pluggy_conciliar_transacoes', {
    p_transacoes: transactions,
    p_item_id: itemId ?? null,
  })
  if (error) throw error

  const result = data as { quantidade_erros?: number; erros?: unknown[] } | null
  if ((result?.quantidade_erros ?? 0) > 0) {
    throw new Error(`Falha ao conciliar ${result?.quantidade_erros} transação(ões)`)
  }
}

async function processCreatedEvent(admin: SupabaseClient, event: PluggyEvent, apiKey: string): Promise<void> {
  const rawLink = event.createdTransactionsLinkV2 ?? event.createdTransactionsLink
  if (!rawLink) throw new Error('Evento transactions/created sem link de transações')

  let nextUrl: URL | null = validatePluggyUrl(rawLink)
  let pages = 0
  while (nextUrl) {
    if (pages >= 50) throw new Error('Paginação Pluggy excedeu o limite de segurança')
    const page: PluggyPage = await fetchPluggyPage(nextUrl, apiKey)
    await reconcileBatch(admin, Array.isArray(page.results) ? page.results : [], event.itemId)
    nextUrl = page.next ? validatePluggyUrl(`${PLUGGY_API_BASE}/v2/transactions${page.next}`) : null
    pages += 1
  }
}

async function processUpdatedEvent(admin: SupabaseClient, event: PluggyEvent, apiKey: string): Promise<void> {
  if (!event.accountId || !Array.isArray(event.transactionIds)) {
    throw new Error('Evento transactions/updated sem accountId ou transactionIds')
  }

  for (let start = 0; start < event.transactionIds.length; start += 500) {
    const ids = event.transactionIds.slice(start, start + 500)
    const url = new URL(`${PLUGGY_API_BASE}/v2/transactions`)
    url.searchParams.set('accountId', event.accountId)
    url.searchParams.set('ids', ids.join(','))
    const page = await fetchPluggyPage(url, apiKey)
    await reconcileBatch(admin, Array.isArray(page.results) ? page.results : [], event.itemId)
  }
}

async function processDeletedEvent(admin: SupabaseClient, event: PluggyEvent): Promise<void> {
  const ids = Array.isArray(event.transactionIds) ? event.transactionIds : []
  const { error } = await admin.rpc('pluggy_marcar_transacoes_removidas', { p_ids: ids })
  if (error) throw error
}

async function processEvent(admin: SupabaseClient, stored: StoredEvent): Promise<void> {
  const event = stored.payload
  assertExpectedClient(event)
  assertAllowedAccount(event.accountId)

  if (event.event === 'transactions/deleted') {
    await processDeletedEvent(admin, event)
    return
  }

  const apiKey = await getPluggyApiKey()
  if (event.event === 'transactions/created') await processCreatedEvent(admin, event, apiKey)
  else if (event.event === 'transactions/updated') await processUpdatedEvent(admin, event, apiKey)
}

async function markProcessed(admin: SupabaseClient, eventId: string): Promise<void> {
  const { error } = await admin.from('pluggy_webhook_evento').update({
    status: 'processado',
    erro: null,
    proxima_tentativa_em: null,
    processado_em: new Date().toISOString(),
    atualizado_em: new Date().toISOString(),
  }).eq('event_id', eventId)
  if (error) throw error
}

async function markFailed(admin: SupabaseClient, stored: StoredEvent, error: unknown): Promise<void> {
  const retryMinutes = Math.min(60, 2 ** Math.min(stored.tentativas, 6))
  const message = error instanceof Error ? error.message : String(error)
  const { error: updateError } = await admin.from('pluggy_webhook_evento').update({
    status: 'erro',
    erro: message.slice(0, 2000),
    proxima_tentativa_em: new Date(Date.now() + retryMinutes * 60_000).toISOString(),
    atualizado_em: new Date().toISOString(),
  }).eq('event_id', stored.event_id)
  if (updateError) console.error('Falha ao registrar erro do evento Pluggy', updateError.message)
}

async function processPending(admin: SupabaseClient, limit = 10): Promise<void> {
  const { data, error } = await admin.rpc('pluggy_claim_eventos', { p_limite: limit })
  if (error) throw error

  for (const stored of (data ?? []) as StoredEvent[]) {
    try {
      await processEvent(admin, stored)
      await markProcessed(admin, stored.event_id)
    } catch (processingError) {
      console.error('Falha ao processar evento Pluggy', stored.event_id, processingError)
      await markFailed(admin, stored, processingError)
    }
  }
}

async function isValidWorkerRequest(admin: SupabaseClient, provided: string): Promise<boolean> {
  const { data, error } = await admin.from('pluggy_configuracao')
    .select('id')
    .eq('id', true)
    .eq('chave_cron', provided)
    .maybeSingle()
  if (error) throw error
  return Boolean(data)
}

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return jsonResponse({ error: 'Método não permitido' }, 405)

  let admin: SupabaseClient
  try {
    admin = getAdminClient()
  } catch (error) {
    console.error(error)
    return jsonResponse({ error: 'Configuração do servidor indisponível' }, 503)
  }

  const workerSecret = req.headers.get('x-pluggy-worker-secret')
  if (workerSecret) {
    try {
      if (!await isValidWorkerRequest(admin, workerSecret)) return jsonResponse({ error: 'Não autorizado' }, 401)

      const workerBody = await req.json().catch(() => ({})) as { action?: string }
      if (workerBody.action === 'health') {
        const clientId = Deno.env.get('PLUGGY_CLIENT_ID')?.trim() ?? ''
        const configured = {
          clientId: Boolean(clientId),
          clientSecret: Boolean(Deno.env.get('PLUGGY_CLIENT_SECRET')),
          signingSecret: Boolean(Deno.env.get('PLUGGY_WEBHOOK_SIGNING_SECRET')),
        }
        let pluggyAuth = false
        let authError: string | null = null
        if (configured.clientId && configured.clientSecret) {
          try {
            await getPluggyApiKey()
            pluggyAuth = true
          } catch (error) {
            authError = error instanceof Error ? error.message : String(error)
          }
        }
        return jsonResponse({
          ok: Object.values(configured).every(Boolean) && pluggyAuth,
          configured,
          clientIdFormat: {
            validUuid: /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(clientId),
            length: clientId.length,
          },
          pluggyAuth,
          authError,
        })
      }

      EdgeRuntime.waitUntil(processPending(admin, 10))
      return jsonResponse({ accepted: true }, 202)
    } catch (error) {
      console.error('Falha no worker Pluggy', error)
      return jsonResponse({ error: 'Falha temporária' }, 503)
    }
  }

  const rawBody = await req.text()
  try {
    const validSignature = await verifyPluggySignature(rawBody, req.headers.get('x-pluggy-signature'))
    if (!validSignature) return jsonResponse({ error: 'Assinatura inválida' }, 401)

    const configuredHeaderSecret = Deno.env.get('PLUGGY_WEBHOOK_HEADER_SECRET')
    if (configuredHeaderSecret && !constantTimeEqual(req.headers.get('x-lavanderia-webhook-secret') ?? '', configuredHeaderSecret)) {
      return jsonResponse({ error: 'Cabeçalho secreto inválido' }, 401)
    }

    const event = JSON.parse(rawBody) as PluggyEvent
    assertExpectedClient(event)
    if (!event.eventId || !event.event) return jsonResponse({ error: 'Evento inválido' }, 400)

    if (!['transactions/created', 'transactions/updated', 'transactions/deleted'].includes(event.event)) {
      return jsonResponse({ accepted: true, ignored: true })
    }

    const { error } = await admin.from('pluggy_webhook_evento').insert({
      event_id: event.eventId,
      event_type: event.event,
      item_id: event.itemId ?? null,
      account_id: event.accountId ?? null,
      payload: event,
    })

    if (error && error.code !== '23505') {
      console.error('Falha ao persistir evento Pluggy', error.message)
      return jsonResponse({ error: 'Falha temporária ao persistir evento' }, 503)
    }

    if (!error) EdgeRuntime.waitUntil(processPending(admin, 5))
    return jsonResponse({ accepted: true, duplicate: error?.code === '23505' }, error ? 200 : 202)
  } catch (error) {
    console.error('Falha ao receber webhook Pluggy', error)
    const message = error instanceof Error ? error.message : 'Falha inesperada'
    if (message.includes('não configurado')) return jsonResponse({ error: 'Integração ainda não configurada' }, 503)
    return jsonResponse({ error: 'Payload inválido' }, 400)
  }
})
