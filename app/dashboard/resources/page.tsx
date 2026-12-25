"use client"

import React, { useState, useEffect, useCallback } from "react"
import { useAuth } from "@/contexts/auth-context"
import { useLanguage } from "@/components/providers/LanguageProvider"
import { translations } from "@/lib/i18n"
import { supabase } from "@/lib/supabase/client"
import {
  FileText,
  Image as ImageIcon,
  File,
  Trash2,
  Upload,
  Loader2,
  Database,
  ExternalLink,
  Brain,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  Plus,
  Sparkles,
} from "lucide-react"
import { Card, CardContent, CardFooter } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { toast } from "sonner"
import { cn } from "@/lib/utils"

const BUCKET = "company_docs"

interface Resource {
  id: string
  title: string
  file_url: string
  file_type: string | null
  size: number | null
  created_at: string
  indexing_status?: string | null
  chunk_count?: number | null
  indexing_error?: string | null
}

function getFileIcon(type: string | null) {
  if (!type) return File
  const t = type.toLowerCase()
  if (t.includes("pdf") || t.includes("text") || t.includes("markdown")) return FileText
  if (t.includes("image") || t.includes("png") || t.includes("jpg") || t.includes("jpeg") || t.includes("webp") || t.includes("gif"))
    return ImageIcon
  return File
}

