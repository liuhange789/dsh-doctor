import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { collectContext } from '../src/core/detect.js'
import { runChecks } from '../src/core/checks.js'
import { applyPlan, buildPlan } from '../src/core/plan.js'
import { counts } from '../src/kit/report.js'

async function pluginDir(home, name, manifest, source) {
  const dir = path.join(home, 'profiles', 'web', 'node_modules', ...name.split('/'))
  await mkdir(path.join(dir, 'lib'), { recursive: true })
  await writeFile(path.join(dir, 'package.json'), JSON.stringify(manifest, null, 2))
  if (source) await writeFile(path.join(dir, 'lib', 'index.js'), source)
  return dir
}

async function makeHome() {
  const home = await mkdtemp(path.join(os.tmpdir(), 'dsh-doctor-'))
  const profile = path.join(home, 'profiles', 'web')
  await mkdir(path.join(profile, 'node_modules', '.pnpm', 'alpha@2.0.0', 'node_modules', 'alpha'), { recursive: true })
  await mkdir(path.join(profile, 'node_modules', '.pnpm', 'alpha@1.0.0', 'node_modules', 'alpha'), { recursive: true })
  await writeFile(
    path.join(profile, 'package.json'),
    JSON.stringify(
      {
        name: 'dsh-profile-web',
        dependencies: { alpha: '^2.0.0', beta: '^1.0.0', gamma: '^1.0.0', delta: '^1.0.0' },
        dsh: { profile: { bundles: ['alpha', 'beta', 'gamma', 'delta'] } },
      },
      null,
      2,
    ),
  )
  await pluginDir(
    home,
    'alpha',
    { name: 'alpha', version: '2.0.0', engines: { dsh: '>=0.1.0 <0.2.0' }, dsh: { bundle: { patch: './cordis.patch.yml' } }, files: ['lib', 'cordis.patch.yml'] },
    "export const name='alpha'\nexport function apply(ctx){ ctx.tools.register({ name: 'shared_tool', description: 'x', execute(){} }); const k = process.env.ALPHA_SHARED_KEY }\n",
  )
  await pluginDir(
    home,
    'beta',
    { name: 'beta', version: '1.0.0', engines: { dsh: '>=0.2.0' }, dsh: { bundle: { patch: './cordis.patch.yml' } }, files: ['lib', 'cordis.patch.yml'] },
    "export function apply(ctx){ ctx.tools.register({ name: 'shared_tool', description: 'y', execute(){} }); const k = process.env.ALPHA_SHARED_KEY }\n",
  )
  await pluginDir(home, 'gamma', { name: 'gamma', version: '1.0.0', engines: { dsh: '>=0.2.0' }, files: ['lib'] }, 'export function apply(){}\n')
  await pluginDir(
    home,
    'delta',
    {
      name: 'delta',
      version: '1.0.0',
      engines: { dsh: '>=0.2.0' },
      dsh: { bundle: { patch: './cordis.patch.yml' } },
      files: ['lib', 'cordis.patch.yml'],
      peerDependencies: { '@deepseek-ai/cordis': '^3.0.0' },
    },
    'export function apply(){}\n',
  )
  await mkdir(path.join(home, 'profiles', 'web', 'node_modules', '@deepseek-ai', 'cordis'), { recursive: true })
  await writeFile(
    path.join(home, 'profiles', 'web', 'node_modules', '@deepseek-ai', 'cordis', 'package.json'),
    JSON.stringify({ name: '@deepseek-ai/cordis', version: '4.0.4' }),
  )
  return home
}

