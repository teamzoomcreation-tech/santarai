import { NextResponse } from 'next/server'
import { requireAuthenticatedUser } from '@/lib/supabase/api-auth'

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuthenticatedUser()
  if (auth.error) return auth.error
  const { supabase } = auth

  const { id } = await params
  if (!id?.trim()) {
    return NextResponse.json({ error: 'Task ID required' }, { status: 400 })
  }

  const { error } = await supabase
    .from('tasks')
    .delete()
    .eq('id', id.trim())

  if (error) {
    console.error('[tasks/delete] Error:', error)
    return NextResponse.json({ error: error.message }, { status: 500 })
  }

  return NextResponse.json({ success: true })
}
