// Browser HostFiles adapter: file input plus public upload operation; unsupported native actions fail closed.
import {
  operationErrorMessage, uploadInputsOperation,
  type ArtifactPreview, type ArtifactReference, type ArtifactSaveResult, type InputRef,
} from '@mofang/contracts/public'
import type { HostFiles } from '../host-files.js'
import { HttpTransport, type HttpTransportOptions } from './transport.js'

export function createBrowserHostFiles(options: HttpTransportOptions = {}): HostFiles {
  const transport = new HttpTransport(options)
  return {
    async chooseAndUpload(workspaceId: string): Promise<readonly InputRef[]> {
      const files = await chooseFiles()
      if (files.length === 0) return []
      const encoded = await Promise.all(files.map(async file => ({
        name: file.name,
        content_base64: await readBase64(file),
      })))
      const result = await transport.invoke(uploadInputsOperation, { workspace_id: workspaceId, files: encoded }, {
        request_id: crypto.randomUUID(), idempotency_key: crypto.randomUUID(),
      })
      return result.input_refs
    },
    async previewArtifact(_input: ArtifactReference): Promise<ArtifactPreview> {
      throw unsupported()
    },
    async copyArtifact(_input: ArtifactReference): Promise<{ name: string }> {
      throw unsupported()
    },
    async copyText(text: string): Promise<void> {
      if (!navigator.clipboard?.writeText) throw unsupported()
      await navigator.clipboard.writeText(text)
    },
    async saveArtifactAs(_input: ArtifactReference): Promise<ArtifactSaveResult> {
      throw unsupported()
    },
  }
}

function unsupported() {
  const code = 'CAPABILITY_REQUIRED' as const
  return Object.assign(new Error(operationErrorMessage(code)), {
    code, phase: 'transport', message: operationErrorMessage(code), diagnostic_id: crypto.randomUUID(),
  })
}

function chooseFiles(): Promise<File[]> {
  return new Promise(resolve => {
    const input = document.createElement('input')
    input.type = 'file'
    input.multiple = true
    input.style.display = 'none'
    let settled = false
    const finish = (files: File[]) => {
      if (settled) return
      settled = true
      input.remove()
      resolve(files)
    }
    input.onchange = () => finish(Array.from(input.files ?? []))
    input.oncancel = () => finish([])
    document.body.append(input)
    input.click()
  })
}

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(reader.error ?? new Error('File read failed'))
    reader.onload = () => {
      const value = typeof reader.result === 'string' ? reader.result : ''
      resolve(value.slice(value.indexOf(',') + 1))
    }
    reader.readAsDataURL(file)
  })
}
