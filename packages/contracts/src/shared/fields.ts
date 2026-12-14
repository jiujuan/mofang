import { z } from 'zod/v4'

export const idSchema = z.string().regex(/^\S+$/)
export const textSchema = z.string().regex(/\S/)
export const revisionSchema = z.int().positive()
export const timestampSchema = z.iso.datetime()
export const sha256Schema = z.string().regex(/^[0-9a-f]{64}$/i)