function formatSize(bytes: number | null): string {
  if (!bytes || bytes === 0) return "—"
  if (bytes < 1024) return `${bytes} o`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} Ko`
  return `${(bytes / (1024 * 1024)).toFixed(1)} Mo`
}

function truncate(str: string, max: number): string {
  if (!str || str.length <= max) return str
  const ext = str.includes(".") ? str.split(".").pop() ?? "" : ""
  const name = str.replace(/\.[^/.]+$/, "")
  const keep = max - ext.length - 4
  return keep > 0 ? `${name.slice(0, keep)}....${ext}` : str.slice(0, max)
}

export default function ResourcesPage() {
  const { currentLang } = useLanguage()
  const t = translations[currentLang] ?? translations.fr
  const { user } = useAuth()
  const [files, setFiles] = useState<Resource[]>([])
  const [uploading, setUploading] = useState(false)
  const [loading, setLoading] = useState(true)
  const [indexingIds, setIndexingIds] = useState<Set<string>>(new Set())

  // Note rapide directe dans le Cerveau d'Entreprise
  const [showNoteForm, setShowNoteForm] = useState(false)
  const [noteTitle, setNoteTitle] = useState("")
  const [noteContent, setNoteContent] = useState("")
  const [savingNote, setSavingNote] = useState(false)

  const loadResources = useCallback(async () => {
    if (!user?.id) return
    try {
      const { data, error } = await supabase
        .from("resources")
        .select("id, title, file_url, file_type, size, created_at, indexing_status, chunk_count, indexing_error")
        .eq("user_id", user.id)
        .order("created_at", { ascending: false })

      if (error) throw error
      setFiles((data ?? []) as Resource[])
    } catch (e: unknown) {
      console.error("Erreur chargement ressources:", e)
      const msg = e instanceof Error ? e.message : undefined
      toast.error((t as any).dashboard.resources.loadError, { description: msg })
      setFiles([])
    } finally {
      setLoading(false)
    }
  }, [user?.id, t])

  useEffect(() => {
    loadResources()
  }, [loadResources])

  const ingestResource = async (resourceId: string, silent = false) => {
    setIndexingIds((prev) => new Set(prev).add(resourceId))
    try {
      const res = await fetch("/api/resources/ingest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resourceId }),
      })
      const json = await res.json().catch(() => ({}))
      if (res.ok && json.ok) {
        if (!silent) {
          toast.success(
            json.status === "indexed"
              ? `Document indexé dans le Cerveau IA (${json.chunkCount ?? 0} segments)`
              : "Document enregistré (format non textuel)"
          )
        }
      } else if (!silent) {
        toast.error("Échec d'indexation IA", { description: json.error })
      }
    } catch (err) {
      if (!silent) {
        toast.error("Erreur réseau lors de l'indexation", {
          description: err instanceof Error ? err.message : undefined,
        })
      }
    } finally {
      setIndexingIds((prev) => {
        const next = new Set(prev)
        next.delete(resourceId)
        return next
      })
      loadResources()
    }
  }

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!user?.id) {
      toast.error((t as any).dashboard.resources.notConnected)
      return
    }
    const input = e.target
    const selected = input.files
    if (!selected || selected.length === 0) return

    setUploading(true)
    const insertedIds: string[] = []

    for (let i = 0; i < selected.length; i++) {
      const file = selected[i]
      const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_")
      const path = `${user.id}/${Date.now()}-${safeName}`

      try {
        const { error: uploadError } = await supabase.storage
          .from(BUCKET)
          .upload(path, file, { upsert: false })

        if (uploadError) throw uploadError

        const { data: urlData } = supabase.storage
          .from(BUCKET)
          .getPublicUrl(path)

        const fileUrl = urlData.publicUrl
        const fileType = file.type || "application/octet-stream"
        const size = file.size

        const { data: inserted, error: insertError } = await supabase
          .from("resources")
          .insert({
            user_id: user.id,
            title: file.name,
            file_url: fileUrl,
            file_type: fileType,
            size,
            indexing_status: "processing",
          })
          .select("id")
          .single()

        if (insertError) throw insertError
        if (inserted?.id) insertedIds.push(inserted.id)
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : (t as any).dashboard.resources.uploadFailed
        toast.error(`Échec: ${file.name}`, { description: msg })
      }
    }

    input.value = ""
    setUploading(false)

    if (insertedIds.length > 0) {
      toast.success(
        (t as any).dashboard.resources.filesAddedSuccess.replace("{count}", String(insertedIds.length)),
        { description: "Indexation vectorielle dans le Cerveau IA en cours…" }
      )
      await loadResources()
      await Promise.all(insertedIds.map((id) => ingestResource(id, true)))
      toast.success("Cerveau d'entreprise mis à jour — vos salariés peuvent lire ces documents.")
    }
  }

  const handleSaveNote = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!noteTitle.trim() || !noteContent.trim() || savingNote) return
    setSavingNote(true)
    try {
      const res = await fetch("/api/resources/ingest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: noteTitle.trim(),
          content: noteContent.trim(),
        }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok || !json.ok) {
        toast.error(json.error || "Impossible d'enregistrer cette note.")
        return
      }
      toast.success(`Note indexée dans le Cerveau IA (${json.chunkCount ?? 0} segments)`)
      setNoteTitle("")
      setNoteContent("")
      setShowNoteForm(false)
      loadResources()
    } catch {
      toast.error("Erreur réseau lors de l'enregistrement.")
    } finally {
      setSavingNote(false)
    }
  }

  const handleDelete = async (r: Resource) => {
    if (!user?.id) return
    if (!confirm((t as any).dashboard.resources.deleteConfirm)) return

    try {
      const pathMatch = r.file_url.match(/company_docs\/(.+)$/)
      const path = pathMatch?.[1]
      if (path) {
        await supabase.storage.from(BUCKET).remove([path])
      }
      const { error } = await supabase.from("resources").delete().eq("id", r.id)
      if (error) throw error
      toast.success((t as any).dashboard.resources.fileDeleted)
      loadResources()
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : undefined
      toast.error((t as any).dashboard.resources.deleteError, { description: msg })
    }
  }

  const indexedCount = files.filter((f) => f.indexing_status === "indexed").length

  return (
    <div className="min-h-screen space-y-8">
      <div className="flex flex-col md:flex-row md:items-end md:justify-between gap-4">
        <div>
          <h1 className="text-2xl md:text-3xl font-bold text-white flex items-center gap-3 mb-2">
            <Database className="h-8 w-8 text-cyan-400" />
            {(t as any).dashboard.resources.title}
          </h1>
          <p className="text-slate-400 text-sm">
            {(t as any).dashboard.resources.subtitle}
          </p>
        </div>
        <div className="flex items-center gap-3">
          <div className="inline-flex items-center gap-2 px-3 py-2 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-xs text-emerald-400 font-semibold">
            <Brain className="h-4 w-4" />
            <span>{indexedCount} / {files.length} indexé(s) RAG</span>
          </div>
          <Button
            type="button"
            onClick={() => setShowNoteForm((v) => !v)}
            className="bg-indigo-600 hover:bg-indigo-500 text-white gap-2"
          >
            <Plus className="h-4 w-4" />
            Ajouter une Note Métier
          </Button>
        </div>
      </div>

      {/* Formulaire Note Métier directe */}
      {showNoteForm && (
        <form
          onSubmit={handleSaveNote}
          className="rounded-2xl border border-indigo-500/30 bg-slate-900/70 p-6 space-y-4"
        >
          <div className="flex items-center gap-2 text-sm font-semibold text-indigo-300">
            <Sparkles className="h-4 w-4" />
            Injecter une connaissance directe dans le Cerveau IA (offres, tarifs, FAQ, charte, process)
          </div>
          <input
            type="text"
            value={noteTitle}
            onChange={(e) => setNoteTitle(e.target.value)}
            placeholder="Ex : Grille tarifaire 2026 / Argumentaire commercial / Charte éditoriale"
            className="w-full rounded-xl bg-slate-950 border border-slate-700 px-4 py-3 text-sm text-white placeholder:text-slate-500 focus:border-indigo-500 outline-none"
            required
          />
          <textarea
            value={noteContent}
            onChange={(e) => setNoteContent(e.target.value)}
            placeholder="Collez ici les informations clés que tous vos salariés IA doivent connaître…"
            rows={5}
            className="w-full rounded-xl bg-slate-950 border border-slate-700 px-4 py-3 text-sm text-white placeholder:text-slate-500 focus:border-indigo-500 outline-none resize-y"
            required
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => setShowNoteForm(false)}>
              Annuler
            </Button>
            <Button
              type="submit"
              disabled={savingNote || !noteTitle.trim() || !noteContent.trim()}
              className="bg-cyan-600 hover:bg-cyan-500 text-white gap-2"
            >
              {savingNote ? <Loader2 className="h-4 w-4 animate-spin" /> : <Brain className="h-4 w-4" />}
              Enregistrer & Indexer
            </Button>
          </div>
        </form>
      )}

      {/* Zone d'upload */}
      <div
        className={cn(
          "relative rounded-2xl border-2 border-dashed p-8 md:p-12 transition-all",
          "border-cyan-500/30 bg-slate-900/50 hover:border-cyan-400/50 hover:bg-slate-900/70",
          uploading && "opacity-70 pointer-events-none"
        )}
      >
        <input
          type="file"
          multiple
          onChange={handleUpload}
          disabled={uploading}
          className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
          aria-label={(t as any).dashboard.resources.uploadLabel}
        />
        <div className="flex flex-col items-center justify-center gap-3 text-center pointer-events-none">
          {uploading ? (
            <>
              <Loader2 className="h-12 w-12 text-cyan-400 animate-spin" />
              <p className="text-slate-300 font-medium">{(t as any).dashboard.resources.uploading}</p>
            </>
          ) : (
            <>
              <Upload className="h-12 w-12 text-cyan-400" />
              <p className="text-slate-300 font-medium">
                {(t as any).dashboard.resources.dropzone}
              </p>
              <p className="text-slate-500 text-xs">
                PDF, TXT, MD, CSV, JSON — extraits et indexés automatiquement (RAG) pour tous vos salariés IA
              </p>
            </>
          )}
        </div>
      </div>

      {/* Grille des fichiers */}
      <div>
        <h2 className="text-lg font-bold text-slate-300 uppercase tracking-wider mb-4">
          {(t as any).dashboard.resources.files} ({files.length})
        </h2>

        {loading ? (
          <div className="flex items-center justify-center py-16">
            <Loader2 className="h-8 w-8 animate-spin text-cyan-400" />
          </div>
        ) : files.length === 0 ? (
          <div className="rounded-2xl border border-slate-700 border-dashed p-12 text-center text-slate-500">
            <File className="mx-auto h-12 w-12 mb-4 opacity-50" />
            <p>{(t as any).dashboard.resources.noFiles}</p>
            <p className="text-sm mt-1">{(t as any).dashboard.resources.noFilesHint}</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
            {files.map((r) => {
              const Icon = getFileIcon(r.file_type)
              const isIndexing = indexingIds.has(r.id) || r.indexing_status === "processing"
              const isNote = r.file_url === "note://company-brain"
              return (
                <Card
                  key={r.id}
                  className="group border-slate-700 hover:border-cyan-500/30 transition-all overflow-hidden"
                >
                  <CardContent className="p-4 space-y-3">
                    <div className="flex items-start gap-3">
                      <div className="w-10 h-10 rounded-lg bg-cyan-500/20 border border-cyan-500/30 flex items-center justify-center shrink-0">
                        <Icon className="h-5 w-5 text-cyan-400" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="font-medium text-slate-200 truncate" title={r.title}>
                          {truncate(r.title, 28)}
                        </p>
                        <p className="text-xs text-slate-500 mt-0.5">
                          {isNote ? "Note texte" : formatSize(r.size)}
                        </p>
                      </div>
                    </div>

                    {/* Statut RAG */}
                    <div className="flex items-center justify-between text-[11px]">
                      {isIndexing ? (
                        <span className="inline-flex items-center gap-1 text-cyan-400">
                          <Loader2 className="h-3 w-3 animate-spin" />
                          Indexation IA…
                        </span>
                      ) : r.indexing_status === "indexed" ? (
                        <span className="inline-flex items-center gap-1 text-emerald-400">
                          <CheckCircle2 className="h-3 w-3" />
                          Indexé IA ({r.chunk_count ?? 1} seg.)
                        </span>
                      ) : r.indexing_status === "unsupported" ? (
                        <span className="text-slate-400">Référencé (titre)</span>
                      ) : r.indexing_status === "failed" ? (
                        <span className="inline-flex items-center gap-1 text-amber-400" title={r.indexing_error ?? ""}>
                          <AlertCircle className="h-3 w-3" />
                          Non indexé
                        </span>
                      ) : (
                        <span className="text-slate-500">En attente</span>
                      )}

                      {!isIndexing && r.indexing_status !== "unsupported" && (
                        <button
                          type="button"
                          onClick={() => ingestResource(r.id)}
                          className="inline-flex items-center gap-1 text-slate-400 hover:text-cyan-400 transition-colors"
                          title="Ré-indexer ce document"
                        >
                          <RefreshCw className="h-3 w-3" />
                          Indexer
                        </button>
                      )}
                    </div>
                  </CardContent>
                  <CardFooter className="p-2 pt-0 flex gap-1">
                    {!isNote ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="flex-1 text-cyan-400 hover:text-cyan-300 hover:bg-cyan-500/10"
                        asChild
                      >
                        <a href={r.file_url} target="_blank" rel="noopener noreferrer">
                          <ExternalLink className="h-4 w-4 mr-1" />
                          {(t as any).dashboard.resources.open}
                        </a>
                      </Button>
                    ) : (
                      <div className="flex-1 px-2 text-xs text-indigo-400 flex items-center gap-1">
                        <Brain className="h-3.5 w-3.5" /> Mémoire IA active
                      </div>
                    )}
                    <Button
                      variant="ghost"
                      size="icon"
                      className="text-slate-400 hover:text-red-400 hover:bg-red-500/10"
                      onClick={() => handleDelete(r)}
                      aria-label={(t as any).dashboard.resources.deleteAria}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </CardFooter>
                </Card>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
