import React, { useState, useMemo, useRef, useEffect, Suspense } from 'react'
import { useRouter } from 'next/navigation'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import {
  Environment,
  CameraControls,
  ContactShadows,
  Html,
  SpotLight,
  Grid,
  Stars,
  Sparkles,
  Line,
} from '@react-three/drei'
import * as THREE from 'three'
import AgentAvatar from './AgentAvatar'
import { useAgentStore } from '@/stores/useAgentStore'
import { useDashboardStore } from '@/lib/store'
import { getAgentTheme } from '@/lib/agentTheme'
import { useLanguage } from '@/components/providers/LanguageProvider'
import { translations } from '@/lib/i18n'
import {
  Users,
  Zap,
  Sparkles as SparklesIcon,
  MessageSquare,
  FolderKanban,
  Activity,
  FileCheck2,
  X,
  Globe,
  Brain,
  Image as ImageIcon,
  FileSpreadsheet,
  Cpu,
  Radio,
} from 'lucide-react'
import type { LiveWorkroomEvent } from '@/app/api/hq/live-state/route'

export interface SceneAgent {
  id: string
  name: string
  role: string
  status?: 'Working' | 'Standby' | string
  currentTask?: string | null
  currentStepLabel?: string | null
  currentStepTool?: string | null
  projectId?: string | null
  progress?: number
  xp?: number
  level?: number
  tasksCompleted?: number
  efficiency?: number
  lastDeliverablesCount?: number
  lastCompletedTitle?: string | null
}

export interface WorkroomSummary {
  workingCount: number
  totalDoneTasks: number
  totalDeliverables: number
  activeProjectsCount: number
  totalProjectsCount: number
}

function getToolBadgeMeta(tool?: string | null): { label: string; color: string } {
  switch (tool) {
    case 'search_web':
      return { label: 'Recherche Web', color: '#38bdf8' }
    case 'fetch_webpage':
      return { label: 'Lecture URL', color: '#0ea5e9' }
    case 'search_company_memory':
    case 'company_brain':
      return { label: 'Mémoire RAG', color: '#c084fc' }
    case 'generate_image':
      return { label: 'Visuel HD', color: '#f472b6' }
    case 'create_deliverable_file':
      return { label: 'Fichier livrable', color: '#34d399' }
    default:
      return { label: 'Production IA', color: '#22d3ee' }
  }
}

function computeAgentCoords(index: number, total: number, isMeeting: boolean): { x: number; z: number; baseY: number } {
  if (isMeeting) {
    const radius = Math.max(7.5, Math.min(13, total * 1.45))
    const angle = (index / Math.max(1, total)) * Math.PI * 2
    return { x: Math.cos(angle) * radius, z: Math.sin(angle) * radius, baseY: 0 }
  }
  const agentsPerRow = Math.ceil(Math.sqrt(Math.max(1, total) * 2))
  const rowIndex = Math.floor(index / agentsPerRow)
  const positionInRow = index % agentsPerRow
  const totalInRow =
    rowIndex === Math.floor((total - 1) / agentsPerRow)
      ? total - rowIndex * agentsPerRow
      : agentsPerRow
  const angleStep = totalInRow > 1 ? (120 * (Math.PI / 180)) / (totalInRow - 1) : 0
  const angle = -60 * (Math.PI / 180) + positionInRow * angleStep
  const radius = 8.5 + rowIndex * 5.2
  return { x: Math.sin(angle) * radius, z: Math.cos(angle) * radius, baseY: rowIndex * 1.2 }
}

// --- 1. Responsivité caméra ---
function CameraResponsiveness() {
  const { viewport, camera } = useThree()
  useEffect(() => {
    if (viewport.aspect < 1) {
      camera.position.set(0, 15, 42)
    } else {
      camera.position.set(0, 11, 28)
    }
    camera.updateProjectionMatrix()
  }, [viewport.aspect, camera])
  return null
}

// --- 1b. Zoom caméra automatique en mode Conférence ---
function MeetingCameraWide({ isCircleLayout }: { isCircleLayout: boolean }) {
  const { camera } = useThree()
  useEffect(() => {
    if (isCircleLayout) {
      camera.position.set(0, 14, 34)
      camera.updateProjectionMatrix()
    } else {
      camera.position.set(0, 11, 28)
      camera.updateProjectionMatrix()
    }
  }, [isCircleLayout, camera])
  return null
}

// --- 2. FX MATRIX ---
// IMPORTANT : on n'utilise PAS <Text> (troika) ici. troika génère ses glyphes SDF via
// un canvas WebGL dédié par instance : avec 20+ libellés, Chrome dépasse sa limite
// (~16 contextes) et évince le contexte principal de la scène → « Context Lost », écran noir.
// On dessine donc les bits « 0 / 1 » une seule fois dans une CanvasTexture 2D partagée.
const bitTextureCache: Partial<Record<'0' | '1', THREE.CanvasTexture>> = {}
function getBitTexture(val: '0' | '1'): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null
  const cached = bitTextureCache[val]
  if (cached) return cached
  const canvas = document.createElement('canvas')
  canvas.width = 64
  canvas.height = 64
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.fillStyle = '#ffffff'
  ctx.font = 'bold 52px monospace'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(val, 32, 34)
  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  bitTextureCache[val] = tex
  return tex
}

