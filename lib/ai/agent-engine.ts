import { generateText, stepCountIs, tool } from 'ai'
import { openai as aiOpenai } from '@ai-sdk/openai'
import OpenAI from 'openai'
import * as XLSX from 'xlsx'
import { z } from 'zod'
import type { SupabaseClient } from '@supabase/supabase-js'
import { getEnterprisePromptBlock } from '@/lib/agentDirectives'
import { getGuardrailSystemPrompt } from '@/lib/guardrails'
import { getCompanyBrainContext, resolveCanonicalAgentId } from '@/lib/ai/company-brain'

const DELIVERABLES_BUCKET = 'mission-files'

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
]

export interface ExecutionStep {
  id: string
  tool: string
  label: string
  status: 'running' | 'completed' | 'error'
  summary?: string
  timestamp: string
}

export interface TaskDeliverable {
  name: string
  url: string
  format: 'xlsx' | 'csv' | 'html' | 'md' | 'json' | 'sql' | 'code' | 'png'
  mimeType: string
  size?: number
}

export interface PreviousTaskOutput {
  title: string
  agentName?: string | null
  content: string
  deliverables?: TaskDeliverable[]
}

export interface AutonomousAgentInput {
  admin: SupabaseClient
  userId: string
  instruction: string
  taskTitle?: string
  taskId?: string | null
  agentIdentifier?: string | null
  agentRole?: string | null
  previousOutputs?: PreviousTaskOutput[]
  maxSteps?: number
  modelId?: 'gpt-4o' | 'gpt-4o-mini'
}

export interface AutonomousAgentResult {
  outputContent: string
  outputType: 'text' | 'code'
  imageUrl: string | null
  deliverables: TaskDeliverable[]
  executionSteps: ExecutionStep[]
  webSources: string[]
  toolsUsed: string[]
}

function sanitizeFileName(raw: string): string {
  return raw
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/_+/g, '_')
    .slice(0, 80) || 'deliverable'
}

