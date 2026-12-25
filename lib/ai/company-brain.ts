import OpenAI from 'openai'
import type { SupabaseClient } from '@supabase/supabase-js'
import { MARKET_CATALOG } from '@/lib/catalog'

const EMBEDDING_MODEL = 'text-embedding-3-small'
const MAX_CHUNKS_PER_DOC = 120

export interface CompanyProfileRow {
  user_id: string
  company_name: string
  email: string
  language: string
  website: string
  industry: string
  size: string
  pitch: string
  phone: string
  linkedin: string
  twitter: string
  instagram: string
  target_audience: string
  tone: string
  budget_alert_threshold: number
  notifications: Record<string, boolean>
  updated_at?: string
}

export interface MatchedSource {
  resourceId: string
  title: string
  similarity: number
  excerpt: string
}

export interface CompanyBrainContext {
  promptBlock: string
  companyProfile: CompanyProfileRow | null
  agentDirective: string | null
  matchedSources: MatchedSource[]
}

const TEXT_EXTENSIONS = new Set([
  'txt',
  'md',
  'markdown',
  'csv',
  'tsv',
  'json',
  'xml',
  'html',
  'htm',
  'yaml',
  'yml',
  'sql',
  'ts',
  'tsx',
  'js',
  'jsx',
  'py',
  'css',
  'env',
  'log',
])

export function resolveCanonicalAgentId(agentIdOrName?: string | null): string | null {
  if (!agentIdOrName) return null
  const clean = agentIdOrName.trim().toLowerCase()
  const match = MARKET_CATALOG.find(
    (a) => a.id.toLowerCase() === clean || a.name.toLowerCase() === clean
  )
  return match ? match.id : clean
}

/**
 * Extrait le texte lisible depuis un fichier (PDF, TXT, MD, CSV, JSON, code...).
 */
export async function extractTextFromBuffer(
  buffer: Uint8Array,
  fileName: string,
  mimeType?: string | null
): Promise<{ text: string; supported: boolean }> {
  const ext = fileName.includes('.') ? fileName.split('.').pop()?.toLowerCase() ?? '' : ''
  const mime = (mimeType ?? '').toLowerCase()

  if (ext === 'pdf' || mime.includes('pdf')) {
    const { extractText } = await import('unpdf')
    const result = await extractText(buffer, { mergePages: true })
    const raw = Array.isArray(result.text) ? result.text.join('\n\n') : String(result.text ?? '')
    const cleaned = raw.replace(/\u0000/g, '').trim()
    return { text: cleaned, supported: true }
  }

  if (
    TEXT_EXTENSIONS.has(ext) ||
    mime.startsWith('text/') ||
    mime.includes('json') ||
    mime.includes('csv') ||
    mime.includes('xml')
  ) {
    const decoded = new TextDecoder('utf-8', { fatal: false }).decode(buffer)
    const cleaned = decoded.replace(/\u0000/g, '').trim()
    return { text: cleaned, supported: true }
  }

  return { text: '', supported: false }
}

/**
 * Découpe un document en segments cohérents avec recouvrement pour préserver le contexte.
 */
export function chunkText(text: string, maxChars = 1200, overlap = 180): string[] {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  if (!normalized) return []
  if (normalized.length <= maxChars) return [normalized]

  const chunks: string[] = []
  let start = 0

  while (start < normalized.length && chunks.length < MAX_CHUNKS_PER_DOC) {
    let end = Math.min(start + maxChars, normalized.length)

    if (end < normalized.length) {
      const paragraphBreak = normalized.lastIndexOf('\n\n', end)
      const lineBreak = normalized.lastIndexOf('\n', end)
      const sentenceBreak = normalized.lastIndexOf('. ', end)

      if (paragraphBreak > start + maxChars * 0.5) {
        end = paragraphBreak + 2
      } else if (lineBreak > start + maxChars * 0.5) {
        end = lineBreak + 1
      } else if (sentenceBreak > start + maxChars * 0.5) {
        end = sentenceBreak + 2
      }
    }

    const slice = normalized.slice(start, end).trim()
    if (slice) chunks.push(slice)

    if (end >= normalized.length) break
    start = Math.max(end - overlap, start + 1)
  }

  return chunks
}

