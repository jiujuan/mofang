import process from 'node:process'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import electron from 'electron'

const profile = await mkdtemp(join(tmpdir(), 'mofang-smoke-'))
const executable = process.argv[2]
const args = executable ? [] : ['.']
const child = spawn(executable ?? electron, [...args, '--mofang-smoke', `--user-data-dir=${profile}`], {
  stdio: 'inherit', timeout: 30000,
})
const [code] = await once(child, 'exit')
if (code !== 0) throw new Error(`Desktop smoke failed (${code})`)
