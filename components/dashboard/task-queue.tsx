"use client"

import { useState } from "react"
import Link from "next/link"
import { Clock, PlayCircle, Loader2, FolderKanban, Play } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { useLanguage } from "@/components/providers/LanguageProvider"
import { translations } from "@/lib/i18n"
import type { LiveTaskQueueItem } from "@/app/api/hq/live-state/route"

interface TaskQueueProps {
  tasks?: LiveTaskQueueItem[]
  onRefresh?: () => void
}

export function TaskQueue({ tasks = [], onRefresh }: TaskQueueProps) {
  const { currentLang } = useLanguage()
  const t = translations[currentLang] ?? translations.fr
  const [executingId, setExecutingId] = useState<string | null>(null)

  const handleRunTask = async (task: LiveTaskQueueItem) => {
    setExecutingId(task.id)
    toast.info(`${task.agentName} exécute « ${task.title} »…`)
    try {
      const res = await fetch("/api/tasks/execute", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          taskId: task.id,
          instruction: task.title,
          agentRole: task.agentRole || task.agentName,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(data.error ?? "Erreur lors de l'exécution de la tâche.")
        return
      }
      toast.success(`Livrable terminé par ${task.agentName} (+25 XP) !`)
      onRefresh?.()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Erreur réseau")
    } finally {
      setExecutingId(null)
    }
  }

  return (
    <div className="bg-gray-900/50 border border-cyan-500/20 rounded-xl p-5 flex flex-col">
      <div className="flex items-center justify-between mb-4 shrink-0">
        <div>
          <h3 className="text-base font-semibold text-foreground">{t.dashboard.taskQueue.title}</h3>
          <p className="text-xs text-muted-foreground mt-0.5">
            {tasks.length} {tasks.length > 1 ? t.dashboard.taskQueue.activeTasksPlural : t.dashboard.taskQueue.activeTasks} (synchronisées Supabase)
          </p>
        </div>
        <Link
          href="/dashboard/projects"
          className="text-xs text-cyan-400 hover:text-cyan-300 font-medium flex items-center gap-1"
        >
          <FolderKanban className="h-3.5 w-3.5" />
          Voir les projets
        </Link>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
        {tasks.length === 0 ? (
          <div className="col-span-full py-8 text-center">
            <p className="text-sm text-muted-foreground">
              {t.dashboard.taskQueue.noTasks}
              <br />
              <span className="text-xs">
                Lancez un projet via la barre SantarAI, la Salle de Réunion Comex ou programmez une Routine 24/7.
              </span>
            </p>
          </div>
        ) : (
          tasks.slice(0, 6).map((task) => {
            const isRunning = task.status === "in_progress" || task.status === "working"
            const isBusy = executingId === task.id
            return (
              <div
                key={task.id}
                className={cn(
                  "border-l-4 rounded-lg p-3.5 bg-gray-800/50 transition-all hover:bg-gray-800/80 flex flex-col gap-2",
                  isRunning
                    ? "border-cyan-400 bg-cyan-950/25"
                    : "border-amber-500/50"
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    {isRunning ? (
                      <PlayCircle className="h-3.5 w-3.5 text-cyan-400 shrink-0 animate-pulse" />
                    ) : (
                      <Clock className="h-3.5 w-3.5 text-amber-400 shrink-0" />
                    )}
                    <span
                      className={cn(
                        "text-[11px] font-semibold uppercase tracking-wide",
                        isRunning ? "text-cyan-300" : "text-amber-300"
                      )}
                    >
                      {isRunning ? t.dashboard.taskQueue.statusProgress : t.dashboard.taskQueue.statusPending}
                    </span>
                  </div>
                  <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-900 border border-white/10 text-slate-300 shrink-0">
                    {task.agentName}
                  </span>
                </div>

                <p className="text-sm font-medium text-foreground line-clamp-2">{task.title}</p>

                {task.currentStepLabel && (
                  <p className="text-[11px] font-mono text-cyan-300/90 truncate">
                    ▸ {task.currentStepLabel}
                  </p>
                )}

                <div className="flex items-center gap-2 mt-auto pt-2 border-t border-white/5">
                  {!isRunning && (
                    <Button
                      onClick={() => handleRunTask(task)}
                      disabled={isBusy}
                      variant="outline"
                      size="sm"
                      className="text-xs h-7 border-cyan-500/30 text-cyan-300 hover:bg-cyan-500/15 gap-1"
                    >
                      {isBusy ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Play className="h-3 w-3" />
                      )}
                      Exécuter
                    </Button>
                  )}
                  {task.projectId && (
                    <Link
                      href={`/dashboard/projects/${task.projectId}`}
                      className="ms-auto text-[11px] text-slate-400 hover:text-white"
                    >
                      Ouvrir →
                    </Link>
                  )}
                </div>
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}
