import crypto from 'node:crypto'

export type ConnectorProvider =
  | 'slack_webhook'
  | 'discord_webhook'
  | 'zapier'
  | 'make'
  | 'n8n'
  | 'custom_webhook'
  | 'inbound_webhook'

export interface ConnectorRow {
  id: string
  user_id: string
  provider: ConnectorProvider
  name: string
  config: Record<string, unknown>
  is_active: boolean
  last_tested_at: string | null
  last_status: string | null
  created_at: string
  updated_at: string
}

export interface ConnectorDispatchPayload {
  title: string
  message: string
  agentName?: string
  deliverables?: Array<{ name: string; url: string; format?: string }>
  metadata?: Record<string, unknown>
}

export interface ConnectorDispatchResult {
  ok: boolean
  status: number
  statusText: string
  responseSnippet: string
}

const SSRF_BLOCKLIST = [
  /^https?:\/\/localhost/i,
  /^https?:\/\/127\./,
  /^https?:\/\/0\./,
  /^https?:\/\/10\./,
  /^https?:\/\/172\.(1[6-9]|2\d|3[01])\./,
  /^https?:\/\/192\.168\./,
  /^https?:\/\/169\.254\./,
  /^https?:\/\/::1/,
  /^https?:\/\/\[::1\]/,
  /^https?:\/\/metadata\./i,
  /^https?:\/\/\[fd[0-9a-f]{2}:/i,
  /^https?:\/\/\[fe80:/i,
]

export const OUTBOUND_PROVIDERS: ConnectorProvider[] = [
  'slack_webhook',
  'discord_webhook',
  'zapier',
  'make',
  'n8n',
  'custom_webhook',
]

export const ALL_PROVIDERS: ConnectorProvider[] = [
  ...OUTBOUND_PROVIDERS,
  'inbound_webhook',
]

export function validateSafeHttpsUrl(
  rawUrl: string
): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = String(rawUrl ?? '').trim()
  if (!trimmed) {
    return { ok: false, error: 'URL webhook requise.' }
  }
  if (!trimmed.startsWith('https://')) {
    return { ok: false, error: "L'URL doit obligatoirement commencer par https://." }
  }
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:') {
      return { ok: false, error: 'Protocole HTTPS requis.' }
    }
    const hostname = parsed.hostname.toLowerCase()
    if (
      hostname === 'localhost' ||
      hostname.endsWith('.local') ||
      hostname.endsWith('.internal') ||
      SSRF_BLOCKLIST.some((p) => p.test(trimmed))
    ) {
      return { ok: false, error: 'URL interne ou non autorisée (protection SSRF).' }
    }
    return { ok: true, url: parsed.toString() }
  } catch {
    return { ok: false, error: 'Format URL invalide.' }
  }
}

export function hashSecret(secret: string): string {
  return crypto.createHash('sha256').update(secret).digest('hex')
}

export function verifySecret(secret: string, storedHash: string): boolean {
  if (!secret || !storedHash) return false
  const candidateHex = hashSecret(secret)
  const a = Buffer.from(candidateHex, 'hex')
  const b = Buffer.from(storedHash, 'hex')
  if (a.length !== b.length) return false
  return crypto.timingSafeEqual(a, b)
}

export function generateInboundSecret(): {
  rawSecret: string
  secretHash: string
  secretPreview: string
} {
  const rawSecret = `snt_${crypto.randomBytes(24).toString('hex')}`
  const secretHash = hashSecret(rawSecret)
  const secretPreview = `${rawSecret.slice(0, 8)}…${rawSecret.slice(-4)}`
  return { rawSecret, secretHash, secretPreview }
}

/**
 * Formate et envoie une charge utile vers un connecteur externe sortant (Slack, Discord, Zapier, Make, n8n, Webhook).
 */
