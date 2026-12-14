import { defineConfig } from 'drizzle-kit'

export default defineConfig({
  dialect: 'sqlite',
  schema: './src/sqlite/schema/*.ts',
  out: './src/sqlite/migrations',
  strict: true,
})
