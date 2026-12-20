// Attachment field state shared by the new-task and continuation composers: upload, merge, conflict and removal.
import { useEffect, useRef, useState } from 'react'
import type { InputRef } from '@mofang/contracts/public'
import { useHostFiles } from '../../state/platform-context.js'
import { describeInputError, mergeInputRefs, removeInputRef, type AttachmentProblem } from './input-attachments.js'

export function useAttachmentField(
  workspaceId: string | undefined,
  refs: readonly InputRef[],
  onChange: (next: InputRef[]) => void,
) {
  const files = useHostFiles()
  const [uploading, setUploading] = useState(false)
  const [problem, setProblem] = useState<AttachmentProblem>()
  const active = useRef(false)
  const latest = useRef(refs)
  // 上传回调与删除按钮都在提交之后才读取，所以在 effect 里更新，不在渲染期间写 ref。
  useEffect(() => {
    latest.current = refs
  }, [refs])

  async function choose() {
    if (!workspaceId || active.current) return
    active.current = true
    setUploading(true)
    setProblem(undefined)
    try {
      const incoming = await files.chooseAndUpload(workspaceId)
      if (!incoming.length) return
      const merged = mergeInputRefs(latest.current, incoming)
      onChange(merged.refs)
      if (merged.problem) setProblem(merged.problem)
    } catch (error) {
      setProblem(describeInputError(error))
    } finally {
      active.current = false
      setUploading(false)
    }
  }

  function remove(inputId: string) {
    onChange(removeInputRef(latest.current, inputId))
    setProblem(undefined)
  }

  return { uploading, problem, choose, remove, clearProblem: () => setProblem(undefined) }
}

export type AttachmentField = ReturnType<typeof useAttachmentField>