function BinaryStream({ color }: { color: string }) {
  const bits = useMemo(
    () =>
      Array.from({ length: 14 }).map(() => ({
        pos: new THREE.Vector3((Math.random() - 0.5) * 2.2, Math.random() * 3.2, (Math.random() - 0.5) * 2.2),
        speed: 0.6 + Math.random() * 0.9,
        val: (Math.random() > 0.5 ? '1' : '0') as '0' | '1',
      })),
    []
  )
  const spriteRefs = useRef<(THREE.Sprite | null)[]>([])

  useFrame((_state, delta) => {
    bits.forEach((bit, i) => {
      bit.pos.y += bit.speed * delta
      if (bit.pos.y > 3.6) bit.pos.y = 0
      const s = spriteRefs.current[i]
      if (s) s.position.y = bit.pos.y
    })
  })

  return (
    <group>
      {bits.map((bit, i) => {
        const map = getBitTexture(bit.val)
        if (!map) return null
        return (
          <sprite
            key={i}
            ref={(el) => {
              spriteRefs.current[i] = el
            }}
            position={[bit.pos.x, bit.pos.y, bit.pos.z]}
            scale={[0.16, 0.16, 0.16]}
          >
            <spriteMaterial map={map} color={color} transparent opacity={0.7} depthWrite={false} toneMapped={false} />
          </sprite>
        )
      })}
    </group>
  )
}

// --- 2a. Garde-fou : un asset 3D (HDR, GLB…) qui échoue ne doit jamais faire tomber toute la salle ---
class SceneErrorBoundary extends React.Component<
  { fallback?: React.ReactNode; children: React.ReactNode },
  { failed: boolean }
> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  componentDidCatch(error: unknown) {
    console.warn('[SalleDeTravail3D] élément 3D désactivé :', error)
  }
  render() {
    return this.state.failed ? (this.props.fallback ?? null) : this.props.children
  }
}

// Silhouette procédurale si le modèle GLB ne peut pas être chargé
function FallbackHumanoid({ color }: { color: string }) {
  return (
    <group>
      <mesh position={[0, 0.95, 0]} castShadow>
        <capsuleGeometry args={[0.38, 1.0, 8, 16]} />
        <meshStandardMaterial color="#1e293b" metalness={0.6} roughness={0.35} emissive={color} emissiveIntensity={0.15} />
      </mesh>
      <mesh position={[0, 2.05, 0]} castShadow>
        <sphereGeometry args={[0.3, 24, 24]} />
        <meshStandardMaterial color="#0f172a" metalness={0.7} roughness={0.25} emissive={color} emissiveIntensity={0.35} />
      </mesh>
    </group>
  )
}

// --- 2b. TABLE HOLOGRAPHIQUE CENTRALE & CŒUR D'ENTREPRISE ---
function WorkroomCentralHub({
  isCircleLayout,
  workingCount,
  meetingObjective,
}: {
  isCircleLayout: boolean
  workingCount: number
  meetingObjective: string
}) {
  const outerRingRef = useRef<THREE.Mesh>(null)
  const coreRef = useRef<THREE.Mesh>(null)
  const hubColor = isCircleLayout ? '#818cf8' : workingCount > 0 ? '#22d3ee' : '#0ea5e9'

  useFrame((state, delta) => {
    if (outerRingRef.current) {
      outerRingRef.current.rotation.z += delta * (isCircleLayout || workingCount > 0 ? 0.55 : 0.15)
    }
    if (coreRef.current) {
      coreRef.current.rotation.y += delta * (isCircleLayout || workingCount > 0 ? 0.9 : 0.25)
      coreRef.current.position.y = 1.65 + Math.sin(state.clock.elapsedTime * 2) * 0.12
    }
  })

  return (
    <group position={[0, 0, 0]}>
      {/* Base table holographique octogonale */}
      <mesh position={[0, 0.35, 0]} receiveShadow>
        <cylinderGeometry args={[isCircleLayout ? 3.4 : 2.3, isCircleLayout ? 3.7 : 2.6, 0.22, 8]} />
        <meshStandardMaterial
          color="#0b1224"
          metalness={0.85}
          roughness={0.2}
          emissive={hubColor}
          emissiveIntensity={isCircleLayout ? 0.35 : 0.12}
        />
      </mesh>

      {/* Anneau néon rotatif au sol */}
      <mesh ref={outerRingRef} rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.48, 0]}>
        <torusGeometry args={[isCircleLayout ? 3.55 : 2.45, 0.045, 16, 64]} />
        <meshStandardMaterial color={hubColor} emissive={hubColor} emissiveIntensity={2.5} toneMapped={false} />
      </mesh>

      {/* Noyau holographique central flottant */}
      <mesh ref={coreRef} position={[0, 1.65, 0]}>
        <octahedronGeometry args={[isCircleLayout ? 0.65 : 0.42, 0]} />
        <meshStandardMaterial
          color={hubColor}
          emissive={hubColor}
          emissiveIntensity={workingCount > 0 || isCircleLayout ? 2.4 : 0.9}
          wireframe
          toneMapped={false}
        />
      </mesh>

      {(isCircleLayout || workingCount > 0) && (
        <Sparkles
          count={isCircleLayout ? 70 : 40}
          scale={isCircleLayout ? 5.5 : 3.5}
          size={3}
          speed={0.6}
          color={hubColor}
          opacity={0.7}
          position={[0, 1.6, 0]}
        />
      )}

      <pointLight
        position={[0, 2.2, 0]}
        color={hubColor}
        intensity={isCircleLayout ? 6 : workingCount > 0 ? 4.5 : 1.5}
        distance={14}
        decay={2}
      />

      {/* Hologramme d'état au-dessus de la table */}
      {(isCircleLayout || workingCount > 0) && (
        <Html position={[0, 2.95, 0]} center zIndexRange={[15, 0]} style={{ pointerEvents: 'none' }}>
          <div className="px-3.5 py-1.5 rounded-full border border-cyan-400/40 bg-[#040a18]/90 backdrop-blur-xl shadow-[0_0_25px_rgba(34,211,238,0.28)] flex items-center gap-2 whitespace-nowrap">
            <span className="w-2 h-2 rounded-full bg-cyan-400 animate-ping" />
            <span className="text-[10px] font-bold tracking-widest uppercase text-cyan-200 max-w-[240px] truncate">
              {isCircleLayout
                ? meetingObjective?.trim()
                  ? `COMEX : ${meetingObjective.trim()}`
                  : 'SALLE DE RÉUNION COMEX ACTIVE'
                : `${workingCount} SALARIÉ${workingCount > 1 ? 'S' : ''} EN PRODUCTION LIVE`}
            </span>
          </div>
        </Html>
      )}
    </group>
  )
}