export function formatVectorLiteral(embedding: number[]): string {
  return `[${embedding.join(',')}]`
}

/**
 * Génère les vecteurs d'embeddings OpenAI par lots.
 */
export async function generateEmbeddings(texts: string[]): Promise<number[][]> {
  const apiKey = process.env.OPENAI_API_KEY
  if (!apiKey || texts.length === 0) return []

  const openai = new OpenAI({ apiKey })
  const batchSize = 64
  const allEmbeddings: number[][] = []

  for (let i = 0; i < texts.length; i += batchSize) {
    const batch = texts.slice(i, i + batchSize).map((t) => t.slice(0, 8000))
    const res = await openai.embeddings.create({
      model: EMBEDDING_MODEL,
      input: batch,
    })
    for (const item of res.data) {
      allEmbeddings.push(item.embedding)
    }
  }

  return allEmbeddings
}

/**
 * Enregistre une écriture comptable persistée dans public.transactions (service_role).
 */
export async function recordTransaction(
  admin: SupabaseClient,
  params: {
    userId: string
    amount: number
    type: 'CREDIT' | 'DEBIT'
    description: string
    reference?: string | null
    metadata?: Record<string, unknown>
  }
): Promise<void> {
  try {
    const safeAmount = Math.max(0, Math.round(params.amount))
    if (!params.userId || safeAmount === 0) return

    const { error } = await admin.from('transactions').insert({
      user_id: params.userId,
      amount: safeAmount,
      type: params.type,
      description: params.description.slice(0, 500),
      reference: params.reference ?? null,
      metadata: params.metadata ?? {},
    })
    if (error) {
      console.error('[recordTransaction] Insert failed:', error.message)
    }
  } catch (err) {
    console.error('[recordTransaction] Exception:', err)
  }
}

/**
 * Charge le Cerveau d'Entreprise complet pour une requête IA :
 * 1. Profil entreprise persisté (identite, pitch, cible, ton, site, réseaux)
 * 2. Directives personnalisées de l'agent (si définies par le PDG)
 * 3. Passages les plus pertinents des documents uploadés (recherche vectorielle pgvector + fallback texte)
 */
