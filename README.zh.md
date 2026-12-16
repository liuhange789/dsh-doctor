# 插件体检官（Plugin Doctor）— 30 秒找出是哪个插件搞坏了你的 DSH

DSH 装到第六个插件之前都很顺，之后某个功能静默失效，却没人告诉你是哪个插件干的。插件体检官读一遍 profile，直接点名是哪两个插件在抢同一个包、同一个工具名、同一条路由、同一个 slot 或同一个环境变量，并告诉你该删哪一个。默认只读，只有你明确要求应用修复时才落盘，且先写可一键恢复的备份。

## 安装

```bash
dsh plugin --profile web add @liuhange/dsh-doctor
```

装好之后直接用一句话问，或者敲斜杠命令：

- `/doc-scan`  在命令行里扫描默认 profile
- 或者直接说需求，让模型调用工具

## 它给你什么

- 十二项检查：同名包多版本、工具名重复、路由与 slot 抢占、engines 越界、缺 bundle patch、peer 版本漂移、孤儿 generation、双份安装、共用环境变量、已移除 API、近期加载失败。
- 每条结论都带文件、字段或版本证据；拿不出证据的就不报。
- 修复方案默认 dry-run，真正应用前先写带时间戳的 profile 清单备份。
- `deep` 模式会读 `node_modules`，抓同一个插件装了两份的情况。

## 模型可调用的工具

| 工具 | 作用 | 风险 |
| --- | --- | --- |
| `doctor_scan` | 扫描一个 profile，返回带证据的问题列表 | R0 read-only |
| `doctor_explain_issue` | 展开单个问题的证据、成因与受影响插件 | R0 read-only |
| `doctor_plan_fix` | 执行修复方案（默认 dry-run）并返回备份编号 | R1 local write |

## 你可以敲的命令

| 命令 | 作用 |
| --- | --- |
| `/doc-scan` | 在命令行里扫描默认 profile |
| `/doc-fix` | 复核后应用修复方案 |

## 实际输出长这样

```text
0 issues found, 0 of them keep a plugin from working
profile: web · dsh: 0.2.2-rc.5 · plugins: 1

No collisions, no version drift, no missing bundle patches. Nothing to fix.
```

## 兼容性

- `dsh` >= 0.2.2-rc.5 < 0.3.0，实测版本 0.2.2-rc.5；Node >= 20。
- 以 DSH bundle 形式发布（`dsh.bundle.patch` + `cordis.patch.yml`），`--dump-config` 里能看到 `# == @liuhange/dsh-doctor` 这一层。
- MIT。不要账号、不发遥测、没有后端、也不要求自己的 API key：用 DSH 已配好的模型。

## 安全与数据

默认只读。唯一的写入是在你要求应用修复时改动 profile 清单，以及写自己的备份目录。不联网、不采集遥测。

## 限制

它不执行你的插件，所以运行时才抛错的插件只能从日志行里归因，不能复现。冲突按名字匹配而非行为：两个插件功能重叠但名字不同，不会被报出来。

---

[English README](./README.md) · 其他插件：[dsh-doctor](../dsh-doctor) 等本套十件
