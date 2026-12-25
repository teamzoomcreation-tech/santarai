import { NextResponse } from 'next/server'
import { requireAuthenticatedUser } from '@/lib/supabase/api-auth'
import { supabaseAdmin } from '@/lib/supabase/supabase-admin'
import {
  chunkText,
  extractTextFromBuffer,
  formatVectorLiteral,
  generateEmbeddings,
} from '@/lib/ai/company-brain'

export const maxDuration = 60

const BUCKET = 'company_docs'
const MAX_EXTRACTED_TEXT_CHARS = 120_000

/**
 * Indexe une ressource dans le Cerveau d'Entreprise (RAG pgvector) :
 * - Soit { resourceId } : télécharge le fichier depuis Supabase Storage, extrait le texte (PDF/TXT/MD/CSV/JSON/code), découpe, génère les embeddings OpenAI et stocke dans resource_chunks.
 * - Soit { title, content } : crée directement une note texte dans resources + l'indexe.
 */
export async function POST(req: Request) {
  const auth = await requireAuthenticatedUser()
  if (auth.error) return auth.error
  const { user } = auth

  const body = await req.json().catch(() => null)
  if (!body || typeof body !== 'object') {
    return NextResponse.json({ error: 'Corps JSON invalide' }, { status: 400 })
  }

  let admin: ReturnType<typeof supabaseAdmin>
  try {
    admin = supabaseAdmin()
  } catch {
    return NextResponse.json({ error: 'Configuration Supabase manquante' }, { status: 500 })
  }

  const resourceIdInput = typeof body.resourceId === 'string' ? body.resourceId.trim() : null
  const noteTitle = typeof body.title === 'string' ? body.title.trim() : ''
  const noteContent = typeof body.content === 'string' ? body.content.trim() : ''

  try {
    let resourceId = resourceIdInput
    let extractedText = ''
    let supported = true

    if (!resourceId && noteTitle && noteContent) {
      // Création directe d'une note texte de connaissance entreprise
      const { data: created, error: createErr } = await admin
        .from('resources')
        .insert({
          user_id: user.id,
          title: noteTitle.slice(0, 200),
          file_url: 'note://company-brain',
          file_type: 'text/markdown',
          size: Buffer.byteLength(noteContent, 'utf-8'),
          indexing_status: 'processing',
        })
        .select('id')
        .single()

      if (createErr || !created?.id) {
        return NextResponse.json(
          { error: createErr?.message ?? 'Impossible de créer la note' },
          { status: 500 }
        )
      }
      resourceId = created.id
      extractedText = noteContent
    } else if (resourceId) {
      // Vérification stricte de propriété
      const { data: resource, error: resErr } = await admin
        .from('resources')
        .select('id, user_id, title, file_url, file_type, extracted_text')
        .eq('id', resourceId)
        .eq('user_id', user.id)
        .maybeSingle()

      if (resErr || !resource) {
        return NextResponse.json({ error: 'Ressource introuvable ou accès refusé' }, { status: 404 })
      }

      await admin
        .from('resources')
        .update({ indexing_status: 'processing', indexing_error: null })
        .eq('id', resourceId)

      if (resource.file_url === 'note://company-brain') {
        extractedText = resource.extracted_text ?? ''
      } else {
        const pathMatch = String(resource.file_url ?? '').match(/company_docs\/(.+)$/)
        const storagePath = pathMatch?.[1] ? decodeURIComponent(pathMatch[1]) : null
        if (!storagePath) {
          await admin
            .from('resources')
            .update({
              indexing_status: 'failed',
              indexing_error: 'Chemin Storage introuvable',
            })
            .eq('id', resourceId)
          return NextResponse.json({ error: 'Chemin de fichier introuvable' }, { status: 400 })
        }

        const { data: blob, error: dlErr } = await admin.storage.from(BUCKET).download(storagePath)
        if (dlErr || !blob) {
          await admin
            .from('resources')
            .update({
              indexing_status: 'failed',
              indexing_error: dlErr?.message ?? 'Téléchargement Storage impossible',
            })
            .eq('id', resourceId)
          return NextResponse.json(
            { error: dlErr?.message ?? 'Téléchargement impossible' },
            { status: 500 }
          )
        }

        const arrayBuffer = await blob.arrayBuffer()
        const extracted = await extractTextFromBuffer(
          new Uint8Array(arrayBuffer),
          resource.title,
          resource.file_type
        )
        extractedText = extracted.text
        supported = extracted.supported
      }
    } else {
      return NextResponse.json(
        { error: 'Fournissez resourceId ou (title + content)' },
        { status: 400 }
      )
    }

    if (!supported) {
      await admin
        .from('resources')
        .update({
          indexing_status: 'unsupported',
          indexing_error: 'Format non textuel (image ou binaire) — référencé uniquement par son titre.',
          indexed_at: new Date().toISOString(),
        })
        .eq('id', resourceId)

      return NextResponse.json({
        ok: true,
        resourceId,
        status: 'unsupported',
        chunkCount: 0,
      })
    }

    const trimmedText = extractedText.slice(0, MAX_EXTRACTED_TEXT_CHARS).trim()
    if (!trimmedText) {
      await admin
        .from('resources')
        .update({
          indexing_status: 'failed',
          indexing_error: 'Aucun texte extractible détecté dans ce document.',
        })
        .eq('id', resourceId)
      return NextResponse.json({
        ok: false,
        resourceId,
        status: 'failed',
        error: 'Aucun texte extractible détecté',
      })
    }

    const chunks = chunkText(trimmedText)
    let embeddings: number[][] = []
    if (process.env.OPENAI_API_KEY && chunks.length > 0) {
      embeddings = await generateEmbeddings(chunks)
    }

    // Remplacer les anciens chunks si ré-indexation
    await admin.from('resource_chunks').delete().eq('resource_id', resourceId)

    const chunkRows = chunks.map((content, idx) => ({
      resource_id: resourceId,
      user_id: user.id,
      chunk_index: idx,
      content,
      embedding: embeddings[idx] ? formatVectorLiteral(embeddings[idx]) : null,
    }))

    if (chunkRows.length > 0) {
      const { error: chunkErr } = await admin.from('resource_chunks').insert(chunkRows)
      if (chunkErr) {
        console.error('[api/resources/ingest] Chunk insert error:', chunkErr.message)
        await admin
          .from('resources')
          .update({
            extracted_text: trimmedText,
            indexing_status: 'failed',
            indexing_error: chunkErr.message,
          })
          .eq('id', resourceId)
        return NextResponse.json({ error: chunkErr.message }, { status: 500 })
      }
    }

    await admin
      .from('resources')
      .update({
        extracted_text: trimmedText,
        chunk_count: chunkRows.length,
        indexing_status: 'indexed',
        indexing_error: null,
        indexed_at: new Date().toISOString(),
      })
      .eq('id', resourceId)

    return NextResponse.json({
      ok: true,
      resourceId,
      status: 'indexed',
      chunkCount: chunkRows.length,
      charCount: trimmedText.length,
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : "Erreur lors de l'indexation"
    console.error('[api/resources/ingest] Exception:', err)
    if (resourceIdInput) {
      await admin
        .from('resources')
        .update({ indexing_status: 'failed', indexing_error: message })
        .eq('id', resourceIdInput)
    }
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
