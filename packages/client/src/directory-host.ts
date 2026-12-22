import type { DirectoryChooseInput, DirectoryGrantView } from '@mofang/contracts/public'

// Host capability for native or browser directory selection, parallel to HostFiles.
export interface DirectoryHost {
  /** Returns a one-time grant view for the selected directory, or null when the user cancels. */
  chooseDirectory(input: DirectoryChooseInput): Promise<DirectoryGrantView | null>
}