// --- 3. AGENT UNIT ---
function AgentUnit({
  agent,
  index,
  total,
  isCircleLayout,
  isInConference,
  isSelected,
  onAgentClick,
  cameraControlsRef,
}: {
  agent: SceneAgent
  index: number
  total: number
  isCircleLayout: boolean
  isInConference: boolean
  isSelected: boolean
  onAgentClick: (agent: SceneAgent) => void
  cameraControlsRef: React.RefObject<any>
}) {
  const [hovered, setHovered] = useState(false)
  const [rotationY, setRotationY] = useState(0)
  const [isDragging, setIsDragging] = useState(false)
  const [goldenAuraUntil, setGoldenAuraUntil] = useState(0)
  const groupRef = useRef<THREE.Group>(null)
  const ringRef = useRef<THREE.Mesh>(null)
  const prevWorkingRef = useRef(false)
  const theme = getAgentTheme(agent.id || agent.name)

  const activeChatAgentId = useDashboardStore((state) => state.activeChatAgentId)
  const isThinking = activeChatAgentId === agent?.id
  const isLiveWorking = agent.status === 'Working' || isThinking

  useEffect(() => {
    if (prevWorkingRef.current && !isLiveWorking) {
      setGoldenAuraUntil(Date.now() + 3000)
    }
    prevWorkingRef.current = isLiveWorking
  }, [isLiveWorking])

  useEffect(() => {
    if (goldenAuraUntil === 0) return
    const id = setTimeout(() => setGoldenAuraUntil(0), 3000)
    return () => clearTimeout(id)
  }, [goldenAuraUntil])

  const showGoldenAura = goldenAuraUntil > 0
  const toolMeta = getToolBadgeMeta(agent.currentStepTool)

  const statusInfo = useMemo(() => {
    if (isInConference) return { label: 'EN COMEX', color: '#818cf8' }
    if (isLiveWorking) return { label: 'EN PRODUCTION', color: '#22d3ee' }
    return { label: 'DISPONIBLE', color: '#10b981' }
  }, [isInConference, isLiveWorking])

  const level = Number(agent.level ?? 1)
  const xp = Number(agent.xp ?? 0)
  const xpProgress = xp % 100
  const tasksCompleted = Number(agent.tasksCompleted ?? 0)
  const barPercent = isLiveWorking ? Math.max(15, Number(agent.progress ?? 40)) : xpProgress

  const coords = useMemo(
    () => computeAgentCoords(index, total, isCircleLayout),
    [index, total, isCircleLayout]
  )

  // Orientation face à la table centrale en mode réunion
  const defaultFacingY = useMemo(() => {
    if (!isCircleLayout) return 0
    return Math.atan2(-coords.x, -coords.z)
  }, [isCircleLayout, coords.x, coords.z])

  // Position initiale directe au poste (évite l'empilement au centre au premier rendu)
  useEffect(() => {
    groupRef.current?.position.set(coords.x, coords.baseY, coords.z)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useFrame((state, delta) => {
    if (groupRef.current) {
      const breathingOffset =
        Math.sin(state.clock.elapsedTime * (isLiveWorking ? 2.6 : 1.2) + index * 0.7) *
        (isLiveWorking ? 0.14 : 0.08)
      const targetVec = new THREE.Vector3(coords.x, coords.baseY + breathingOffset, coords.z)
      // Amorti indépendant du framerate : alpha ∈ [0,1] même après un onglet en arrière-plan
      // (avec `delta * 3.2`, une frame > 0.6 s faisait diverger les salariés à l'infini → disparus).
      const alpha = 1 - Math.exp(-3.2 * Math.min(delta, 1))
      groupRef.current.position.lerp(targetVec, alpha)
    }
    if (ringRef.current) {
      ringRef.current.rotation.z += delta * (isLiveWorking ? 2.4 : isInConference ? 1.4 : 0.35)
    }
  })

  const showEnergyBeam = isLiveWorking || (isCircleLayout && isInConference)
  const beamPoints: [number, number, number][] = useMemo(
    () => [
      [coords.x, coords.baseY + 1.5, coords.z],
      [0, 1.65, 0],
    ],
    [coords.x, coords.baseY, coords.z]
  )

  return (
    <group>
      {/* Faisceau de collaboration 3D vers le noyau central */}
      {showEnergyBeam && (
        <Line
          points={beamPoints}
          color={isInConference ? '#818cf8' : theme.hex}
          lineWidth={isLiveWorking ? 2.2 : 1.4}
          transparent
          opacity={isLiveWorking ? 0.85 : 0.5}
          dashed
          dashSize={0.5}
          gapSize={0.25}
        />
      )}

      <group
        ref={groupRef}
        rotation={[0, defaultFacingY + rotationY, 0]}
        onPointerOver={(e) => {
          e.stopPropagation()
          document.body.style.cursor = 'pointer'
          setHovered(true)
        }}
        onPointerOut={(e) => {
          e.stopPropagation()
          document.body.style.cursor = 'auto'
          setHovered(false)
        }}
        onPointerDown={(e) => {
          e.stopPropagation()
          setIsDragging(true)
          document.body.style.cursor = 'grabbing'
          if (cameraControlsRef?.current) cameraControlsRef.current.enabled = false
          const el = (e as any).nativeEvent?.target ?? (e as any).target
          if (el?.setPointerCapture) el.setPointerCapture(e.pointerId)
        }}
        onPointerUp={(e) => {
          e.stopPropagation()
          setIsDragging(false)
          document.body.style.cursor = 'pointer'
          if (cameraControlsRef?.current) cameraControlsRef.current.enabled = true
          const el = (e as any).nativeEvent?.target ?? (e as any).target
          if (el?.releasePointerCapture) el.releasePointerCapture(e.pointerId)
        }}
        onPointerMove={(e) => {
          if (isDragging) {
            e.stopPropagation()
            setRotationY((prev) => prev + ((e as any).nativeEvent?.movementX ?? (e as any).movementX ?? 0) * 0.02)
          }
        }}
        onClick={(e) => {
          e.stopPropagation()
          onAgentClick(agent)
        }}
        onDoubleClick={(e) => {
          e.stopPropagation()
          onAgentClick(agent)
          if (cameraControlsRef?.current && groupRef.current) {
            const box = new THREE.Box3().setFromObject(groupRef.current)
            cameraControlsRef.current.fitToBox(box, true, {
              paddingTop: 1,
              paddingLeft: 2,
              paddingRight: 2,
              paddingBottom: 2,
            })
          }
        }}
      >
        {/* Flux binaire & particules quand le salarié travaille réellement */}
        {isLiveWorking && <BinaryStream color={theme.hex} />}
        {isLiveWorking && <Sparkles count={90} scale={3.5} size={4.5} speed={1.1} color={toolMeta.color} opacity={0.85} />}
        {showGoldenAura && <Sparkles count={90} scale={3.2} size={5} speed={0.7} color="#fbbf24" opacity={0.95} />}

        {/* LED de statut */}
        <mesh position={[0.6, 2.25, 0.2]}>
          <sphereGeometry args={[0.09, 24, 24]} />
          <meshBasicMaterial color={statusInfo.color} toneMapped={false} />
          <pointLight
            color={statusInfo.color}
            intensity={isLiveWorking ? 4.5 : 2}
            distance={isLiveWorking ? 4 : 2.2}
            decay={2}
          />
        </mesh>

        {/* Hitbox */}
        <mesh visible={false} position={[0, 1.5, 0]}>
          <capsuleGeometry args={[2, 4, 4, 16]} />
          <meshBasicMaterial transparent opacity={0} />
        </mesh>

        <SceneErrorBoundary fallback={<FallbackHumanoid color={theme.hex} />}>
          <Suspense fallback={<FallbackHumanoid color={theme.hex} />}>
            <group scale={7.5}>
              <AgentAvatar
                agentData={{
                  id: agent.id,
                  name: agent.name,
                  role: agent.role,
                  category: '',
                  description: '',
                  price: 0,
                  tokens: agent.xp ?? 0,
                }}
              />
            </group>
          </Suspense>
        </SceneErrorBoundary>

        {/* Socle station de travail holographique */}
        <mesh ref={ringRef} rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.06, 0]}>
          <torusGeometry args={[isSelected ? 1.05 : 0.85, isLiveWorking || isSelected ? 0.04 : 0.022, 24, 80]} />
          <meshStandardMaterial
            color={isSelected ? '#22d3ee' : theme.hex}
            emissive={isSelected ? '#22d3ee' : theme.hex}
            emissiveIntensity={isLiveWorking || isSelected ? 3.2 : 1.6}
            toneMapped={false}
          />
        </mesh>

        {/* Badge Nom + Niveau au-dessus du salarié */}
        <Html position={[0, 3.1, 0]} center zIndexRange={[10, 0]} style={{ pointerEvents: 'none' }}>
          <div
            className={`px-3.5 py-1 rounded-full border backdrop-blur-xl flex items-center gap-2 transition-all duration-300 ${
              hovered || isSelected
                ? 'scale-105 bg-[#0a1326] border-cyan-400/60 shadow-[0_0_20px_rgba(34,211,238,0.28)]'
                : 'bg-[#071020]/85 border-white/15'
            }`}
          >
            <div
              className={`w-2 h-2 rounded-full ${isLiveWorking ? 'animate-ping' : ''}`}
              style={{ backgroundColor: statusInfo.color }}
            />
            <span className="text-[10px] font-bold text-white uppercase whitespace-nowrap tracking-wider">
              {agent.name}
            </span>
            <span className="text-[9px] font-mono px-1.5 py-0.2 rounded bg-indigo-500/25 text-indigo-200 border border-indigo-400/30">
              Niv.{level}
            </span>
          </div>
        </Html>

        {/* Bulle live au-dessus si outil en cours ou en conférence */}
        {(isLiveWorking || isInConference) && (
          <Html position={[0, 2.45, 0]} center zIndexRange={[12, 0]} style={{ pointerEvents: 'none' }}>
            <div
              className="px-2.5 py-1 rounded-md border text-[9px] font-bold text-white uppercase tracking-wider shadow-lg whitespace-nowrap flex items-center gap-1.5 animate-pulse"
              style={{
                backgroundColor: isInConference ? 'rgba(79,70,229,0.9)' : 'rgba(8,47,73,0.92)',
                borderColor: isInConference ? 'rgba(129,140,248,0.6)' : toolMeta.color,
              }}
            >
              <span>{isInConference ? 'En Comex' : toolMeta.label}</span>
            </div>
          </Html>
        )}

        {/* Rôle (libellé DOM léger — pas de troika Text, cf. note BinaryStream) */}
        <Html position={[0, 1.55, 0.85]} center zIndexRange={[8, 0]} style={{ pointerEvents: 'none' }}>
          <span
            className="text-[10px] font-bold uppercase tracking-wider whitespace-nowrap"
            style={{
              color: isLiveWorking ? '#22d3ee' : '#e2e8f0',
              textShadow: '0 0 4px #000, 0 0 2px #000',
            }}
          >
            {isLiveWorking ? (agent.currentStepLabel?.slice(0, 28) || 'PRODUCTION...') : agent.role}
          </span>
        </Html>

        {/* Poste de travail holographique (vrai statut, tâche live, XP & missions) */}
        <Html
          position={[0, 0.2, 1.25]}
          center
          zIndexRange={[20, 0]}
          transform
          rotation={[-Math.PI / 3, 0, 0]}
          scale={0.78}
          style={{ pointerEvents: 'none' }}
        >
          <div
            className={`transition-all duration-300 ${
              hovered || isSelected ? 'scale-105 opacity-100 -translate-y-2' : 'scale-100 opacity-95'
            } p-4 rounded-2xl w-[290px] backdrop-blur-2xl flex flex-col border shadow-2xl bg-[#020617]/88`}
            style={{
              borderColor: isLiveWorking
                ? '#22d3ee'
                : isSelected
                  ? '#38bdf8'
                  : hovered
                    ? theme.hex
                    : 'rgba(255,255,255,0.12)',
              boxShadow: isLiveWorking
                ? '0 10px 40px -10px rgba(34,211,238,0.45)'
                : hovered
                  ? `0 10px 35px -10px ${theme.hex}40`
                  : 'none',
            }}
          >
            {/* Header poste */}
            <div className="w-full flex justify-between items-center pb-2.5 mb-2.5 border-b border-white/10">
              <div className="flex items-center gap-2">
                <div
                  className={`w-2 h-2 rounded-full ${isLiveWorking ? 'animate-pulse' : ''}`}
                  style={{ background: statusInfo.color }}
                />
                <span className="text-[11px] font-bold tracking-wider" style={{ color: statusInfo.color }}>
                  {statusInfo.label}
                </span>
              </div>
              <span className="text-[11px] font-mono text-indigo-300 flex items-center gap-1">
                <Zap size={10} className="text-amber-400" />
                Niv.{level} · {xp} XP
              </span>
            </div>

            {/* Mission en cours ou dernier livrable */}
            <div className="w-full mb-3 space-y-1.5">
              <div className="text-[10px] text-slate-400 uppercase tracking-wider flex items-center justify-between">
                <span>{isLiveWorking ? 'Opération Live' : 'Poste de Travail'}</span>
                {isLiveWorking && (
                  <span className="text-cyan-300 font-mono">{Math.round(barPercent)}%</span>
                )}
              </div>
              <div
                className={`text-xs font-semibold leading-snug line-clamp-2 ${
                  isLiveWorking ? 'text-cyan-200' : 'text-slate-200'
                }`}
              >
                {isLiveWorking
                  ? agent.currentTask || 'Exécution autonome en cours'
                  : agent.lastCompletedTitle
                    ? `Dernier livrable : ${agent.lastCompletedTitle}`
                    : 'Prêt pour nouvelle mission'}
              </div>
              {isLiveWorking && agent.currentStepLabel && (
                <div className="text-[10px] font-mono text-cyan-400/90 truncate">
                  ▸ {agent.currentStepLabel}
                </div>
              )}
            </div>

            {/* Footer stats réelles + barre de progression */}
            <div className="flex items-center justify-between text-[11px] text-slate-400 mb-1.5">
              <span>
                <strong className="text-white font-mono">{tasksCompleted}</strong> livrable{tasksCompleted > 1 ? 's' : ''}
              </span>
              <span>
                Efficacité <strong className="text-emerald-400 font-mono">{agent.efficiency ?? 85}%</strong>
              </span>
            </div>
            <div className="w-full h-1.5 bg-slate-800/80 rounded-full overflow-hidden">
              <div
                className="h-full transition-all duration-500"
                style={{
                  width: `${Math.max(4, Math.min(100, barPercent))}%`,
                  backgroundColor: isLiveWorking ? '#22d3ee' : theme.hex,
                  boxShadow: `0 0 8px ${isLiveWorking ? '#22d3ee' : theme.hex}`,
                }}
              />
            </div>
          </div>
        </Html>
      </group>
    </group>
  )
}

