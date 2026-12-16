/**
 * Build: publish src/ as lib/ verbatim. The plugins only use Node built-ins, so
 * there is nothing to bundle; the DSH loader imports lib/index.js directly.
 */
import { cp, mkdir, rm } from 'node:fs/promises'
import path from 'node:path'

const root = process.cwd()
await rm(path.join(root, 'lib'), { recursive: true, force: true })
await mkdir(path.join(root, 'lib'), { recursive: true })
await cp(path.join(root, 'src'), path.join(root, 'lib'), { recursive: true })
console.log('built lib/')
