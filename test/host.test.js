import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { apply, inject, name } from '../src/index.js'

function mockCtx() {
  const commands = new Map()
  const tools = new Map()
  return {
    commands,
    tools,
    log() {},
    commandsApi: {
      register(definition) {
        commands.set(definition.name, definition)
        return () => commands.delete(definition.name)
      },
    },
    toolsApi: {
      register(definition) {
        tools.set(definition.name, definition)
        return () => tools.delete(definition.name)
      },
    },
  }
}

async function makeHome() {
  const home = await mkdtemp(path.join(os.tmpdir(), 'dsh-doctor-host-'))
  const profile = path.join(home, 'profiles', 'web')
  await mkdir(path.join(profile, 'node_modules', 'alpha', 'lib'), { recursive: true })
  await writeFile(path.join(profile, 'package.json'), JSON.stringify({ name: 'p', dependencies: { alpha: '^1.0.0' }, dsh: { profile: { bundles: ['alpha'] } } }))
  await writeFile(
    path.join(profile, 'node_modules', 'alpha', 'package.json'),
    JSON.stringify({ name: 'alpha', version: '1.0.0', engines: { dsh: '>=0.1.0 <0.2.0' }, dsh: { bundle: { patch: './cordis.patch.yml' } }, files: ['lib', 'cordis.patch.yml'] }),
  )
  await writeFile(path.join(profile, 'node_modules', 'alpha', 'lib', 'index.js'), 'export function apply(ctx){ ctx.tools.register({ name: "alpha_tool" }) }\n')
  return home
}

test('plugin exposes the DSH contract', () => {
  assert.equal(name, 'dsh-doctor')
  assert.deepEqual([...inject], ['tools', 'commands'])
})

test('scan, explain and fix run against a real profile directory', async () => {
  const home = await makeHome()
  const previous = { ...process.env }
  process.env.DSH_HOME = home
  process.env.DSH_VERSION = '0.2.2-rc.5'
  try {
    const state = mockCtx()
    const ctx = { ...state, commands: state.commandsApi, tools: state.toolsApi }
    const dispose = apply(ctx, { profile: 'web', dataDir: path.join(home, 'plugin-data', 'dsh-doctor') })
    assert.ok(state.tools.has('doctor_scan'))
    assert.ok(state.tools.has('doctor_plan_fix'))
    assert.ok(state.commands.has('doc-scan'))

    const scanText = await state.tools.get('doctor_scan').execute({ profile: 'web' }, {})
    assert.match(scanText, /issues found/)
    const id = /(D004-[^\s|]+)/.exec(scanText)?.[1]
    assert.ok(id, 'expected a D004 issue id in the scan output')

    const explained = await state.tools.get('doctor_explain_issue').execute({ issueId: id }, {})
    assert.match(explained, /evidence/)

    const dry = await state.tools.get('doctor_plan_fix').execute({ issueIds: [id], mode: 'dry-run' }, {})
    assert.match(dry, /Dry-run/)

    const command = await state.commands.get('doc-scan').handler({ rawInput: '' })
    assert.equal(command.kind, 'success')
    assert.match(command.text, /profile: web/)

    dispose()
    assert.equal(state.tools.size, 0)
  } finally {
    process.env = previous
    await rm(home, { recursive: true, force: true })
  }
})