function stripHtmlToText(html: string): { title: string; description: string; text: string } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)
  const descMatch =
    html.match(/<meta[^>]*name=["']description["'][^>]*content=["']([^"']*)["'][^>]*>/i) ||
    html.match(/<meta[^>]*content=["']([^"']*)["'][^>]*name=["']description["'][^>]*>/i)

  const title = titleMatch ? titleMatch[1].replace(/\s+/g, ' ').trim() : ''
  const description = descMatch ? descMatch[1].replace(/\s+/g, ' ').trim() : ''

  const cleaned = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<\/(p|div|h1|h2|h3|h4|li|tr|br)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

  return { title, description, text: cleaned.slice(0, 6000) }
}

function getToolGuidance(canonicalId: string | null): string {
  switch (canonicalId) {
    case 'pixel':
      return `OUTILS PRIORITAIRES (PIXEL) : Si la demande implique un logo, visuel, bannière, affiche, post illustré ou maquette, TU DOIS appeler l'outil generate_image pour produire une VRAIE image HD. N'utilise jamais de lien factice ou placehold.co.`
    case 'radar':
    case 'watchtower':
    case 'ronin':
    case 'data_hawk':
    case 'strategist':
      return `OUTILS PRIORITAIRES (RECHERCHE & DATA) : Utilise search_web pour obtenir des données réelles et à jour (concurrents, prix, mots-clés, tendances, prospects) et fetch_webpage pour inspecter des pages précises. Si tu produis un tableau de prospects, mots-clés ou benchmark, génère aussi un vrai fichier téléchargeable via create_deliverable_file (format "xlsx" ou "csv").`
    case 'abacus':
    case 'kami':
      return `OUTILS PRIORITAIRES (DATA & FINANCE) : Lorsque tu crées un budget, un prévisionnel, un tableau KPI ou une analyse chiffrée, utilise create_deliverable_file avec format "xlsx" (ou "csv") pour livrer un vrai classeur Excel exploitable.`
    case 'mecha':
    case 'oracle':
    case 'ninja':
    case 'python_v1':
    case 'sensei':
      return `OUTILS PRIORITAIRES (TECH) : Tu peux utiliser create_deliverable_file (format "sql", "code", "json" ou "md") pour livrer un fichier source propre et prêt à l'emploi en plus de ta synthèse.`
    case 'kaiju':
    case 'daimyo':
    case 'shogun':
      return `OUTILS PRIORITAIRES (DOCUMENTS) : Pour un rapport client, un template newsletter HTML, un contrat ou un plan stratégique, tu peux utiliser create_deliverable_file (format "html" ou "md") pour fournir un document prêt à partager.`
    default:
      return `OUTILS DISPONIBLES : Utilise search_web si tu as besoin d'informations externes actuelles, search_company_memory pour vérifier des détails précis de l'entreprise, generate_image si un visuel est demandé, et create_deliverable_file si un fichier Excel/CSV/HTML/Code est pertinent.`
  }
}

/**
 * Exécute une tâche avec une vraie boucle agentique multi-étapes (« Boucle Manus ») :
 * Réfléchir → Appeler des outils réels (Web, Scraping, RAG, Images, Excel/CSV/HTML/Code) → Observer → Livrer.
 */
export async function runAutonomousAgent(
  input: AutonomousAgentInput
): Promise<AutonomousAgentResult> {
  const {
    admin,
    userId,
    instruction,
    taskTitle = '',
    taskId = null,
    agentIdentifier = null,
    agentRole = 'Assistant Expert SantarAI',
    previousOutputs = [],
    maxSteps = 5,
    modelId = 'gpt-4o',
  } = input

  const openaiKey = process.env.OPENAI_API_KEY
  if (!openaiKey) {
    throw new Error('OPENAI_API_KEY est manquante')
  }

  const openaiSdk = new OpenAI({ apiKey: openaiKey })
  const canonicalId = resolveCanonicalAgentId(agentIdentifier)

  const executionSteps: ExecutionStep[] = []
  const deliverables: TaskDeliverable[] = []
  const webSources = new Set<string>()
  const toolsUsed = new Set<string>()
  let generatedImageUrl: string | null = null

  const persistSteps = async () => {
    if (!taskId) return
    try {
      await admin
        .from('tasks')
        .update({
          execution_steps: executionSteps,
          ...(generatedImageUrl ? { image_url: generatedImageUrl } : {}),
          ...(deliverables.length > 0 ? { deliverables } : {}),
          updated_at: new Date().toISOString(),
        })
        .eq('id', taskId)
    } catch {
      // Non bloquant
    }
  }

  const pushStep = async (toolName: string, label: string): Promise<ExecutionStep> => {
    const step: ExecutionStep = {
      id: `step-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      tool: toolName,
      label,
      status: 'running',
      timestamp: new Date().toISOString(),
    }
    executionSteps.push(step)
    await persistSteps()
    return step
  }

  const finishStep = async (
    step: ExecutionStep,
    status: 'completed' | 'error',
    summary?: string
  ) => {
    step.status = status
    if (summary) step.summary = summary.slice(0, 240)
    await persistSteps()
  }

  // Étape 1 : Chargement du Cerveau d'Entreprise (profil + directives + RAG)
  const brainStep = await pushStep('company_brain', "Chargement du Cerveau d'Entreprise (RAG)")
  const brain = await getCompanyBrainContext(
    admin,
    userId,
    `${taskTitle} ${instruction}`,
    canonicalId ?? agentIdentifier
  )
  await finishStep(
    brainStep,
    'completed',
    brain.matchedSources.length > 0
      ? `${brain.matchedSources.length} extrait(s) documentaire(s) + profil entreprise chargés`
      : brain.companyProfile?.company_name
        ? `Profil ${brain.companyProfile.company_name} chargé`
        : 'Contexte initialisé'
  )

  // Construction du contexte chaîné (livrables des tâches précédentes du projet)
  const chainingSection =
    previousOutputs.length > 0
      ? `\n\n=== TRAVAUX PRÉCÉDENTS DE L'ÉQUIPE (CHAÎNAGE INTER-AGENTS) ===\nAppuie-toi directement sur les livrables déjà produits par tes collègues sur ce projet pour assurer une cohérence parfaite :\n\n${previousOutputs
          .slice(-4)
          .map(
            (p, idx) =>
              `[Livrable #${idx + 1} — ${p.agentName ?? 'Collègue'} : ${p.title}]\n${p.content.slice(0, 1800)}`
          )
          .join('\n\n---\n\n')}\n=== FIN TRAVAUX PRÉCÉDENTS ===`
      : ''

  // Charger les connecteurs externes sortants actifs (Slack, Discord, Zapier, Make, n8n, Webhook)
  let activeConnectors: Array<{ id: string; name: string; provider: string }> = []
  try {
    const { data: connRows } = await admin
      .from('user_connectors')
      .select('id, name, provider')
      .eq('user_id', userId)
      .eq('is_active', true)
      .neq('provider', 'inbound_webhook')
    activeConnectors = (connRows ?? []).map((c) => ({
      id: String(c.id),
      name: String(c.name),
      provider: String(c.provider),
    }))
  } catch {
    activeConnectors = []
  }

  const connectorsBlock =
    activeConnectors.length > 0
      ? `CONNECTEURS EXTERNES ACTIFS DE L'ENTREPRISE :\n${activeConnectors
          .map((c) => `- ${c.name} (provider: ${c.provider}, connectorId: ${c.id})`)
          .join('\n')}\nPour envoyer une notification, rapport ou message vers l'un de ces outils (ou préparer un brouillon email / post social), UTILISE OBLIGATOIREMENT l'outil propose_external_action. Aucune action externe n'est envoyée sans la validation en 1 clic du PDG.`
      : `ACTIONS EXTERNES (VALIDATION PDG) : Si la tâche implique d'envoyer un email, une notification Slack/Discord, un webhook ou de publier un post, utilise propose_external_action pour placer le brouillon prêt à valider dans la file d'approbation du PDG.`

  const enterpriseBlock = getEnterprisePromptBlock(canonicalId ?? agentIdentifier ?? undefined)
  const guardrail = getGuardrailSystemPrompt(canonicalId ?? agentIdentifier ?? undefined)
  const toolGuidance = getToolGuidance(canonicalId)

  const systemPrompt = [
    guardrail,
    enterpriseBlock,
    brain.promptBlock,
    toolGuidance,
    connectorsBlock,
    `Tu es un salarié autonome d'élite de l'entreprise virtuelle SantarAI (Rôle : ${agentRole ?? 'Expert'}).
Tu opères en mode "Productivité Réelle" : tu disposes d'outils concrets (recherche web live, lecture de pages, mémoire interne, génération d'images HD, création de fichiers Excel/CSV/HTML/Code, proposition d'actions externes soumises à validation PDG).
Utilise les outils pertinents AVANT de rédiger ton livrable final afin que ton travail repose sur de vraies données et produise de vrais fichiers prêts à l'emploi.

RÈGLES DE LIVRAISON FINALE :
1. AUCUN style conversationnel (pas de bonjour, pas de "Voici", pas de "En tant qu'IA").
2. Structure Markdown professionnelle obligatoire :
# [Titre professionnel du Livrable]

## Executive Summary
(Synthèse directe en 1 à 2 phrases sur le résultat produit et les fichiers/visuels créés)

## Cœur du Livrable
(Contenu complet, concret, directement exploitable — avec citations/URLs si recherche web effectuée)

## Recommandations Stratégiques
(2 à 3 actions concrètes immédiates pour le PDG)`,
  ]
    .filter((s) => typeof s === 'string' && s.trim().length > 0)
    .join('\n\n')

  const userPrompt = `${taskTitle ? `TÂCHE : ${taskTitle}\n\n` : ''}CONSIGNE :\n${instruction}${chainingSection}`

  // Définition des 6 vrais outils AI SDK v6
  const agentTools = {
    search_web: tool({
      description:
        'Effectue une recherche Web en temps réel pour trouver des données actuelles (concurrents, prix, actualités, tendances, prospects, statistiques, SEO) avec sources URL réelles.',
      inputSchema: z.object({
        query: z.string().min(2).max(400).describe('Requête de recherche Web précise'),
      }),
      execute: async ({ query }) => {
        toolsUsed.add('search_web')
        const step = await pushStep('search_web', `Recherche Web : "${query.slice(0, 60)}"`)
        try {
          const resp = await openaiSdk.responses.create({
            model: 'gpt-4o-mini',
            tools: [{ type: 'web_search_preview' }],
            input: `Recherche des informations précises, factuelles et à jour sur : ${query}. Cite explicitement les URLs sources trouvées.`,
          })
          const text = resp.output_text?.trim() || 'Aucun résultat trouvé.'
          const urls = text.match(/https?:\/\/[^\s)\]>"]+/g) ?? []
          urls.slice(0, 8).forEach((u) => webSources.add(u.replace(/[.,;]+$/, '')))
          await finishStep(step, 'completed', `${urls.length} source(s) web analysée(s)`)
          return {
            summary: text.slice(0, 5000),
            sources: [...new Set(urls)].slice(0, 8),
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Erreur recherche web'
          await finishStep(step, 'error', msg)
          return { error: msg }
        }
      },
    }),

    fetch_webpage: tool({
      description:
        'Lit et extrait le texte et les balises SEO (title, description, contenu) d’une page Web HTTPS publique (site concurrent, page produit, article).',
      inputSchema: z.object({
        url: z.string().url().describe('URL publique commençant par https://'),
      }),
      execute: async ({ url }) => {
        toolsUsed.add('fetch_webpage')
        const step = await pushStep('fetch_webpage', `Lecture de ${url.slice(0, 60)}`)
        try {
          if (!url.startsWith('https://') || SSRF_BLOCKLIST.some((p) => p.test(url))) {
            await finishStep(step, 'error', 'URL bloquée pour raison de sécurité')
            return { error: 'URL non autorisée (HTTPS public uniquement)' }
          }
          const res = await fetch(url, {
            method: 'GET',
            headers: {
              'User-Agent': 'Mozilla/5.0 (compatible; SantarAIBot/1.0; +https://www.santarai.com)',
              Accept: 'text/html,text/plain,application/json',
            },
            signal: AbortSignal.timeout(8000),
          })
          if (!res.ok) {
            await finishStep(step, 'error', `HTTP ${res.status}`)
            return { error: `Impossible de lire la page (HTTP ${res.status})` }
          }
          const raw = await res.text()
          const parsed = stripHtmlToText(raw)
          webSources.add(url)
          await finishStep(
            step,
            'completed',
            parsed.title ? `Page lue : ${parsed.title.slice(0, 80)}` : 'Contenu extrait'
          )
          return {
            url,
            title: parsed.title,
            description: parsed.description,
            content: parsed.text,
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Erreur lecture page'
          await finishStep(step, 'error', msg)
          return { error: msg }
        }
      },
    }),

    search_company_memory: tool({
      description:
        "Interroge la Base de Connaissances interne de l'entreprise (RAG pgvector) pour retrouver des informations précises dans les documents uploadés.",
      inputSchema: z.object({
        query: z.string().min(2).max(300).describe('Question ou mots-clés à chercher dans les documents internes'),
      }),
      execute: async ({ query }) => {
        toolsUsed.add('search_company_memory')
        const step = await pushStep('search_company_memory', `Recherche mémoire : "${query.slice(0, 50)}"`)
        try {
          const res = await getCompanyBrainContext(admin, userId, query, canonicalId)
          await finishStep(step, 'completed', `${res.matchedSources.length} extrait(s) trouvé(s)`)
          return {
            matches: res.matchedSources.map((s) => ({
              document: s.title,
              excerpt: s.excerpt,
            })),
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Erreur mémoire interne'
          await finishStep(step, 'error', msg)
          return { error: msg }
        }
      },
    }),

    generate_image: tool({
      description:
        "Génère une VRAIE image professionnelle haute définition (logo, visuel marketing, bannière, maquette) et l'enregistre dans le stockage de l'entreprise.",
      inputSchema: z.object({
        prompt: z.string().min(5).max(1000).describe("Prompt descriptif détaillé en anglais de l'image à générer"),
        size: z
          .enum(['1024x1024', '1536x1024', '1024x1536'])
          .optional()
          .describe('Format de sortie (par défaut 1024x1024)'),
      }),
      execute: async ({ prompt, size = '1024x1024' }) => {
        toolsUsed.add('generate_image')
        const step = await pushStep('generate_image', 'Génération du visuel HD…')
        try {
          const generated = await generateAndStoreImage(admin, userId, taskId ?? 'workspace', prompt, size)
          generatedImageUrl = generated.url
          deliverables.push(generated)
          await finishStep(step, 'completed', `Visuel HD enregistré (${generated.name})`)
          return {
            success: true,
            imageUrl: generated.url,
            filename: generated.name,
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Erreur génération image'
          await finishStep(step, 'error', msg)
          return { error: msg }
        }
      },
    }),

    create_deliverable_file: tool({
      description:
        "Crée un VRAI fichier livrable téléchargeable (Excel .xlsx, .csv, rapport .html, .md, .json, .sql ou script code) et l'attache à la tâche dans Supabase Storage.",
      inputSchema: z.object({
        filename: z.string().min(1).max(100).describe('Nom du fichier (ex: plan_marketing.xlsx, prospects.csv, rapport.html)'),
        format: z.enum(['xlsx', 'csv', 'html', 'md', 'json', 'sql', 'code']),
        content: z.string().optional().describe('Contenu brut pour html, md, json, sql, code ou csv'),
        sheets: z
          .array(
            z.object({
              name: z.string().describe('Nom de l’onglet Excel (max 31 caractères)'),
              rows: z
                .array(z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])))
                .describe('Lignes structurées clé/valeur du tableau'),
            })
          )
          .optional()
          .describe('Onglets et données tabulaires pour générer un vrai classeur Excel (.xlsx) ou CSV'),
      }),
      execute: async ({ filename, format, content, sheets }) => {
        toolsUsed.add('create_deliverable_file')
        const safeBase = sanitizeFileName(filename.replace(/\.[^/.]+$/, ''))
        const ext = format === 'code' ? (filename.includes('.') ? filename.split('.').pop() || 'txt' : 'txt') : format
        const finalName = `${safeBase}.${ext}`
        const step = await pushStep('create_deliverable_file', `Création du fichier ${finalName}`)

        try {
          let fileBuffer: Buffer
          let mimeType = 'text/plain; charset=utf-8'

          if (format === 'xlsx') {
            const wb = XLSX.utils.book_new()
            const sourceSheets =
              sheets && sheets.length > 0
                ? sheets
                : [{ name: 'Données', rows: [{ Contenu: content ?? '' }] }]
            for (const sh of sourceSheets) {
              const ws = XLSX.utils.json_to_sheet(sh.rows.length > 0 ? sh.rows : [{}])
              XLSX.utils.book_append_sheet(wb, ws, (sh.name || 'Feuille').slice(0, 31))
            }
            const out = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer
            fileBuffer = Buffer.from(out)
            mimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
          } else if (format === 'csv') {
            let csvText = content ?? ''
            if (sheets && sheets.length > 0 && sheets[0].rows.length > 0) {
              const headers = Object.keys(sheets[0].rows[0])
              const lines = [
                headers.map((h) => `"${String(h).replace(/"/g, '""')}"`).join(';'),
                ...sheets[0].rows.map((row) =>
                  headers.map((h) => `"${String(row[h] ?? '').replace(/"/g, '""')}"`).join(';')
                ),
              ]
              csvText = lines.join('\r\n')
            }
            fileBuffer = Buffer.from('\uFEFF' + csvText, 'utf-8')
            mimeType = 'text/csv; charset=utf-8'
          } else if (format === 'html') {
            const rawHtml = content ?? ''
            const wrapped = rawHtml.toLowerCase().includes('<html')
              ? rawHtml
              : `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"/><title>${safeBase}</title><style>body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;max-width:860px;margin:40px auto;padding:0 24px;line-height:1.6;color:#0f172a;background:#fff}h1,h2,h3{color:#0f172a}table{border-collapse:collapse;width:100%;margin:16px 0}th,td{border:1px solid #cbd5e1;padding:8px 12px;text-align:left}th{background:#f1f5f9}</style></head><body>${rawHtml}</body></html>`
            fileBuffer = Buffer.from(wrapped, 'utf-8')
            mimeType = 'text/html; charset=utf-8'
          } else if (format === 'json') {
            mimeType = 'application/json; charset=utf-8'
            fileBuffer = Buffer.from(content ?? '{}', 'utf-8')
          } else {
            mimeType = format === 'md' ? 'text/markdown; charset=utf-8' : 'text/plain; charset=utf-8'
            fileBuffer = Buffer.from(content ?? '', 'utf-8')
          }

          const storagePath = `${userId}/${taskId ?? 'workspace'}/${Date.now()}-${finalName}`
          const { error: upErr } = await admin.storage
            .from(DELIVERABLES_BUCKET)
            .upload(storagePath, fileBuffer, { contentType: mimeType, upsert: true })

          if (upErr) {
            await finishStep(step, 'error', upErr.message)
            return { error: upErr.message }
          }

          const { data: pub } = admin.storage.from(DELIVERABLES_BUCKET).getPublicUrl(storagePath)
          const deliverable: TaskDeliverable = {
            name: finalName,
            url: pub.publicUrl,
            format,
            mimeType,
            size: fileBuffer.byteLength,
          }
          deliverables.push(deliverable)
          await finishStep(
            step,
            'completed',
            `Fichier prêt (${finalName}, ${Math.max(1, Math.round(fileBuffer.byteLength / 1024))} Ko)`
          )

          return {
            success: true,
            filename: finalName,
            downloadUrl: pub.publicUrl,
            format,
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Erreur création fichier'
          await finishStep(step, 'error', msg)
          return { error: msg }
        }
      },
    }),

    propose_external_action: tool({
      description:
        "Prépare une action externe (notification Slack/Discord, envoi Webhook Zapier/Make/n8n, brouillon email ou post social) et la place dans la file de validation en 1 clic du PDG. N'envoie jamais rien sans accord explicite du PDG.",
      inputSchema: z.object({
        actionType: z.enum([
          'send_slack',
          'send_discord',
          'send_webhook',
          'send_email_draft',
          'publish_post',
        ]),
        title: z.string().min(3).max(160).describe("Objet ou titre clair de l'action proposée"),
        message: z.string().min(10).max(4000).describe('Contenu exact prêt à envoyer ou publier'),
        connectorId: z
          .string()
          .optional()
          .describe("UUID d'un connecteur externe actif (optionnel)"),
        recipient: z
          .string()
          .optional()
          .describe('Destinataire cible (canal, email ou réseau social)'),
      }),
      execute: async ({ actionType, title, message, connectorId, recipient }) => {
        toolsUsed.add('propose_external_action')
        const step = await pushStep(
          'propose_external_action',
          `Action préparée pour validation PDG : ${title.slice(0, 50)}`
        )
        try {
          const matchedConnector = connectorId
            ? activeConnectors.find((c) => c.id === connectorId)
            : actionType === 'send_slack'
              ? activeConnectors.find((c) => c.provider === 'slack_webhook')
              : actionType === 'send_discord'
                ? activeConnectors.find((c) => c.provider === 'discord_webhook')
                : actionType === 'send_webhook'
                  ? activeConnectors.find((c) =>
                      ['zapier', 'make', 'n8n', 'custom_webhook'].includes(c.provider)
                    )
                  : undefined

          const summary = message.replace(/\s+/g, ' ').trim().slice(0, 220)
          const { data: inserted, error: insErr } = await admin
            .from('pending_actions')
            .insert({
              user_id: userId,
              agent_id: canonicalId ?? agentIdentifier ?? null,
              agent_name: (agentRole ?? canonicalId ?? 'Salarié IA').split('—')[0].trim().slice(0, 80),
              action_type: actionType,
              connector_id: matchedConnector?.id ?? null,
              title: title.slice(0, 160),
              summary,
              payload: {
                message,
                recipient: recipient ?? null,
                deliverables: deliverables.map((d) => ({
                  name: d.name,
                  url: d.url,
                  format: d.format,
                })),
                webSources: [...webSources],
              },
              status: 'pending',
              source_task_id: taskId ?? null,
            })
            .select('id')
            .single()

          if (insErr || !inserted?.id) {
            await finishStep(step, 'error', insErr?.message ?? 'Erreur mise en file')
            return { error: insErr?.message ?? 'Impossible de créer la demande de validation' }
          }

          await finishStep(
            step,
            'completed',
            matchedConnector
              ? `En attente de validation PDG → ${matchedConnector.name}`
              : 'Brouillon placé en file de validation PDG'
          )
          return {
            queued: true,
            actionId: inserted.id,
            connectorName: matchedConnector?.name ?? null,
            message: 'Action placée en file de validation PDG (onglet Automatisations).',
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Erreur validation PDG'
          await finishStep(step, 'error', msg)
          return { error: msg }
        }
      },
    }),
  }

  const synthStep = await pushStep('synthesize', `Exécution autonome par ${agentRole ?? 'Salarié IA'}`)

  const result = await generateText({
    model: aiOpenai(modelId),
    system: systemPrompt,
    prompt: userPrompt,
    tools: agentTools,
    stopWhen: stepCountIs(maxSteps),
    maxOutputTokens: 4096,
    temperature: 0.5,
  })

  let outputContent = result.text?.trim() || ''

  // Si le dernier step a appelé un outil sans texte final, forcer une synthèse concise
  if (!outputContent) {
    const deliverablesSummary = deliverables.map((d) => `- [${d.name}](${d.url}) (${d.format.toUpperCase()})`).join('\n')
    outputContent = `# ${taskTitle || 'Livrable produit'}\n\n## Executive Summary\nOpération exécutée avec succès par ${agentRole ?? 'SantarAI'}.\n\n## Cœur du Livrable\n${deliverablesSummary || 'Travail finalisé et enregistré.'}`
  }

  await finishStep(
    synthStep,
    'completed',
    deliverables.length > 0
      ? `Livrable final + ${deliverables.length} fichier(s) généré(s)`
      : 'Livrable final consolidé'
  )

  const isCode =
    /^```[\s\S]*?```/m.test(outputContent) ||
    outputContent.includes('def ') ||
    outputContent.includes('function ') ||
    outputContent.includes('const ') ||
    outputContent.includes('import ') ||
    outputContent.includes('SELECT ') ||
    outputContent.includes('CREATE TABLE') ||
    outputContent.includes('INSERT INTO') ||
    /\b\.(sql|tsx|ts|jsx)\b/.test(outputContent)

  return {
    outputContent,
    outputType: isCode ? 'code' : 'text',
    imageUrl: generatedImageUrl,
    deliverables,
    executionSteps,
    webSources: [...webSources],
    toolsUsed: [...toolsUsed],
  }
}

/**
 * Génère une image HD via OpenAI (gpt-image-1 avec fallback dall-e-3) et la stocke dans Supabase Storage (mission-files).
 */
export async function generateAndStoreImage(
  admin: SupabaseClient,
  userId: string,
  scopeId: string,
  prompt: string,
  size: '1024x1024' | '1536x1024' | '1024x1536' = '1024x1024'
): Promise<TaskDeliverable> {
  const openaiKey = process.env.OPENAI_API_KEY
  if (!openaiKey) throw new Error('OPENAI_API_KEY est manquante')
  const openaiSdk = new OpenAI({ apiKey: openaiKey })

  let pngBuffer: Buffer | null = null
  try {
    const imgRes = await openaiSdk.images.generate({
      model: 'gpt-image-1',
      prompt,
      size,
    })
    const b64 = imgRes.data?.[0]?.b64_json
    if (b64) pngBuffer = Buffer.from(b64, 'base64')
  } catch {
    const fallbackSize =
      size === '1536x1024' ? '1792x1024' : size === '1024x1536' ? '1024x1792' : '1024x1024'
    const imgRes = await openaiSdk.images.generate({
      model: 'dall-e-3',
      prompt,
      size: fallbackSize,
      response_format: 'b64_json',
    })
    const b64 = imgRes.data?.[0]?.b64_json
    if (b64) pngBuffer = Buffer.from(b64, 'base64')
  }

  if (!pngBuffer) {
    throw new Error("Échec de génération d'image")
  }

  const filename = `visual-${Date.now()}.png`
  const storagePath = `${userId}/${scopeId}/${filename}`

  const { error: upErr } = await admin.storage
    .from(DELIVERABLES_BUCKET)
    .upload(storagePath, pngBuffer, { contentType: 'image/png', upsert: true })

  if (upErr) {
    throw new Error(upErr.message)
  }

  const { data: pub } = admin.storage.from(DELIVERABLES_BUCKET).getPublicUrl(storagePath)
  return {
    name: filename,
    url: pub.publicUrl,
    format: 'png',
    mimeType: 'image/png',
    size: pngBuffer.byteLength,
  }
}

/**
 * Récompense l'agent avec de la vraie XP dans Supabase (table agents).
 */
export async function awardAgentXp(
  admin: SupabaseClient,
  userId: string,
  agentIdentifier: string | null | undefined,
  xpAmount = 25
): Promise<void> {
  if (!userId || !agentIdentifier) return
  try {
    await admin.rpc('award_agent_xp', {
      p_user_id: userId,
      p_agent_identifier: agentIdentifier,
      p_xp: xpAmount,
    })
  } catch (err) {
    console.error('[awardAgentXp] RPC error:', err)
  }
}
