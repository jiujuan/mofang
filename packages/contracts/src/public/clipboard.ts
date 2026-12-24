// Clipboard write contract for host-provided plain text copy over restricted desktop IPC.
import { z } from 'zod/v4'

export const copyTextInputSchema = z.strictObject({ text: z.string().min(1).max(8000) })
export const copyTextOutputSchema = z.strictObject({})
export type CopyTextInput = z.output<typeof copyTextInputSchema>
