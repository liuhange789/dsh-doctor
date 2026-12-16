import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'

/** Minimal JSON store with atomic writes (write temp, then rename). */
export class JsonStore {
  constructor(file, fallback = null) {
    this.file = file
    this.fallback = fallback
    this.value = null
  }

  async load() {
    try {
      this.value = JSON.parse(await readFile(this.file, 'utf8'))
    } catch {
      this.value = this.fallback === null ? null : structuredClone(this.fallback)
    }
    return this.value
  }

  async save(next) {
    this.value = next
    await mkdir(path.dirname(this.file), { recursive: true })
    const temp = `${this.file}.${process.pid}.tmp`
    await writeFile(temp, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
    await rename(temp, this.file)
    return next
  }

  async update(mutator) {
    const current = this.value ?? (await this.load())
    const next = await mutator(current)
    return this.save(next ?? current)
  }
}

/** Append-only JSONL log with size cap; keeps the newest `maxLines`. */
export class JsonlLog {
  constructor(file, options = {}) {
    this.file = file
    this.maxLines = options.maxLines ?? 2000
  }

  async append(record) {
    await mkdir(path.dirname(this.file), { recursive: true })
    let lines = []
    try {
      lines = (await readFile(this.file, 'utf8')).split('\n').filter(Boolean)
    } catch {
      lines = []
    }
    lines.push(JSON.stringify(record))
    if (lines.length > this.maxLines) lines = lines.slice(lines.length - this.maxLines)
    await writeFile(this.file, `${lines.join('\n')}\n`, 'utf8')
    return record
  }

  async readAll() {
    try {
      return (await readFile(this.file, 'utf8'))
        .split('\n')
        .filter(Boolean)
        .map((line) => {
          try {
            return JSON.parse(line)
          } catch {
            return null
          }
        })
        .filter(Boolean)
    } catch {
      return []
    }
  }
}