export async function dispatchToConnector(
  connector: Pick<ConnectorRow, 'provider' | 'name' | 'config'>,
  data: ConnectorDispatchPayload
): Promise<ConnectorDispatchResult> {
  if (connector.provider === 'inbound_webhook') {
    return {
      ok: false,
      status: 400,
      statusText: 'Un webhook entrant ne peut pas être utilisé pour un envoi sortant.',
      responseSnippet: '',
    }
  }

  const webhookUrlRaw =
    typeof connector.config?.webhookUrl === 'string' ? connector.config.webhookUrl : ''
  const urlCheck = validateSafeHttpsUrl(webhookUrlRaw)
  if (!urlCheck.ok) {
    return {
      ok: false,
      status: 400,
      statusText: urlCheck.error,
      responseSnippet: '',
    }
  }

  const deliverables = Array.isArray(data.deliverables) ? data.deliverables : []
  const deliverablesLinks = deliverables
    .filter((d) => d?.url)
    .map((d) => `• ${d.name || 'Fichier'} : ${d.url}`)
    .join('\n')

  let body: Record<string, unknown>
  if (connector.provider === 'slack_webhook') {
    const headerText = `${data.agentName ? `[${data.agentName}] ` : ''}${data.title}`.slice(0, 145)
    const mainText = (data.message || '').slice(0, 2800)
    const blocks: Array<Record<string, unknown>> = [
      {
        type: 'header',
        text: { type: 'plain_text', text: headerText, emoji: true },
      },
      {
        type: 'section',
        text: { type: 'mrkdwn', text: mainText || 'Nouveau livrable SantarAI.' },
      },
    ]
    if (deliverablesLinks) {
      blocks.push({
        type: 'section',
        text: { type: 'mrkdwn', text: `*Livrables joints :*\n${deliverablesLinks}` },
      })
    }
    blocks.push({
      type: 'context',
      elements: [{ type: 'mrkdwn', text: `Envoyé via *SantarAI* · ${connector.name}` }],
    })
    body = {
      text: `${headerText}\n${mainText}${deliverablesLinks ? `\n\n${deliverablesLinks}` : ''}`,
      blocks,
    }
  } else if (connector.provider === 'discord_webhook') {
    const description = [
      (data.message || '').slice(0, 3500),
      deliverablesLinks ? `\n\n**Livrables :**\n${deliverablesLinks}` : '',
    ]
      .join('')
      .slice(0, 4000)
    body = {
      username: data.agentName ? `SantarAI · ${data.agentName}` : 'SantarAI',
      embeds: [
        {
          title: data.title.slice(0, 250),
          description: description || 'Livrable généré par votre salarié IA.',
          color: 0x06b6d4,
          timestamp: new Date().toISOString(),
          footer: { text: `SantarAI · ${connector.name}` },
        },
      ],
    }
  } else {
    // Zapier, Make, n8n, custom_webhook
    body = {
      source: 'santarai',
      connectorName: connector.name,
      provider: connector.provider,
      title: data.title,
      agentName: data.agentName ?? 'SantarAI',
      message: data.message,
      deliverables,
      metadata: data.metadata ?? {},
      timestamp: new Date().toISOString(),
    }
  }

  try {
    const res = await fetch(urlCheck.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'SantarAI-Connector/1.0 (+https://www.santarai.com)',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    })
    const snippet = (await res.text().catch(() => '')).slice(0, 300)
    return {
      ok: res.ok,
      status: res.status,
      statusText: res.statusText || (res.ok ? 'OK' : 'HTTP Error'),
      responseSnippet: snippet,
    }
  } catch (err) {
    const isTimeout = err instanceof Error && err.name === 'TimeoutError'
    return {
      ok: false,
      status: isTimeout ? 504 : 500,
      statusText: isTimeout
        ? "Délai d'attente dépassé (10s)"
        : err instanceof Error
          ? err.message
          : 'Erreur réseau',
      responseSnippet: '',
    }
  }
}

/**
 * Retire les champs sensibles (secretHash) avant de renvoyer un connecteur au navigateur.
 */
export function sanitizeConnectorForClient(row: ConnectorRow): ConnectorRow {
  const safeConfig: Record<string, unknown> = { ...(row.config ?? {}) }
  delete safeConfig.secretHash
  return {
    ...row,
    config: safeConfig,
  }
}
