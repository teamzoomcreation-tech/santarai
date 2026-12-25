import { NextResponse } from 'next/server'
import { requireAuthenticatedUser } from '@/lib/supabase/api-auth'

export async function GET() {
  const auth = await requireAuthenticatedUser()
  if (auth.error) return auth.error
  const { user, supabase } = auth

  const { data, error } = await supabase
    .from('company_profiles')
    .select('*')
    .eq('user_id', user.id)
    .maybeSingle()

  if (error) {
    console.error('[api/company/settings] GET error:', error.message)
    return NextResponse.json({ error: error.message }, { status: 500 })
  }

  if (!data) {
    return NextResponse.json({
      settings: {
        name: '',
        email: user.email ?? '',
        language: 'fr',
        website: '',
        industry: '',
        size: '',
        pitch: '',
        phone: '',
        linkedin: '',
        twitter: '',
        instagram: '',
        targetAudience: '',
        tone: 'Professional',
        budgetAlertThreshold: 5000,
        notifications: {
          emailUpdates: true,
          pushNotifications: false,
          dailyReports: false,
          missionCompleted: true,
          lowCreditsWarning: true,
        },
      },
    })
  }

  return NextResponse.json({
    settings: {
      name: data.company_name ?? '',
      email: data.email || user.email || '',
      language: data.language ?? 'fr',
      website: data.website ?? '',
      industry: data.industry ?? '',
      size: data.size ?? '',
      pitch: data.pitch ?? '',
      phone: data.phone ?? '',
      linkedin: data.linkedin ?? '',
      twitter: data.twitter ?? '',
      instagram: data.instagram ?? '',
      targetAudience: data.target_audience ?? '',
      tone: data.tone ?? 'Professional',
      budgetAlertThreshold: Number(data.budget_alert_threshold ?? 5000),
      notifications: data.notifications ?? {
        emailUpdates: true,
        pushNotifications: false,
        dailyReports: false,
        missionCompleted: true,
        lowCreditsWarning: true,
      },
    },
  })
}

export async function PUT(req: Request) {
  const auth = await requireAuthenticatedUser()
  if (auth.error) return auth.error
  const { user, supabase } = auth

  const body = await req.json().catch(() => null)
  if (!body || typeof body !== 'object') {
    return NextResponse.json({ error: 'Corps JSON invalide' }, { status: 400 })
  }

  const s = body as Record<string, unknown>

  const { data: existing } = await supabase
    .from('company_profiles')
    .select('*')
    .eq('user_id', user.id)
    .maybeSingle()

  const payload = {
    user_id: user.id,
    company_name: s.name !== undefined ? String(s.name ?? '') : (existing?.company_name ?? ''),
    email: s.email !== undefined ? String(s.email ?? '') : (existing?.email ?? user.email ?? ''),
    language: s.language !== undefined ? String(s.language ?? 'fr') : (existing?.language ?? 'fr'),
    website: s.website !== undefined ? String(s.website ?? '') : (existing?.website ?? ''),
    industry: s.industry !== undefined ? String(s.industry ?? '') : (existing?.industry ?? ''),
    size: s.size !== undefined ? String(s.size ?? '') : (existing?.size ?? ''),
    pitch: s.pitch !== undefined ? String(s.pitch ?? '') : (existing?.pitch ?? ''),
    phone: s.phone !== undefined ? String(s.phone ?? '') : (existing?.phone ?? ''),
    linkedin: s.linkedin !== undefined ? String(s.linkedin ?? '') : (existing?.linkedin ?? ''),
    twitter: s.twitter !== undefined ? String(s.twitter ?? '') : (existing?.twitter ?? ''),
    instagram: s.instagram !== undefined ? String(s.instagram ?? '') : (existing?.instagram ?? ''),
    target_audience:
      s.targetAudience !== undefined ? String(s.targetAudience ?? '') : (existing?.target_audience ?? ''),
    tone: s.tone !== undefined ? String(s.tone ?? 'Professional') : (existing?.tone ?? 'Professional'),
    budget_alert_threshold:
      s.budgetAlertThreshold !== undefined
        ? Math.max(0, Number(s.budgetAlertThreshold) || 0)
        : Number(existing?.budget_alert_threshold ?? 5000),
    notifications:
      s.notifications && typeof s.notifications === 'object'
        ? s.notifications
        : (existing?.notifications ?? {
            emailUpdates: true,
            pushNotifications: false,
            dailyReports: false,
            missionCompleted: true,
            lowCreditsWarning: true,
          }),
    updated_at: new Date().toISOString(),
  }

  const { error } = await supabase
    .from('company_profiles')
    .upsert(payload, { onConflict: 'user_id' })

  if (error) {
    console.error('[api/company/settings] PUT error:', error.message)
    return NextResponse.json({ error: error.message }, { status: 500 })
  }

  return NextResponse.json({ ok: true })
}