test('scan reports conflicts with evidence, not guesses', async () => {
  const home = await makeHome()
  const env = { ...process.env, DSH_HOME: home, DSH_VERSION: '0.2.2-rc.5' }
  try {
    const context = await collectContext({ env, profile: 'web' })
    const report = await runChecks(context)
    const codes = new Set(report.issues.map((issue) => issue.code))
    assert.ok(codes.has('D001'), 'duplicate versions')
    assert.ok(codes.has('D002'), 'duplicate tool names')
    assert.ok(codes.has('D004'), 'engines mismatch')
    assert.ok(codes.has('D005'), 'missing bundle patch')
    assert.ok(codes.has('D006'), 'peer drift')
    assert.ok(codes.has('D009'), 'shared env key')
    for (const issue of report.issues) {
      assert.ok(issue.evidence.length >= 1, `${issue.code} must carry evidence`)
    }
    const tally = counts(report)
    assert.ok(tally.critical + tally.high >= 4)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('plan is dry-run by default and apply writes a restorable backup', async () => {
  const home = await makeHome()
  const env = { ...process.env, DSH_HOME: home, DSH_VERSION: '0.2.2-rc.5' }
  try {
    const context = await collectContext({ env, profile: 'web' })
    const report = await runChecks(context)
    const removeIssue = report.issues.find((issue) => issue.code === 'D002')
    const plan = buildPlan(report, context, [removeIssue.id])
    assert.equal(plan.length, 1)
    assert.equal(plan[0].action, 'remove')

    const dataDir = path.join(home, 'plugin-data', 'dsh-doctor')
    const before = await readFile(path.join(context.profile.dir, 'package.json'), 'utf8')
    const dry = await applyPlan(plan, context, { mode: 'dry-run', dataDir })
    assert.equal(dry.applied, false)
    assert.equal(await readFile(path.join(context.profile.dir, 'package.json'), 'utf8'), before)

    const applied = await applyPlan(plan, context, { mode: 'apply', dataDir })
    assert.equal(applied.applied, true)
    const after = JSON.parse(await readFile(path.join(context.profile.dir, 'package.json'), 'utf8'))
    assert.equal(after.dependencies[plan[0].field.replace('dependencies.', '')], undefined)
    const backup = await readFile(path.join(dataDir, 'backups', applied.backupId, 'package.json'), 'utf8')
    assert.equal(backup, before)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('a removed API is flagged only where it is actually called', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'dsh-doctor-d010-'))
  try {
    const profile = path.join(home, 'profiles', 'web')
    await mkdir(profile, { recursive: true })
    await writeFile(
      path.join(profile, 'package.json'),
      JSON.stringify(
        { name: 'dsh-profile-web', dependencies: { epsilon: '^1.0.0' }, dsh: { profile: { bundles: ['epsilon'] } } },
        null,
        2,
      ),
    )
    await pluginDir(
      home,
      'epsilon',
      { name: 'epsilon', version: '1.0.0', engines: { dsh: '>=0.2.0' }, dsh: { bundle: { patch: './cordis.patch.yml' } }, files: ['lib', 'cordis.patch.yml'] },
      [
        "const TABLE = ['Session.events', 'ctx.agent.loop', 'ApiProxy', 'agent.inbox.push']",
        '// ctx.session.query was removed in 0.2.0',
        "export function apply(ctx){ ctx.tools.register({ name: 'eps', description: 'mentions ApiProxy only', execute(){ return TABLE.length } }) }",
        'export function legacy(ctx){ return ctx.session.query({ limit: 1 }) }',
      ].join('\n'),
    )
    const env = { ...process.env, DSH_HOME: home, DSH_VERSION: '0.2.2-rc.5' }
    const context = await collectContext({ env, profile: 'web' })
    const report = await runChecks(context)
    const removed = report.issues.filter((issue) => issue.code === 'D010')
    assert.deepEqual(
      removed.map((issue) => issue.id),
      ['D010-epsilon-ctx.session.query'],
    )
    assert.equal(removed[0].severity, 'critical')
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('the marker of a clean install is zero issues', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'dsh-doctor-clean-'))
  try {
    const profile = path.join(home, 'profiles', 'web')
    await mkdir(profile, { recursive: true })
    await writeFile(
      path.join(profile, 'package.json'),
      JSON.stringify(
        { name: 'dsh-profile-web', dependencies: { zeta: '^1.0.0' }, dsh: { profile: { bundles: ['zeta'] } } },
        null,
        2,
      ),
    )
    await pluginDir(
      home,
      'zeta',
      { name: 'zeta', version: '1.0.0', main: './lib/index.js', engines: { dsh: '>=0.2.0 <0.3.0' }, dsh: { bundle: { patch: './cordis.patch.yml' } }, files: ['lib', 'cordis.patch.yml'] },
      "export function apply(ctx){ ctx.tools.register({ name: 'zeta_tool', description: 'z', execute(){ return 'ok' } }) }\n",
    )
    const env = { ...process.env, DSH_HOME: home, DSH_VERSION: '0.2.2-rc.5' }
    const report = await runChecks(await collectContext({ env, profile: 'web' }))
    assert.deepEqual(report.issues.map((issue) => issue.code), [])
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('a missing profile is reported instead of crashing', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'dsh-doctor-empty-'))
  try {
    const context = await collectContext({ env: { ...process.env, DSH_HOME: home }, profile: 'ghost' })
    const report = await runChecks(context)
    assert.equal(report.issues[0].code, 'D000')
    assert.equal(report.issues[0].severity, 'critical')
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