export async function getCompanyBrainContext(
  admin: SupabaseClient,
  userId: string,
  query: string,
  agentId?: string | null
): Promise<CompanyBrainContext> {
  const canonicalAgentId = resolveCanonicalAgentId(agentId)

  const [profileRes, directiveRes, resourcesRes] = await Promise.all([
    admin.from('company_profiles').select('*').eq('user_id', userId).maybeSingle(),
    canonicalAgentId
      ? admin
          .from('agent_directives')
          .select('directives')
          .eq('user_id', userId)
          .eq('agent_id', canonicalAgentId)
          .maybeSingle()
      : Promise.resolve({ data: null }),
    admin
      .from('resources')
      .select('id, title, file_type, extracted_text, indexing_status, chunk_count')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(20),
  ])

  const companyProfile = (profileRes.data as CompanyProfileRow | null) ?? null
  const agentDirective =
    typeof directiveRes?.data?.directives === 'string' && directiveRes.data.directives.trim()
      ? directiveRes.data.directives.trim()
      : null

  const resources = (resourcesRes.data ?? []) as Array<{
    id: string
    title: string
    file_type: string | null
    extracted_text: string | null
    indexing_status: string | null
    chunk_count: number | null
  }>

  const matchedSources: MatchedSource[] = []

  // Recherche sémantique pgvector si des chunks sont indexés
  const hasIndexedChunks = resources.some((r) => (r.chunk_count ?? 0) > 0)
  if (hasIndexedChunks && query.trim().length > 2 && process.env.OPENAI_API_KEY) {
    try {
      const [queryEmbedding] = await generateEmbeddings([query.trim().slice(0, 2000)])
      if (queryEmbedding?.length === 1536) {
        const { data: matches, error: matchErr } = await admin.rpc('match_resource_chunks', {
          p_user_id: userId,
          p_query_embedding: formatVectorLiteral(queryEmbedding),
          p_match_count: 6,
          p_match_threshold: 0.2,
        })
        if (!matchErr && Array.isArray(matches)) {
          for (const m of matches as Array<{
            resource_id: string
            resource_title: string
            content: string
            similarity: number
          }>) {
            matchedSources.push({
              resourceId: m.resource_id,
              title: m.resource_title,
              similarity: Number(m.similarity ?? 0),
              excerpt: String(m.content ?? '').trim(),
            })
          }
        }
      }
    } catch (err) {
      console.error('[company-brain] Semantic search error (fallback texte):', err)
    }
  }

  // Fallback : si la recherche vectorielle n'a rien renvoyé mais qu'il existe du texte extrait
  if (matchedSources.length === 0) {
    const withText = resources.filter((r) => r.extracted_text && r.extracted_text.trim().length > 0)
    let remainingBudget = 4500
    for (const doc of withText.slice(0, 4)) {
      if (remainingBudget <= 200) break
      const snippet = doc.extracted_text!.trim().slice(0, Math.min(1400, remainingBudget))
      remainingBudget -= snippet.length
      matchedSources.push({
        resourceId: doc.id,
        title: doc.title,
        similarity: 0.5,
        excerpt: snippet,
      })
    }
  }

  const sections: string[] = []

  if (companyProfile) {
    const profileLines: string[] = []
    if (companyProfile.company_name) profileLines.push(`- Entreprise : ${companyProfile.company_name}`)
    if (companyProfile.industry) profileLines.push(`- Secteur : ${companyProfile.industry}`)
    if (companyProfile.size) profileLines.push(`- Taille : ${companyProfile.size}`)
    if (companyProfile.website) profileLines.push(`- Site web : ${companyProfile.website}`)
    if (companyProfile.pitch) profileLines.push(`- Proposition de valeur / Pitch : ${companyProfile.pitch}`)
    if (companyProfile.target_audience) profileLines.push(`- Public cible (ICP) : ${companyProfile.target_audience}`)
    if (companyProfile.tone) profileLines.push(`- Ton éditorial souhaité : ${companyProfile.tone}`)
    const socials = [
      companyProfile.linkedin ? `LinkedIn: ${companyProfile.linkedin}` : null,
      companyProfile.twitter ? `X/Twitter: ${companyProfile.twitter}` : null,
      companyProfile.instagram ? `Instagram: ${companyProfile.instagram}` : null,
    ].filter(Boolean)
    if (socials.length > 0) profileLines.push(`- Réseaux : ${socials.join(' | ')}`)

    if (profileLines.length > 0) {
      sections.push(`IDENTITÉ DE L'ENTREPRISE CLIENTE :\n${profileLines.join('\n')}`)
    }
  }

  if (agentDirective) {
    sections.push(`DIRECTIVES SPÉCIFIQUES DU PDG POUR TON POSTE :\n${agentDirective}`)
  }

  if (matchedSources.length > 0) {
    const docsText = matchedSources
      .map((s, idx) => `[Document ${idx + 1} — ${s.title}]\n${s.excerpt}`)
      .join('\n\n---\n\n')
    sections.push(
      `BASE DE CONNAISSANCES INTERNE (EXTRAITS PERTINENTS) :\nAppuie-toi prioritairement sur ces documents réels de l'entreprise pour personnaliser ton livrable (chiffres, produits, charte, process) :\n\n${docsText}`
    )
  } else if (resources.length > 0) {
    sections.push(
      `DOCUMENTS RÉFÉRENCÉS EN BIBLIOTHÈQUE :\n${resources
        .slice(0, 10)
        .map((r) => `- ${r.title} (${r.file_type || 'fichier'})`)
        .join('\n')}`
    )
  }

  const promptBlock =
    sections.length > 0
      ? `=== CERVEAU D'ENTREPRISE (MÉMOIRE COMMUNE) ===\n${sections.join('\n\n')}\n=== FIN CERVEAU D'ENTREPRISE ===`
      : ''

  return {
    promptBlock,
    companyProfile,
    agentDirective,
    matchedSources,
  }
}
