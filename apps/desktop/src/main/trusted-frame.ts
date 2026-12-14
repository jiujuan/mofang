import type { IpcMainInvokeEvent, WebContents } from 'electron'

export function isTrustedFrame(event: Pick<IpcMainInvokeEvent, 'sender' | 'senderFrame'>, contents: WebContents, page: string) {
  const frame = event.senderFrame
  return !contents.isDestroyed() && event.sender === contents && frame !== null &&
    frame === contents.mainFrame && frame.url === page
}
