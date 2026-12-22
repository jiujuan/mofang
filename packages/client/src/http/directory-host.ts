// Browser DirectoryHost: a small same-origin picker over approved-root browse/select operations.
import {
  browseDirectoriesOperation, selectDirectoryOperation,
  type DirectoryBrowseResult, type DirectoryChooseInput, type DirectoryGrantView,
} from '@mofang/contracts/public'
import type { DirectoryHost } from '../directory-host.js'
import { HttpTransport, type HttpTransportOptions } from './transport.js'

export function createHttpDirectoryHost(options: HttpTransportOptions = {}): DirectoryHost {
  const transport = new HttpTransport(options)
  return {
    async chooseDirectory(input: DirectoryChooseInput): Promise<DirectoryGrantView | null> {
      if (typeof document === 'undefined') throw new Error('Directory picker requires a browser document')
      return new Promise<DirectoryGrantView | null>(resolve => {
        const overlay = document.createElement('div')
        overlay.setAttribute('data-web-directory-dialog', '')
        overlay.style.cssText = 'position:fixed;inset:0;z-index:1000;display:grid;place-items:center;background:rgba(0,0,0,.35);padding:24px'
        const dialog = document.createElement('div')
        dialog.setAttribute('role', 'dialog')
        dialog.setAttribute('aria-modal', 'true')
        dialog.setAttribute('aria-label', '选择本机目录')
        dialog.style.cssText = 'width:min(560px,100%);max-height:80vh;display:flex;flex-direction:column;background:var(--background,#fff);color:var(--foreground,#242629);border:1px solid var(--border,#e3e5e8);border-radius:12px;padding:16px;gap:12px'
        const title = document.createElement('h2')
        title.textContent = '选择本机目录'
        title.style.cssText = 'margin:0;font-size:16px;font-weight:600'
        const path = document.createElement('p')
        path.setAttribute('data-directory-location', '')
        path.style.cssText = 'margin:0;min-height:20px;font-size:13px;color:var(--muted-foreground,#636671);overflow-wrap:anywhere'
        const error = document.createElement('p')
        error.setAttribute('role', 'alert')
        error.style.cssText = 'margin:0;color:#b42318;font-size:13px'
        const list = document.createElement('div')
        list.style.cssText = 'min-height:120px;max-height:320px;overflow:auto;display:flex;flex-direction:column;gap:4px'
        const actions = document.createElement('div')
        actions.style.cssText = 'display:flex;gap:8px;justify-content:flex-end'
        const up = button('上一级', 'data-directory-up')
        const select = button('选择此目录', 'data-directory-select')
        const cancel = button('取消', 'data-directory-cancel')
        actions.append(up, select, cancel)
        dialog.append(title, path, error, list, actions)
        overlay.append(dialog)
        document.body.append(overlay)
        let current: DirectoryBrowseResult['current'] = null
        let closed = false

        function cleanup() {
          if (closed) return
          closed = true
          document.removeEventListener('keydown', onKeyDown, true)
          overlay.remove()
        }
        function finish(value: DirectoryGrantView | null) {
          cleanup()
          resolve(value)
        }
        function onKeyDown(event: KeyboardEvent) {
          if (event.key === 'Escape') {
            event.preventDefault()
            finish(null)
          }
        }
        async function browse(handleId?: string) {
          error.textContent = ''
          try {
            const result = await transport.invoke(browseDirectoriesOperation, handleId ? { handle_id: handleId } : {})
            if (closed) return
            current = result.current
            path.textContent = current?.display_name ?? '已批准的根目录'
            up.disabled = !result.parent_handle_id
            up.onclick = () => { if (result.parent_handle_id) void browse(result.parent_handle_id!) }
            select.disabled = !current
            list.replaceChildren()
            if (result.entries.length === 0) {
              const empty = document.createElement('p')
              empty.textContent = '没有可浏览的子目录。'
              empty.style.cssText = 'margin:0;padding:12px;font-size:13px;color:var(--muted-foreground,#636671)'
              list.append(empty)
            }
            for (const entry of result.entries) {
              const row = button(entry.display_name, 'data-directory-entry')
              row.style.textAlign = 'left'
              row.onclick = () => void browse(entry.handle_id)
              list.append(row)
            }
            const firstEntry = result.entries[0]
            if (firstEntry) list.querySelector('button')?.focus()
            else select.focus()
          } catch (reason) {
            if (!closed) error.textContent = reason instanceof Error ? reason.message : '目录读取失败。'
          }
        }
        select.onclick = () => {
          if (!current) return
          error.textContent = ''
          select.disabled = true
          void transport.invoke(selectDirectoryOperation, { ...input, handle_id: current.handle_id }, {
            request_id: crypto.randomUUID(), idempotency_key: crypto.randomUUID(),
          }).then(finish, reason => {
            if (closed) return
            select.disabled = false
            error.textContent = reason instanceof Error ? reason.message : '目录选择失败。'
          })
        }
        cancel.onclick = () => finish(null)
        document.addEventListener('keydown', onKeyDown, true)
        cancel.focus()
        void browse()
      })
    },
  }
}

function button(label: string, attribute: string) {
  const element = document.createElement('button')
  element.type = 'button'
  element.textContent = label
  element.setAttribute(attribute, '')
  element.style.cssText = 'border:1px solid var(--border,#e3e5e8);background:transparent;color:inherit;border-radius:8px;padding:8px 10px;font:inherit;font-size:13px'
  return element
}
