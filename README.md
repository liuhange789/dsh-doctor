# Plugin Doctor — find the plugin that broke your DSH

DSH runs fine until the sixth plugin, then something stops working and nothing tells you what. Plugin Doctor reads one profile, names the two plugins fighting over the same package, tool name, route, slot or env key, and says which one to drop. Read-only: it never edits a file unless you ask it to apply a fix, and then it writes a backup you can restore with one command.

## Install

```bash
dsh plugin --profile web add @liuhange/dsh-doctor
```

Then just ask in plain language, or run the slash command:

- `/doc-scan`  scan the default profile from the command line
- or ask in words and let the model pick the tool

## What it gives you

- Twelve checks: duplicate versions, duplicate tool names, route and slot collisions, engines range, missing bundle patch, peer drift, orphaned generations, double installs, shared env keys, removed APIs, recent load errors.
- Every issue cites the file, field or version it came from. No evidence, no issue.
- Fix plans are dry-run first; applying writes a timestamped backup of the profile manifest.
- `deep` mode also reads `node_modules` to catch the same plugin installed twice.

## Tools the model can call

| Tool | What it does | Risk |
| --- | --- | --- |
| `doctor_scan` | scan one profile and return issues with evidence | R0 read-only |
| `doctor_explain_issue` | full evidence, cause and affected plugins for one issue id | R0 read-only |
| `doctor_plan_fix` | dry-run or apply a fix plan, with a backup id | R1 local write |

## Commands you can type

| Command | What it does |
| --- | --- |
| `/doc-scan` | scan the default profile from the command line |
| `/doc-fix` | apply a fix plan after reviewing it |

## What you actually see

```text
0 issues found, 0 of them keep a plugin from working
profile: web · dsh: 0.2.2-rc.5 · plugins: 1

No collisions, no version drift, no missing bundle patches. Nothing to fix.
```

## Compatibility

- `dsh` >= 0.2.2-rc.5 < 0.3.0, tested on 0.2.2-rc.5. Node >= 20.
- Ships as a DSH bundle (`dsh.bundle.patch` + `cordis.patch.yml`), so `--dump-config` shows a `# == @liuhange/dsh-doctor` layer.
- MIT. No account, no telemetry, no backend, and no API key of its own: it uses the model DSH already has.

## Safety and data

Read-only by default. The only writes are the profile manifest, when you ask it to apply a fix, and its own backup directory. No network, no telemetry.

## Limits

It does not run your plugins, so a plugin that throws at runtime is reported from its log line, not reproduced. Collisions are matched by name, not by behaviour: two plugins doing the same job differently are not reported.

---

[中文说明](./README.zh.md)
