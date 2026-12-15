import { z } from 'zod/v4'

export const idSchema = z.string().regex(/^\S+$/)
export const textSchema = z.string().regex(/\S/)
export const revisionSchema = z.int().positive()
export const timestampSchema = z.iso.datetime()
export const sha256Schema = z.string().regex(/^[0-9a-f]{64}$/i)
export const stableIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/)
// Magpie model IDs may contain a bracketed context-window suffix, e.g. deepseek-v4-pro[1M].
export const modelIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._[\]-]{0,127}$/)
export const eventSequenceSchema = z.int().positive()
export const gatewayRouteSchema = z.string().regex(/^(?!(?:auto|group)\/)[A-Za-z0-9][A-Za-z0-9._-]{0,127}\/[A-Za-z0-9][A-Za-z0-9._[\]-]{0,127}$/i)