interface LiveOfficeSceneProps {
  agents: SceneAgent[]
  summary?: WorkroomSummary
  recentFeed?: LiveWorkroomEvent[]
  onAgentSelect?: (agent: SceneAgent) => void
}

export default function LiveOfficeScene({
  agents = [],
  summary,
  recentFeed = [],
  onAgentSelect,
}: LiveOfficeSceneProps) {
  const router = useRouter()
  const setSelectedAgent = useAgentStore((state) => state.setSelectedAgent)
  const boardroomOpen = useDashboardStore((s) => s.boardroomOpen)
  const setBoardroomOpen = useDashboardStore((s) => s.setBoardroomOpen)
  const meetingSelectedAgentIds = useDashboardStore((s) => s.meetingSelectedAgentIds)
  const setMeetingSelectedAgentIds = useDashboardStore((s) => s.setMeetingSelectedAgentIds)
  const meetingObjective = useDashboardStore((s) => s.meetingObjective)

  const [manualCircleView, setManualCircleView] = useState(false)
  const [inspectedAgentId, setInspectedAgentId] = useState<string | null>(null)
  const [showFeedOverlay, setShowFeedOverlay] = useState(true)
  const cameraControlsRef = useRef<any>(null)
  const [glLost, setGlLost] = useState(false)
  const [canvasKey, setCanvasKey] = useState(0)
  const { currentLang } = useLanguage()
  const t = translations[currentLang] ?? translations.fr

  const isCircleLayout = boardroomOpen || manualCircleView
  const workingCount = summary?.workingCount ?? agents.filter((a) => a.status === 'Working').length
  const totalDeliverables = summary?.totalDeliverables ?? 0
  const totalDone = summary?.totalDoneTasks ?? 0

  const inspectedAgent = useMemo(
    () => agents.find((a) => a.id === inspectedAgentId) ?? null,
    [agents, inspectedAgentId]
  )

  const handleAgentClick = (agent: SceneAgent) => {
    setInspectedAgentId(agent.id)
    onAgentSelect?.(agent)
  }

  const handleOpenChatForInspected = (agent: SceneAgent) => {
    setSelectedAgent({
      id: agent.id,
      name: agent.name,
      role: agent.role,
      category: '',
      description: '',
      price: 0,
      tokens: 0,
      systemPrompt: `Tu es ${agent.name}, ${agent.role}. Tu réponds directement au PDG dans la salle de travail SantarAI.`,
    })
  }

  const handleInviteToBoardroom = (agent: SceneAgent) => {
    if (!meetingSelectedAgentIds.includes(agent.id)) {
      const next = [...meetingSelectedAgentIds, agent.id].slice(0, 6)
      if (next.length < 2 && agents.length >= 2) {
        const other = agents.find((a) => a.id !== agent.id)
        if (other) next.push(other.id)
      }
      setMeetingSelectedAgentIds(next)
    }
    setBoardroomOpen(true)
  }

  const renderEventIcon = (type: LiveWorkroomEvent['type']) => {
    switch (type) {
      case 'step':
        return <Cpu className="h-3 w-3 text-cyan-400 shrink-0 animate-pulse" />
      case 'deliverable':
        return <FileSpreadsheet className="h-3 w-3 text-emerald-400 shrink-0" />
      case 'boardroom':
        return <Users className="h-3 w-3 text-indigo-400 shrink-0" />
      default:
        return <FileCheck2 className="h-3 w-3 text-amber-400 shrink-0" />
    }
  }

  return (
    <div className="flex flex-col h-full w-full bg-[#020617] rounded-2xl border border-white/5 shadow-2xl overflow-hidden relative">
      {/* HEADER FLOTTANT — Télémétrie Live + Actions Salle de Travail & Réunion */}
      <div className="absolute top-3 left-3 right-3 flex flex-wrap justify-between items-center gap-2 px-4 py-2.5 bg-[#050c1d]/80 backdrop-blur-md border border-cyan-500/20 rounded-xl z-50 pointer-events-auto">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <div className="relative flex h-2.5 w-2.5">
              <span
                className={`animate-ping absolute inline-flex h-full w-full rounded-full opacity-75 ${
                  workingCount > 0 ? 'bg-cyan-400' : 'bg-emerald-400'
                }`}
              />
              <span
                className={`relative inline-flex rounded-full h-2.5 w-2.5 ${
                  workingCount > 0 ? 'bg-cyan-400' : 'bg-emerald-500'
                }`}
              />
            </div>
            <span className="text-[11px] font-bold text-white tracking-widest uppercase">
              SALLE DE TRAVAIL • {agents.length} {t.dashboard.hq.unitsLabel}
            </span>
          </div>

          <div className="hidden md:flex items-center gap-2 text-[10px] font-mono">
            <span
              className={`px-2 py-0.5 rounded-full border flex items-center gap-1 ${
                workingCount > 0
                  ? 'bg-cyan-500/15 border-cyan-400/40 text-cyan-200 animate-pulse'
                  : 'bg-slate-800/80 border-white/10 text-slate-400'
              }`}
            >
              <Activity className="h-3 w-3" />
              {workingCount} en cours
            </span>
            <span className="px-2 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 flex items-center gap-1">
              <FileCheck2 className="h-3 w-3" />
              {totalDone} missions · {totalDeliverables} fichiers
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setManualCircleView((v) => !v)}
            className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/15 bg-slate-900/80 hover:bg-slate-800 text-[10px] font-semibold uppercase tracking-wider text-slate-300 hover:text-white transition-all"
          >
            {isCircleLayout ? 'Disposition Bureau' : 'Table Ronde 3D'}
          </button>

          <button
            type="button"
            onClick={() => setBoardroomOpen(!boardroomOpen)}
            className={`px-3.5 py-1.5 rounded-lg border text-[10px] font-bold uppercase tracking-wider transition-all flex items-center gap-1.5 shadow-lg ${
              boardroomOpen
                ? 'bg-indigo-600 border-indigo-400 text-white'
                : 'bg-gradient-to-r from-indigo-600/90 to-cyan-600/90 border-cyan-400/40 text-white hover:from-indigo-500 hover:to-cyan-500'
            }`}
          >
            <SparklesIcon className="h-3.5 w-3.5" />
            {boardroomOpen ? 'Fermer Comex' : 'Lancer Réunion Comex'}
          </button>
        </div>
      </div>

      {/* ZONE 3D */}
      <div className="flex-1 relative w-full h-full min-h-0">
        <Canvas
          key={canvasKey}
          camera={{ position: [0, 11, 28], fov: 45 }}
          shadows
          dpr={[1, 1.5]}
          style={{ width: '100%', height: '100%' }}
          gl={{ powerPreference: 'high-performance', antialias: true }}
          onCreated={({ gl }) => {
            const el = gl.domElement
            el.addEventListener('webglcontextlost', () => setGlLost(true))
            el.addEventListener('webglcontextrestored', () => setGlLost(false))
          }}
        >
          <color attach="background" args={['#020617']} />
          <SceneErrorBoundary fallback={<hemisphereLight args={['#93c5fd', '#0b1224', 0.9]} />}>
            <Suspense fallback={null}>
              <Environment preset="city" />
            </Suspense>
          </SceneErrorBoundary>
          <CameraResponsiveness />
          <MeetingCameraWide isCircleLayout={isCircleLayout} />
          <ambientLight intensity={0.25} />
          <SpotLight
            position={[10, 22, 10]}
            intensity={1.6}
            color="#ffffff"
            angle={0.6}
            penumbra={1}
            castShadow
            shadow-mapSize={[1024, 1024]}
          />
          <SpotLight position={[-15, 12, -5]} intensity={2.2} color="#4f46e5" angle={0.8} penumbra={1} />
          <Stars radius={150} depth={60} count={2500} factor={4} saturation={0} fade speed={0.4} />
          <Grid
            position={[0, -0.01, 0]}
            args={[120, 120]}
            cellSize={1}
            cellThickness={0.5}
            cellColor="#1e293b"
            sectionSize={6}
            sectionThickness={0.8}
            sectionColor="#0f2942"
            fadeDistance={60}
          />

          {/* Table holographique centrale de la Salle de Travail & Réunion */}
          {agents.length > 0 && (
            <WorkroomCentralHub
              isCircleLayout={isCircleLayout}
              workingCount={workingCount}
              meetingObjective={meetingObjective}
            />
          )}

          {/* Salariés IA en 3D */}
          {agents.length > 0 ? (
            agents.map((agent, i) => (
              <AgentUnit
                key={agent.id}
                agent={agent}
                index={i}
                total={agents.length}
                isCircleLayout={isCircleLayout}
                isInConference={meetingSelectedAgentIds.includes(agent.id)}
                isSelected={inspectedAgentId === agent.id}
                onAgentClick={handleAgentClick}
                cameraControlsRef={cameraControlsRef}
              />
            ))
          ) : (
            <Html center>
              <div className="flex flex-col items-center gap-5 select-none opacity-60">
                <div className="w-24 h-24 border-2 border-dashed border-slate-700 rounded-full flex items-center justify-center bg-white/5">
                  <Users size={36} className="text-slate-500" />
                </div>
                <div className="text-slate-400 font-mono text-xs uppercase tracking-[0.3em] font-bold text-center">
                  {t.dashboard.hq.noAgentsDeployed}
                </div>
              </div>
            </Html>
          )}

          <ContactShadows resolution={1024} scale={120} blur={2} opacity={0.4} color="#000000" />
          <CameraControls ref={cameraControlsRef} makeDefault />
        </Canvas>

        {glLost && (
          <div className="absolute inset-0 z-30 flex items-center justify-center pointer-events-none">
            <div
              role="alert"
              className="pointer-events-auto flex flex-col items-center gap-3 rounded-xl border border-amber-400/30 bg-[#050c1d]/90 px-5 py-4 text-center backdrop-blur-md"
            >
              <span className="text-xs font-semibold text-amber-200">
                Le moteur 3D a été interrompu par le navigateur.
              </span>
              <button
                type="button"
                onClick={() => {
                  setGlLost(false)
                  setCanvasKey((k) => k + 1)
                }}
                className="rounded-lg border border-cyan-400/40 bg-cyan-600/80 px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-white hover:bg-cyan-500"
              >
                Relancer la salle 3D
              </button>
            </div>
          </div>
        )}

        {/* TICKER LIVE OPÉRATIONS (bas gauche) */}
        {recentFeed.length > 0 && showFeedOverlay && (
          <div className="hidden lg:flex flex-col gap-1.5 absolute bottom-3 left-3 z-40 w-[320px] rounded-xl border border-white/10 bg-[#050c1d]/85 backdrop-blur-md p-3 pointer-events-auto">
            <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-slate-400 pb-1 border-b border-white/10">
              <span className="flex items-center gap-1.5 text-cyan-300">
                <Radio className="h-3 w-3 animate-pulse" /> Activité Salle Live
              </span>
              <button
                type="button"
                onClick={() => setShowFeedOverlay(false)}
                className="text-slate-500 hover:text-white"
                aria-label="Masquer le fil live"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
            {recentFeed.slice(0, 3).map((ev) => (
              <button
                key={ev.id}
                type="button"
                onClick={() => ev.projectId && router.push(`/dashboard/projects/${ev.projectId}`)}
                className="flex items-start gap-2 rounded-lg p-1.5 text-left hover:bg-white/5 transition-colors"
              >
                <div className="mt-0.5">{renderEventIcon(ev.type)}</div>
                <div className="min-w-0 flex-1">
                  <div className="text-[11px] font-semibold text-white truncate">
                    <span className="text-cyan-300">{ev.agentName}</span> · {ev.title}
                  </div>
                  <div className="text-[10px] text-slate-400 truncate">{ev.detail}</div>
                </div>
              </button>
            ))}
          </div>
        )}

        {/* INSPECTEUR RAPIDE SALARIÉ SÉLECTIONNÉ (bas droite) */}
        {inspectedAgent && (
          <div className="absolute bottom-3 right-3 z-50 w-[300px] sm:w-[330px] rounded-xl border border-cyan-500/40 bg-[#061024]/92 backdrop-blur-xl p-4 shadow-[0_0_40px_rgba(6,182,212,0.2)] pointer-events-auto">
            <div className="flex items-start justify-between gap-2 mb-3">
              <div>
                <div className="flex items-center gap-2">
                  <h4 className="font-bold text-sm text-white">{inspectedAgent.name}</h4>
                  <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-indigo-500/20 text-indigo-300">
                    Niv. {inspectedAgent.level ?? 1}
                  </span>
                </div>
                <p className="text-xs text-slate-400">{inspectedAgent.role}</p>
              </div>
              <button
                type="button"
                onClick={() => setInspectedAgentId(null)}
                className="text-slate-400 hover:text-white p-1"
                aria-label="Fermer l'inspecteur"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="rounded-lg border border-white/10 bg-slate-950/60 p-2.5 mb-3 space-y-1">
              <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-slate-400">
                <span>{inspectedAgent.status === 'Working' ? 'En production' : 'Statut'}</span>
                <span className="font-mono text-emerald-400">
                  {inspectedAgent.tasksCompleted ?? 0} missions · {inspectedAgent.xp ?? 0} XP
                </span>
              </div>
              <p className="text-xs text-slate-200 font-medium line-clamp-2">
                {inspectedAgent.status === 'Working'
                  ? inspectedAgent.currentTask || 'Mission autonome active'
                  : inspectedAgent.lastCompletedTitle
                    ? `Dernier livrable : ${inspectedAgent.lastCompletedTitle}`
                    : 'En attente de votre prochaine directive.'}
              </p>
              {inspectedAgent.status === 'Working' && inspectedAgent.currentStepLabel && (
                <p className="text-[11px] font-mono text-cyan-300 truncate flex items-center gap-1">
                  {inspectedAgent.currentStepTool === 'search_web' && <Globe className="h-3 w-3 shrink-0" />}
                  {inspectedAgent.currentStepTool === 'search_company_memory' && <Brain className="h-3 w-3 shrink-0" />}
                  {inspectedAgent.currentStepTool === 'generate_image' && <ImageIcon className="h-3 w-3 shrink-0" />}
                  {inspectedAgent.currentStepTool === 'create_deliverable_file' && <FileSpreadsheet className="h-3 w-3 shrink-0" />}
                  <span className="truncate">{inspectedAgent.currentStepLabel}</span>
                </p>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => handleOpenChatForInspected(inspectedAgent)}
                className="flex items-center justify-center gap-1.5 py-2 px-2.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-semibold transition-colors"
              >
                <MessageSquare className="h-3.5 w-3.5" />
                Discuter
              </button>
              <button
                type="button"
                onClick={() => handleInviteToBoardroom(inspectedAgent)}
                className="flex items-center justify-center gap-1.5 py-2 px-2.5 rounded-lg bg-indigo-600/80 hover:bg-indigo-500 text-white text-xs font-semibold transition-colors"
              >
                <Users className="h-3.5 w-3.5" />
                Réunion
              </button>
              {inspectedAgent.projectId && (
                <button
                  type="button"
                  onClick={() => router.push(`/dashboard/projects/${inspectedAgent.projectId}`)}
                  className="col-span-2 flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-300 text-xs font-semibold transition-colors"
                >
                  <FolderKanban className="h-3.5 w-3.5" />
                  Ouvrir le Projet en cours
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}