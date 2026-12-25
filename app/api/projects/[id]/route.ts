import { NextResponse } from 'next/server'
import { requireAuthenticatedUser } from '@/lib/supabase/api-auth'

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await requireAuthenticatedUser()
    if (auth.error) return auth.error
    const { user, supabase } = auth

    const { id: projectId } = await params
    if (!projectId?.trim()) {
      return NextResponse.json({ error: 'Project ID required' }, { status: 400 })
    }

    const { error: deleteError } = await supabase
      .from('projects')
      .delete()
      .eq('id', projectId.trim())
      .eq('user_id', user.id)

    if (deleteError) {
      console.error('Delete project error:', deleteError)
      return NextResponse.json({ error: deleteError.message }, { status: 500 })
    }

    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('DELETE /api/projects/[id]:', error)
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 })
  }
}
