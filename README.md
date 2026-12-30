# claude-code-plugin-dev [![Build](https://github.com/Cloud-Officer/claude-code-plugin-dev/actions/workflows/build.yml/badge.svg)](https://github.com/Cloud-Officer/claude-code-plugin-dev/actions/workflows/build.yml)

Claude Code plugin for development workflow automation.

## Table of Contents

* [Introduction](#introduction)
  * [Features](#features)
* [Installation](#installation)
  * [Quick Start](#quick-start)
  * [Enable the Xcode MCP (macOS)](#enable-the-xcode-mcp-macos)
  * [Configure Remote MCPs (optional)](#configure-remote-mcps-optional)
  * [Avoid repeated sign-ins (optional)](#avoid-repeated-sign-ins-optional)
  * [Google Workspace MCP (optional)](#google-workspace-mcp-optional)
  * [Complementary Plugins (optional)](#complementary-plugins-optional)
  * [Configure Environment Variables](#configure-environment-variables)
  * [Multi-Account Setups (direnv)](#multi-account-setups-direnv)
  * [Recommended Permissions](#recommended-permissions)
* [Usage](#usage)
  * [Skills](#skills)
  * [Language Servers (LSPs)](#language-servers-lsps)
  * [Workspace context hook](#workspace-context-hook)
  * [direnv reload hook](#direnv-reload-hook)
  * [AWS SSO login hook](#aws-sso-login-hook)
  * [Mods](#mods)
  * [Local Development](#local-development)
* [Contributing](#contributing)

## Introduction

`claude-code-plugin-dev` is the source repository for **`co-dev`**, a Claude Code plugin that automates day-to-day
development workflows. It bundles 42 skills — issue tracking, PR creation, deep code review, test generation, linting,
documentation reviews, cloud cost audits, cloud, email-marketing, SMS and voice, Xcode and app-store operations, and reporting — plus a read-only research subagent, 13 language servers and 15 MCP servers
that Claude Code loads automatically once the plugin is installed.

It is aimed at engineering teams that want these workflows available in every repository without wiring up each
integration by hand. Credentials are always read from environment variables, never stored in the plugin, so the same
install works across multiple accounts and tenants.

### Features

* Issue tracking integration (GitHub Issues and Jira)
* Cross-source research — a read-only subagent answers "why", "what was decided" and "who owns" questions from code, git history, PRs, Jira and Confluence, and returns a short cited answer instead of raw results
* Resolved-issue audits — verify a claimed fix exists in the current codebase, then close or reopen the issue
* Automated deep code reviews using parallel agents
* PR generation with commit messages
* Linting and code quality checks
* Automated test generation with coverage enforcement across 10 languages (RSpec, PHPUnit/Pest, pytest, Jest/Vitest, xUnit, Swift Testing/XCUITest, Kotest, Go, GoogleTest, Rust)
* Codebase migration between languages and frameworks via a six-step rulebook/translate/compile/test/verify engine
* Security and infrastructure-compliance auditing (secrets, injection, auth, storage, IaC) with OWASP taxonomy mapping for ISO 27001 audits
* Database schema documentation and natural language querying
* Project documentation review (README, architecture, user guide)
* User-facing copy audits (microcopy, voice & tone, i18n readiness)
* SEO / GEO and front-end web quality audits (performance, Core Web Vitals, accessibility), plus cookie-consent banner checks via the optional CookieYes MCP
* Sprint work summaries grouped by repository
* Weekly development and project-status reports from Jira, GitHub, and monday.com
* Tracker coverage checks — verify a planning doc's items exist in monday.com and/or Jira
* Translation asset management via Loco (localise.biz) API, including Apple String Catalogs (`.xcstrings`), plus local checks of key parity, placeholders, CLDR plural forms and ICU messages, and pseudo-locale generation
* monday.com board, item, and work-management operations
* Ongage email marketing — contacts, lists, segments, campaigns, transactional email/SMS, and analytics, with full read/write access
* Twilio SendGrid email — mail send, Marketing Campaigns contacts, lists, segments and single sends, dynamic templates, suppressions, stats, account administration, sender authentication, settings and webhooks, with full read/write access
* Twilio messaging and voice — SMS, MMS and WhatsApp sends and delivery troubleshooting, calls and recordings, phone numbers, Messaging Services, Verify codes, Lookup, Conversations, usage, pricing and debugger alerts, subaccounts and API keys, with full read/write access
* TestRail test management — projects, suites, sections, cases, runs, plans, results (including pushing CI results), milestones, attachments, reports, and users, with full read/write access
* Firebase Crashlytics crash analysis via BigQuery
* Figma design-to-code review for Android, iOS, and web — rendering the real UI on iOS (SwiftUI previews or the simulator) and web (headless browser) rather than comparing the design against source alone
* PayPal payment management
* AWS infrastructure management and documentation search
* AWS cost optimization audits — 3 months vs the same 3 months last year, per-domain parallel agents, adversarial verification of every dollar figure (never recommends Reserved Instances or Savings Plans)
* Google Cloud infrastructure management via gcloud
* New Relic observability data and alert management
* Heroku application management and deployment
* Production / RC / beta monitoring triage across admin dashboards, New Relic, CloudWatch, Heroku, and Crashlytics, with severity-ranked proposed issues
* Local Xcode build/run/test/debug loop for iOS, macOS, watchOS, tvOS and visionOS — schemes, destinations, test plans, LLDB, SwiftUI previews, simulator UI automation, String Catalogs, and Apple's crash and field performance reports
* App Store Connect management (builds, TestFlight, reviews, IAPs, Xcode Cloud), an iOS pre-submission check (privacy manifest, required-reason APIs, SDK manifests, purpose strings, tracking, SDK minimum, listing limits) and a crash-based phased-release gate
* Google Play Store review management and analytics, Android pre-submission checks and staged-rollout gate
* Google Workspace integration (Gmail, Calendar, Drive, Docs, Sheets, Slides, Forms, Tasks, Contacts, Chat) via optional [`workspace-mcp`](#google-workspace-mcp-optional) setup
* Long runs that never wait unseen: a [hook](#ask-guard-hook) stops a long turn from ending on a plain-text question, and a [desktop notification](#waiting-notification-hook) fires whenever Claude waits for you
* Outputs that cite only what was opened: a [claim guard](#claim-guard-hook) checks every doc, report, PR body, comment, email, Slack message and final answer for URLs, files, lines, tickets and PRs never opened in the session, and every session and subagent gets the rule that each claim carries its source
* Interface [mods](#mods): clickable ticket links, a progress line above the prompt, milestone notices, gate checklists, a shared progress board, a live pane for parallel runs, report cards and a status line of counts

## Installation

### Quick Start

Install the **required** set on every machine, add the plugin, then pick from the **optional** list — those are only
needed if you use the skills that call them.

| Component                               | Required?    | Needed for                                                                                                                                                                                                                                                                             |
|-----------------------------------------|--------------|----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| Claude Code                             | **Required** | Everything                                                                                                                                                                                                                                                                             |
| `git` (Git for Windows on Windows)      | **Required** | Any skill that reads history, branches, or diffs. On Windows it also provides Git Bash, which Claude Code's Bash tool — and so every skill's shell commands (`curl`, `sed`, `awk`) — runs in                                                                                           |
| `node` (`npm` / `npx`)                  | **Required** | Bundled MCP servers started with `npx` (`context7`, `chrome-devtools`, both `playwright` servers, the database and `gcloud` MCPs) and npm-installed LSPs                                                                                                                               |
| `uv` (`uvx`)                            | **Required** | Bundled MCP servers started with `uvx` (`fetch`, `aws`, `redis`, `playstore`)                                                                                                                                                                                                          |
| `jq`                                    | **Required** | JSON parsing in `code-review-deep`, `review-readme`, and the GitHub, Jira, and Loco skills                                                                                                                                                                                             |
| `direnv` (plus PowerShell 7 on Windows) | **Required** | Loading each repo's credentials (`GITHUB_TOKEN`, `JIRA_*`, database and cloud variables) from its `.envrc` — see [Multi-Account Setups (direnv)](#multi-account-setups-direnv)                                                                                                         |
| `github-mcp-server` and/or `gh`         | Optional     | GitHub skills: `create-pr`, `create-issue`, `work-issue`, `verify-resolved-issues`, `weekly-dev-report`, `code-review-deep`. The MCP is preferred and `gh` is the fallback — either one is enough. Without the MCP binary, the bundled `github` server just shows as failed to connect |
| Google Chrome                           | Optional     | The bundled `chrome-devtools` MCP, used by `review-seo` and `review-design` for rendered-page checks, and the bundled `playwright` MCP, for ad-hoc browser automation                                                                                                                  |
| Playwright WebKit                       | Optional     | The bundled `playwright-webkit` MCP, for driving Safari's engine (WebKit) — no skill requires it                                                                                                                                                                                       |
| Service CLIs                            | Optional     | The matching skill — see the **Setup** column in the [Skills](#skills) table                                                                                                                                                                                                           |
| Database CLIs                           | Optional     | `query-db` and `analyze-db`, for the engines you point them at                                                                                                                                                                                                                         |
| `oasdiff`                               | Optional     | The API compatibility check in `code-review-deep`, which compares OpenAPI specs by hand without it                                                                                                                                                                                     |
| Language servers (LSPs)                 | Optional     | Real type information for the languages you write — see [Language Servers (LSPs)](#language-servers-lsps)                                                                                                                                                                              |
| Xcode 27+ (macOS)                       | Optional     | The `xcode` skill and MCP — see [Enable the Xcode MCP](#enable-the-xcode-mcp-macos)                                                                                                                                                                                                    |

To verify the install, start Claude Code and run `/plugin` to confirm `co-dev` is installed, then `/mcp` to see which
bundled MCP servers connected — servers whose optional tool or credentials are missing show as failed and only affect
the skills that use them.

The plugin pins no version, so updates track the latest commit on `master`: run `claude plugin marketplace update cloud-officer`
then `claude plugin update co-dev@cloud-officer`, or turn on auto-update for the marketplace under `/plugin` → **Marketplaces**.

#### macOS (Homebrew)

**Required.** Install [Homebrew](https://brew.sh) first if you don't have it, then:

```bash
brew install --cask claude-code
brew install git node uv jq direnv
```

Then add the direnv shell hook from [Multi-Account Setups (direnv)](#multi-account-setups-direnv).

**Install the plugin** — from a terminal (or run the same steps as `/plugin marketplace add` and `/plugin install` inside Claude Code):

```text
claude plugin marketplace add cloud-officer/claude-code-plugin-dev
claude plugin install co-dev@cloud-officer
```

**Optional — install only what you use.**

GitHub skills (one of the two is enough; the MCP is preferred):

```bash
brew install github-mcp-server # GitHub's official MCP server binary — verified against v1.12.2
brew install gh
```

Browsers:

```bash
brew install --cask google-chrome # chrome-devtools MCP (review-seo, review-design) and playwright MCP
npx @playwright/mcp install-browser webkit # playwright-webkit MCP (Safari engine)
```

Service CLIs (each maps to a skill in the [Skills](#skills) table below):

```bash
brew install awscli heroku newrelic-cli # aws, review-aws-cost, heroku, newrelic
brew install --cask gcloud-cli # gcloud; also provides bq for crashlytics and query-db on BigQuery
brew tap ankitpokhrel/jira-cli && brew install jira-cli # Jira CLI fallback (create-issue, sprint-summary, …)
brew install mint && mint install zelentsov-dev/asc-mcp@v4.1.6 # appstore (MCP)
brew install asc # appstore (CLI fallback)
```

Database CLIs — only for the engines you point `query-db` / `analyze-db` at:

```bash
brew install libpq mysql-client mongosh redis # psql, mysql, mongosh, redis-cli
brew link --force libpq mysql-client # both are keg-only; this puts psql and mysql on PATH
```

A MySQL server whose user still uses `mysql_native_password` rejects the current `mysql-client` (9.x and later).
For those, also run `brew install mysql@8.4`: `query-db` and `analyze-db` use its client whenever it is installed.

`sqlite3` and `curl` (used for Elasticsearch) ship with macOS; `bq` comes with `gcloud-cli` above.

The bundled `xcode` MCP server needs **Xcode 27 or later** and one extra toggle — see
[Enable the Xcode MCP](#enable-the-xcode-mcp-macos) below. On Linux and Windows it simply fails to start and the rest of
the plugin is unaffected.

Language servers (LSPs) — only what you write. Each binary needs to be on your PATH for that language to activate:

```bash
# JavaScript/TypeScript (covers .ts/.tsx/.js/.jsx/.mts/.cts/.mjs/.cjs)
# TypeScript 7+ uses its own built-in server (tsc --lsp); typescript-language-server serves TypeScript 5 and 6
npm i -g typescript typescript-language-server

# Python (covers .py/.pyi)
brew install pyright

# Ruby (covers .rb/.rake/.gemspec/.ru)
brew install ruby
gem install ruby-lsp

# Go (covers .go)
brew install go
go install golang.org/x/tools/gopls@latest # lands in ~/go/bin — add it to PATH

# Bash/shell (covers .sh/.bash/.zsh)
npm i -g bash-language-server

# Rust (covers .rs)
brew install rustup && rustup default stable
rustup component add rust-analyzer

# YAML (covers .yml/.yaml; provides GitHub Actions/k8s schema validation)
npm i -g yaml-language-server

# Swift (covers .swift) — bundled with Xcode, no install needed if Xcode is installed

# PHP (covers .php)
npm i -g intelephense

# Kotlin (covers .kt/.kts) — JetBrains' official LSP, bundles its own Java runtime
# Use this tap formula, not the `kotlin-lsp` cask: macOS blocks the cask's quarantined intellij-server ("Apple could
# not verify…") and "Move to Trash" deletes it. Clearing the flag with xattr only lasts until the next cask upgrade.
# If you already use the cask, remove it and its cached download first (the formula reuses that quarantined file):
#   brew uninstall --cask kotlin-lsp
#   brew tap JetBrains/utils && rm -f "$(brew --cache --formula JetBrains/utils/kotlin-lsp)"
# Then keep --formula: a bare `brew install kotlin-lsp` picks the cask.
brew install --formula JetBrains/utils/kotlin-lsp

# Java (covers .java) — pulls in openjdk
brew install jdtls

# C/C++/Objective-C (covers .c/.cpp/.h/.hpp/.m/.mm) — llvm is keg-only, so link just clangd onto PATH
brew install llvm && ln -sf "$(brew --prefix llvm)/bin/clangd" "$(brew --prefix)/bin/clangd"

# Perl (covers .pl/.pm/.t) — perl itself ships with macOS
npm i -g perlnavigator-server
```

Each LSP is **inert until matching files exist** — you only pay startup cost in repos that actually have those file
types.

#### Linux (Debian/Ubuntu)

**Required:**

```bash
curl -fsSL https://claude.ai/install.sh | bash
sudo apt update && sudo apt install -y curl git jq direnv nodejs npm
curl -LsSf https://astral.sh/uv/install.sh | sh
echo 'eval "$(direnv hook bash)"' >> ~/.bashrc
```

**Install the plugin** — from a terminal (or run the same steps as `/plugin marketplace add` and `/plugin install` inside Claude Code):

```text
claude plugin marketplace add cloud-officer/claude-code-plugin-dev
claude plugin install co-dev@cloud-officer
```

**Optional — install only what you use:**

* GitHub skills: [`github-mcp-server`](https://github.com/github/github-mcp-server/releases) (verified against v1.12.2)
  and/or [`gh`](https://github.com/cli/cli/blob/trunk/docs/install_linux.md).
* Browsers: Google Chrome for the `chrome-devtools` and `playwright` MCPs;
  `npx @playwright/mcp install-browser --with-deps webkit` for the `playwright-webkit` MCP.
* Service CLIs: each tool ships its own Linux installer — see official docs for `aws`, `gcloud`, `heroku`, `newrelic`,
  `jira-cli`. App Store Connect is macOS-only.
* Database CLIs: `sudo apt install -y postgresql-client default-mysql-client redis-tools sqlite3`, plus
  [`mongosh`](https://www.mongodb.com/docs/mongodb-shell/install/).
* Language servers (LSPs): the `npm`, `gem`, `go install`, and `rustup` install commands listed under the macOS section
  are cross-platform. Use your distro's package manager for `clangd` (often `clang-tools` or `llvm`) and `pyright` (or
  `pip install pyright`). Swift LSP requires Xcode (macOS only).

#### Windows (Scoop)

**Required.** Git for Windows is required here, not just recommended: Claude Code runs its Bash tool through Git Bash,
the skills' shell commands rely on the `bash`, `curl`, `sed`, and `awk` it ships, and direnv uses its `bash` to evaluate
`.envrc` files — without it Claude Code falls back to PowerShell and those commands break. PowerShell 7 is required
because direnv's PowerShell hook needs 7.2+; the built-in Windows PowerShell 5.1 is too old.

```powershell
# From the built-in Windows PowerShell: install PowerShell 7, then reopen the terminal as "PowerShell 7"
winget install --id Microsoft.PowerShell -e

# Git for Windows (default install path C:\Program Files\Git, which Claude Code and direnv expect)
winget install --id Git.Git -e

# Scoop (package manager, no admin rights needed)
Set-ExecutionPolicy -ExecutionPolicy RemoteSigned -Scope CurrentUser
irm get.scoop.sh | iex

# Claude Code, then the rest of the required tools
irm https://claude.ai/install.ps1 | iex
scoop install nodejs-lts uv jq direnv
```

Then set up the direnv hook with the Windows steps in [Multi-Account Setups (direnv)](#multi-account-setups-direnv).

If Claude Code reports it can't find Git Bash, point it at `C:\Program Files\Git\bin\bash.exe` with
`CLAUDE_CODE_GIT_BASH_PATH` in the `env` block of `~/.claude/settings.json`.

**Install the plugin** — from a terminal (or run the same steps as `/plugin marketplace add` and `/plugin install` inside Claude Code):

```text
claude plugin marketplace add cloud-officer/claude-code-plugin-dev
claude plugin install co-dev@cloud-officer
```

**Optional — install only what you use.**

GitHub skills (one of the two is enough; the MCP is preferred):

```powershell
scoop install github-mcp-server # GitHub's official MCP server binary — verified against v1.12.2
scoop install gh
```

Browsers:

```powershell
winget install --id Google.Chrome -e # chrome-devtools MCP (review-seo, review-design) and playwright MCP
npx @playwright/mcp install-browser webkit # playwright-webkit MCP (Safari engine)
```

Service CLIs (each maps to a skill in the [Skills](#skills) table below):

```powershell
scoop bucket add extras
scoop install aws heroku-cli # aws, review-aws-cost, heroku
scoop install gcloud # gcloud; also provides bq for crashlytics and query-db on BigQuery
scoop install jira-cli # Jira CLI fallback (create-issue, sprint-summary, …)
scoop bucket add newrelic-cli https://github.com/newrelic/newrelic-cli.git; scoop install newrelic-cli # newrelic
```

`appstore` (App Store Connect) and `xcode` are macOS-only.

Database CLIs — only for the engines you point `query-db` / `analyze-db` at:

```powershell
scoop bucket add extras # mongosh lives here
scoop install postgresql mysql mongosh redis sqlite # psql, mysql, mongosh, redis-cli, sqlite3
```

The `postgresql`, `mysql`, and `redis` packages also contain the servers, but nothing starts unless you run it — the
skills only use the clients. `curl` (used for Elasticsearch) ships with Windows 10+ and Git Bash; `bq` comes with
`gcloud` above.

Language servers (LSPs) — only what you write:

```powershell
# JavaScript/TypeScript, Python, Bash, YAML, PHP
npm i -g typescript typescript-language-server pyright bash-language-server yaml-language-server intelephense

# Ruby — the MSYS2 toolchain is needed to build ruby-lsp's native extensions
scoop install ruby msys2
ridk install
gem install ruby-lsp

# Go
scoop install go
go install golang.org/x/tools/gopls@latest

# Rust
scoop install rustup
rustup component add rust-analyzer

# Java
scoop bucket add java
scoop install temurin21-jdk jdtls

# C/C++/Objective-C
scoop install llvm

# Perl
scoop install perl
npm i -g perlnavigator-server
```

Kotlin has no package: download the Windows zip from the
[kotlin-lsp releases](https://github.com/Kotlin/kotlin-lsp/releases), unpack it, and add the unpacked folder (the one
containing `kotlin-lsp.cmd`) to your user `PATH`. It bundles its own Java runtime. Swift LSP is macOS-only (requires
Xcode).

### Enable the Xcode MCP (macOS)

The plugin declares an `xcode` MCP server (`xcrun mcpbridge`) that backs the [`xcode`](#skills) skill. It is bundled, so
there is nothing to install — but Xcode ships it **off**, and it is macOS-only. One of the two setups below is required
before the `mcp__xcode__*` tools appear:

* **With Xcode open** — Xcode → Settings → Intelligence → Model Context Protocol → tick **Allow external agents to use
  Xcode tools**. The bridge attaches to the Xcode selected by `xcode-select`.
* **Headless**, so the tools also work with Xcode closed:

  ```bash
  sudo xcrun mcp-server enable # one-time
  xcrun mcp-server start
  xcrun mcp-server status # expect "Permission: enabled" + "mcp-server: running"
  ```

Headless mode gives up the Canvas, the view debugger and the Organizer window; building, testing, LLDB and previews all
still work.

**Two things to know before you turn it on:**

* **It is not cheap.** The server exposes 54 tools — roughly 36k tokens of schema in every session, in every repository,
  because `mcpbridge` has no way to serve a subset. If most of your work is not Apple-platform work, disable it per
  project with `"disabledMcpjsonServers": ["xcode"]` in that repo's `.claude/settings.json`, or globally in
  `~/.claude/settings.json`.
* **It can write.** The tools can edit source, move and delete files, change build settings and entitlements, run
  arbitrary code snippets and issue LLDB commands against a live process. The `xcode` skill requires confirmation before
  any of those, but the permission grant below is broad — `mcp__xcode__*` auto-approves reads and writes alike.

`xcrun` resolves to whichever Xcode `xcode-select -p` points at. To run the bridge against a beta toolchain instead,
export `DEVELOPER_DIR` in the shell (or the [direnv](#multi-account-setups-direnv) `.envrc`) you launch Claude Code
from — the server inherits it at spawn time:

```bash
export DEVELOPER_DIR=/Applications/Xcode-beta.app/Contents/Developer
```

### Configure Remote MCPs (optional)

Some skills use remote MCP servers (no local install). Add only the ones you'll use — `claude mcp add` defaults to
**local scope**, so each is registered for the current folder only rather than always-loaded for every project:

```bash
claude mcp add atlassian --transport http https://mcp.atlassian.com/v2/mcp
claude mcp add bigquery --transport http https://bigquery.googleapis.com/mcp
claude mcp add cookieyes --transport http https://app.cookieyes.com/mcp
claude mcp add figma --transport http https://mcp.figma.com/mcp
claude mcp add monday --transport http https://mcp.monday.com/mcp --header 'Authorization: Bearer ${MONDAY_TOKEN}'
claude mcp add newrelic --transport http https://mcp.newrelic.com/mcp/
claude mcp add paypal --transport http https://mcp.paypal.com/http
```

Most prompt for OAuth on first use. **monday** is the exception — it authenticates with a personal access token instead
of OAuth, so it takes a Bearer header (the token stays a runtime `${MONDAY_TOKEN}` reference, never written into the
stored config). **cookieyes** also needs the CookieYes account owner to turn on **Enable OAuth-based access** under
profile menu → **MCP access** before the OAuth login succeeds. Skills that need a remote MCP fall back to a CLI when one exists — see the **Setup** column in the
[Skills](#skills) table for which skill needs which.

**Naming caveat for multi-tenant setups.** Each server name owns exactly one OAuth grant — Claude Code stores the access
token keyed by the name and reuses it for every call. If you work across multiple tenants of the same service (e.g. two
Atlassian sites, two New Relic accounts) from different folders on one machine, **give each instance a distinct name**
rather than reusing the bare name. Otherwise the OAuth token from whichever folder authorized first leaks into the other
folder, even though local-scope registration looks isolated.

```bash
# in ~/work/companya
claude mcp add atlassian-companya --transport http https://mcp.atlassian.com/v2/mcp

# in ~/work/companyb
claude mcp add atlassian-companyb --transport http https://mcp.atlassian.com/v2/mcp
```

This applies to every OAuth-at-connect remote MCP listed above (`atlassian`, `bigquery`, `cookieyes`, `figma`, `newrelic`, `paypal`) — not to stdio servers like
`google-workspace`, which select identity per-call via a parameter. If you rename instances, update the [Recommended Permissions](#recommended-permissions) entries to allow each variant.

### Avoid repeated sign-ins (optional)

OAuth sessions for New Relic and Google expire, and Google Workspace orgs can force re-authentication on a schedule. To
stop `newrelic`, `crashlytics`, `triage-monitoring` and `query-db` on BigQuery asking you to sign in again, give each
project long-lived credentials in its `.envrc`:

```bash
# New Relic: a User API key (NRAK-…) has no expiry unless revoked. The newrelic CLI reads these directly, no profile needed
export NEW_RELIC_API_KEY=NRAK-...
export NEW_RELIC_ACCOUNT_ID=1234567
export NEW_RELIC_REGION=US

# Google Cloud: a service-account key file, used by bq instead of your gcloud login
export GOOGLE_APPLICATION_CREDENTIALS="$HOME/.config/gcloud/keys/<project>-bq-reader.json"
export CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE="$GOOGLE_APPLICATION_CREDENTIALS"
```

To make the New Relic MCP use the same key instead of OAuth, register it with a header. The single quotes keep
`${NEW_RELIC_API_KEY}` a runtime reference, never written into the stored config:

```bash
claude mcp add newrelic-<project> --transport http https://mcp.newrelic.com/mcp/ --header 'Api-Key: ${NEW_RELIC_API_KEY}'
```

The Google service account needs **BigQuery Job User** on `BQ_PROJECT` and **BigQuery Data Viewer** on the Crashlytics
dataset, and on the sessions dataset when `BQ_SESSIONS_DATASET` is set. Keep the key file outside every repo with
`chmod 600`, since it never expires; your organization's policy may block creating service-account keys. Set `CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE` only in projects where `bq` should use
the key: it applies to every `gcloud` command run in that folder.

### Google Workspace MCP (optional)

The
`co-dev` plugin focuses on engineering workflows (issues, PRs, code review, deployments). Pair it with the open-source [`workspace-mcp`](https://github.com/taylorwilsdon/google_workspace_mcp) server to add Gmail, Calendar, Drive, Docs, Sheets, Slides, Forms, Tasks, Contacts, and Google Chat — useful alongside several of this plugin's skills (e.g.
`weekly-dev-report` can email the report directly once Gmail is wired up, and
`sprint-summary` output can be pasted straight into a shared Doc or Calendar event).

This MCP is **not bundled** with the plugin — the steps below are independent and only needed if you want Workspace
access from Claude Code.

#### Step 1 — Google Cloud admin setup (one-time, per Workspace org)

Sign in at [console.cloud.google.com](https://console.cloud.google.com) **with your Workspace admin account** — the org
must be associated with the project, otherwise the **Internal** audience option will not appear later.

1. **Create the project** — top-bar dropdown → **New Project** → name `workspace-mcp`, **Organization** = your Workspace org (e.g. `yourcompany.com`). If your org doesn't appear, the Workspace and Cloud accounts aren't linked yet — fix at [admin.google.com](https://admin.google.com) → Account → Google Cloud.
2. **Enable the APIs** — APIs & Services → Library → enable each, one by one: Gmail, Google Calendar, Google Drive, Google Docs, Google Sheets, Google Slides, Google Forms, Tasks, People (for Contacts), Google Chat.
3. **Configure the OAuth consent screen** — APIs & Services → OAuth consent screen → **Get started**.
   * **App name:** `Workspace MCP`
   * **User support email:** your admin email
   * **Audience:** **Internal** (restricts auth to users in your org, no Google verification, no 100-user testing cap). If only **External** is offered, you signed in with the wrong account or created the project under No Organization.
   * **Developer contact:** your admin email
4. **Create the OAuth client credentials** — APIs & Services → Credentials → **Create Credentials → OAuth Client ID**.
   * **Application type:** **Desktop app** (Web application will not work — it causes redirect URI errors during auth)
   * **Name:** `workspace-mcp-desktop`
5. Copy the **Client ID** (`...apps.googleusercontent.com`) and **Client Secret** (`GOCSPX-...`). Treat the secret like a password; never commit it.

The same Client ID and Secret work for every user in the org since the consent screen is Internal. **Multiple Workspace
organizations** (e.g. a personal org and a separate company org) each need their own Cloud project and credentials — the
same Client ID cannot be reused across orgs.

#### Step 2 — Per-machine install

`uv` and `direnv` are part of the required [Quick Start](#quick-start) tools, and the direnv hook is set up
in [Multi-Account Setups (direnv)](#multi-account-setups-direnv). In the directory where you'll launch Claude
Code, create an `.envrc` file with everything workspace-mcp needs — the same file works on macOS and Windows:

```bash
export GOOGLE_OAUTH_CLIENT_ID="your-client-id"
export GOOGLE_OAUTH_CLIENT_SECRET="your-client-secret"
export USER_GOOGLE_EMAIL="you@yourdomain.com"
export PORT="8765" # any unused port — see "Multi-account & multi-session" below for why this matters
```

Approve it with `direnv allow` (run from that directory). direnv loads the vars whenever you
`cd` in and unloads them when you `cd` out — keep one
`.envrc` per workspace org / per concurrently-running session, each with its own `USER_GOOGLE_EMAIL` and
`PORT`. See [Multi-Account Setups (direnv)](#multi-account-setups-direnv) below for the caveats around switching mid-session.

#### Step 3 — Add the MCP server

Run this **from the directory** where you want the server active (the default scope is local — the registration is tied
to that working directory, not your whole user account). The server inherits
`GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `USER_GOOGLE_EMAIL`, and
`PORT` from the shell environment Claude Code is launched in, so no `-e` flags are needed:

```bash
claude mcp add google-workspace -- uvx workspace-mcp --tool-tier complete
```

(Add `--scope user` if you want the server available globally in every directory; add
`--scope project` to write it to a shared `.mcp.json` in the repo — but never with hard-coded credentials, since
`.mcp.json` typically gets committed.)

On first use, a browser window opens for OAuth — sign in with the matching Google account and approve the scopes. Tokens cache locally:

* macOS: `~/.google_workspace_mcp/credentials/`
* Windows: `%USERPROFILE%\.google_workspace_mcp\credentials\`

No browser prompt on subsequent startups. To **update** workspace-mcp: `uv cache clean` — Claude Code fetches the latest
version on next startup. To **revoke** access: delete the credentials directory above, or remove the `Workspace MCP` app
at [myaccount.google.com/permissions](https://myaccount.google.com/permissions). To **rotate** the Client Secret if it
leaks: APIs & Services → Credentials → `workspace-mcp-desktop` → **Reset Secret**, then update env vars and re-auth.

#### Multi-account & multi-session port assignment (important)

The workspace-mcp server binds a local port for its OAuth callback (default `8000`). **Every workspace-mcp instance
running concurrently on the machine needs a unique port.** There are two scenarios where this matters — most people
anticipate the first but not the second:

1. **Multiple accounts on the same machine** (e.g. personal + company in different folders). Each folder's
   `.envrc` needs its own
   `PORT`, otherwise both instances try to bind `8000` and the second one fails.
2. **Multiple Claude Code sessions running at the same time, even from different directories.** Per-directory env vars
   don't help if two sessions still resolve to the same `PORT` — every running Claude Code session spawns its own MCP
   processes, and if any two of them point at the same port, the later one's workspace-mcp won't start. Even with a
   single account per directory, every directory whose Claude session might run *concurrently* with another needs its
   own port.

Pick ports above 8000 (e.g. `8765`, `8766`, `8767`, …) and assign one per account
*and* per concurrently-running session. The setup is then **one `.envrc` per directory** plus a single
`claude mcp add` from each. Example with two accounts:

```bash
# ~/work/personal-stuff/.envrc
export GOOGLE_OAUTH_CLIENT_ID="personal-client-id"
export GOOGLE_OAUTH_CLIENT_SECRET="personal-secret"
export USER_GOOGLE_EMAIL="you@personal.com"
export PORT="8765"
```

```bash
# ~/work/cloudofficer/.envrc
export GOOGLE_OAUTH_CLIENT_ID="company-client-id"
export GOOGLE_OAUTH_CLIENT_SECRET="company-secret"
export USER_GOOGLE_EMAIL="you@company.com"
export PORT="8766"
```

Run `direnv allow` once in each directory, then register the server from each (no
`-e` flags — credentials and port come from `.envrc`):

```bash
cd ~/work/personal-stuff && claude mcp add google-workspace -- uvx workspace-mcp --tool-tier complete
cd ~/work/cloudofficer && claude mcp add google-workspace -- uvx workspace-mcp --tool-tier complete
```

The port only matters during the OAuth callback handshake; it does not need to be reachable from outside the machine. Verify everything is registered (run from inside each directory):

```bash
claude mcp list
```

Sample prompts once it's up:

```text
List my unread emails
Search drive for the Q3 proposal
Create a calendar event for tomorrow at 2pm
```

### Complementary Plugins (optional)

These official plugins from the `claude-plugins-official` marketplace pair well with
`co-dev`. They're independent — install only the ones relevant to your work. The
`claude-plugins-official` marketplace is auto-installed by Claude Code, so no `marketplace add` step is needed.

| Plugin                 | What it adds                                                                                                                                                                          | Install                                                                                                               |
|------------------------|---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|-----------------------------------------------------------------------------------------------------------------------|
| `plugin-dev`           | Toolkit for developing Claude Code plugins — 7 skills (hooks, MCP, structure, settings, commands, agents, skills) + validators                                                        | `claude plugin install plugin-dev@claude-plugins-official`                                                            |
| `claude-md-management` | Audit and revise CLAUDE.md files based on session learnings                                                                                                                           | `claude plugin install claude-md-management@claude-plugins-official`                                                  |
| `claude-code-setup`    | Analyze a codebase and recommend Claude Code automations to add                                                                                                                       | `claude plugin install claude-code-setup@claude-plugins-official`                                                     |
| `skill-creator`        | Guided skill creation workflow (overlaps with `plugin-dev`'s skill-development skill — pick one)                                                                                      | `claude plugin install skill-creator@claude-plugins-official`                                                         |
| `code-simplifier`      | Refactor recently-modified code for clarity, DRY, and consistency                                                                                                                     | `claude plugin install code-simplifier@claude-plugins-official`                                                       |
| `security-guidance`    | Proactive security hints via PreToolUse hooks (complements `code-review-deep`'s reactive audit)                                                                                       | `claude plugin install security-guidance@claude-plugins-official`                                                     |
| `frontend-design`      | Opinionated patterns for production-grade frontend interfaces                                                                                                                         | `claude plugin install frontend-design@claude-plugins-official`                                                       |
| `superpowers`          | Brainstorming and subagent-driven workflows                                                                                                                                           | `claude plugin install superpowers@claude-plugins-official`                                                           |
| `agent-sdk-dev`        | Toolkit for building apps on the Anthropic **Agent SDK** (a different stack from Claude Code plugins)                                                                                 | `claude plugin install agent-sdk-dev@claude-plugins-official`                                                         |
| `document-skills`      | Anthropic's `xlsx`/`docx`/`pptx`/`pdf` skills — deliver `co-dev` reports (`weekly-dev-report`, `sprint-summary`, `query-db`, …) as Office/PDF files. Separate marketplace (see note). | `claude plugin marketplace add anthropics/skills` then `claude plugin install document-skills@anthropic-agent-skills` |
| `stripe`               | Stripe's official plugin — integration skills (best practices, SDK/API upgrades) **plus** Stripe's own MCP + agent tools                                                              | `claude plugin install stripe@claude-plugins-official`                                                                |
| `vercel`               | Vercel's official plugin — deployment ops via the Vercel MCP, plus `/deploy` `/env` `/status` commands and a deployment-expert agent                                                  | `claude plugin install vercel@claude-plugins-official`                                                                |
| `huggingface-skills`   | Hugging Face's official skills — build, train, evaluate, and use open-source models, datasets, and Spaces (HF CLI, trainers, evaluation, Gradio). For ML/model work.                  | `claude plugin install huggingface-skills@claude-plugins-official`                                                    |
| `sentry`               | Sentry error monitoring — access error reports, analyze stack traces, search issues, debug production errors, and set up Sentry SDKs                                                  | `claude plugin install sentry@claude-plugins-official`                                                                |
| `azure`                | Microsoft's official Azure plugin — bundles the Azure MCP + ~28 ops skills: list resources, deploy, validate, diagnose, RBAC/Entra, and optimize costs across 50+ services            | `claude plugin install azure@claude-plugins-official`                                                                 |
| `firebase`             | Google Firebase plugin — bundles the Firebase MCP to manage Firestore, auth, cloud functions, hosting, and storage. Complements `co-dev`'s `crashlytics` skill                        | `claude plugin install firebase@claude-plugins-official`                                                              |
| `slack`                | Slack's official plugin — bundles the hosted Slack MCP (search, post, schedule, canvases) plus 8 skills and 5 commands for Slack app development (Block Kit, Bolt, Slack CLI)         | `claude plugin install slack@claude-plugins-official`                                                                 |

> The `stripe` plugin bundles Stripe's own MCP and agent tools, so you do **not** need a separate
> `claude mcp add stripe`. For local webhook
> testing you can optionally add the Stripe CLI (used by Stripe's plugin and your app dev, not by `co-dev`
> itself): `brew install stripe/stripe-cli/stripe` (macOS) or
> `scoop bucket add stripe https://github.com/stripe/scoop-stripe-cli.git; scoop install stripe` (Windows), then
> `stripe login` (`stripe listen`, `stripe trigger`).
>
> The `vercel` plugin bundles the Vercel MCP, so no separate `claude mcp add vercel` is needed. That MCP is
> read-only (docs, list projects/deployments, logs); write operations (`deploy`, `promote`, env changes) run
> through the `vercel` CLI — install it too: `brew install vercel` (macOS) or `npm i -g vercel` (Windows), then
> `vercel login`.
>
> The `huggingface-skills` plugin's Hub operations use the Hugging Face CLI — install it with
> `brew install hf` (macOS) or `powershell -ExecutionPolicy ByPass -c "irm https://hf.co/cli/install.ps1 | iex"`
> (Windows), then `hf auth login`. Its training and evaluation skills additionally need a Python ML
> environment (torch, transformers, TRL) specific to your project.
>
> The `sentry` plugin is skill-based (SDK setup + debug workflows). For CLI operations — release tracking and
> source-map uploads — install the Sentry CLI: `brew install getsentry/tools/sentry-cli` (macOS) or
> `scoop install sentry-cli` (Windows). It is also packaged as the `sentry-cli` plugin.
>
> The `azure` plugin bundles the Azure MCP (`@azure/mcp`), so no separate `claude mcp add` is needed. It
> authenticates with your Azure CLI credentials — install it with `brew install azure-cli` (macOS) or
> `scoop install azure-cli` (Windows), then `az login`.
>
> The `firebase` plugin bundles the Firebase MCP, so no separate `claude mcp add` is needed. Its CLI
> operations (deploy, emulators, security rules) use the Firebase CLI — install it with
> `brew install firebase-cli` (macOS) or `npm i -g firebase-tools` (Windows), then `firebase login`. It complements `co-dev`'s `crashlytics` skill (crash
> data via BigQuery) rather than replacing it.
>
> The `slack` plugin bundles Slack's hosted MCP (`https://mcp.slack.com/mcp`), so no separate
> `claude mcp add slack` is needed. It authenticates by OAuth on first use and inherits **your** Slack
> permissions — but your workspace admin must approve MCP integration before that OAuth succeeds. Its
> app-development skills additionally need the Slack CLI:
> `curl -fsSL https://downloads.slack-edge.com/slack-cli/install.sh | bash` (macOS) or
> `irm https://downloads.slack-edge.com/slack-cli/install-windows.ps1 | iex` (Windows), then `slack login`.
> Messages Claude sends through it follow the `slack-writing` skill, enforced by the Slack guard hook.
>
> **One Slack workspace per machine.** The plugin registers the server under the fixed name `slack`, and
> that name owns exactly one OAuth grant (see [Naming caveat for multi-tenant setups](#configure-remote-mcps-optional)) — per-folder
> `.envrc` cannot isolate it the way it does for the stdio `google-workspace` server, because the Slack MCP
> reads no environment variables. To work across two workspaces, register the extra ones by hand from their
> folders under distinct names and add a permission entry for each:
>
> ```bash
> cd ~/work/companya && claude mcp add slack-companya --transport http https://mcp.slack.com/mcp --client-id 1601185624273.8899143856786 --callback-port 3118
> cd ~/work/companyb && claude mcp add slack-companyb --transport http https://mcp.slack.com/mcp --client-id 1601185624273.8899143856786 --callback-port 3118
> ```
>
> Both flags are mandatory. `mcp.slack.com` does **not** support dynamic client registration, so a plain
> `claude mcp add --transport http slack https://mcp.slack.com/mcp` fails at authentication with
> `Incompatible auth server: does not support dynamic client registration`. The client ID above is the
> public one Slack ships in the plugin's own `.mcp.json`, and `3118` is the callback port Slack
> pre-registered as the redirect URI — a different port is rejected as well. Because that port is fixed and
> shared, authorize one instance at a time rather than running two OAuth flows concurrently.
>
> The plugin's skills still work against those instances; only its bundled `slack` server is single-tenant.
> The Slack CLI is unaffected — it manages multiple workspaces natively via `slack login` per team.
>
> `document-skills` lives on Anthropic's own `anthropic-agent-skills` marketplace (not
> `claude-plugins-official`), so it needs the one-time `claude plugin marketplace add` step above. It is
> **not** open source — review each skill's `LICENSE.txt`. Optional: Claude Code can already generate
> these formats on demand via open-source libraries (`openpyxl`, `python-docx`, `python-pptx`,
> `reportlab`); the skills mainly add standardized, repeatable formatting.

### Configure Environment Variables

All credentials are read from **environment variables** — they are never stored in the plugin. Each skill's required
vars are listed in the **Setup** column of the [Skills](#skills) table below.

Two bundled servers read vars that are easy to miss. The `github` MCP server reads
`GITHUB_PERSONAL_ACCESS_TOKEN` rather than `GITHUB_TOKEN`, so `.mcp.json` maps one to the other and the single
`GITHUB_TOKEN` the [direnv](#multi-account-setups-direnv) setup already exports covers both the MCP and the `gh`
CLI fallback — no second variable to set. The `postgres` and `mysql` servers are both
[DBHub](https://github.com/bytebase/dbhub), which builds its
connection string from the `query-db` vars (`PGUSER`, `PGPASSWORD`, `PGHOST`, `PGPORT`, `PGDATABASE` and
`MYSQL_USER`, `MYSQL_PASS`, `MYSQL_HOST`, `MYSQL_PORT`, `MYSQL_DB`). A small launcher (`mcp/dbhub.js`) starts DBHub
only when all five vars for that engine are set; otherwise the server connects with no tools, so a project without
that database shows no plugin error.

For switching between accounts/projects per directory, see the [Multi-Account Setups](#multi-account-setups-direnv) section.

### Multi-Account Setups (direnv)

Every account-bound MCP server in this plugin reads its credentials from environment variables — no credentials are stored in
`.mcp.json`. This makes [direnv](https://direnv.net/) a natural fit for switching between accounts (different AWS profiles, separate Postgres instances, multiple GitHub orgs, etc.) by setting per-directory env vars in an
`.envrc` file.

#### Setup on macOS

`brew install direnv` (part of the required [Quick Start](#macos-homebrew) tools), then add the hook to `~/.zshrc` once and
`source ~/.zshrc`:

```bash
eval "$(direnv hook zsh)"
```

#### Setup on Windows

direnv supports PowerShell 7.2+ natively (both are part of the required [Quick Start](#windows-scoop) tools). It
still evaluates `.envrc` with bash, so it needs Git for Windows' bash and a couple of path variables it would otherwise
not find on Windows.

1. Create direnv's config, data, and cache folders:

   ```powershell
   New-Item -ItemType Directory -Force -Path "$env:USERPROFILE\.config\direnv", "$env:USERPROFILE\.local\share\direnv", "$env:USERPROFILE\.cache\direnv"
   ```

2. Point direnv at the Git Bash that ships with your `git`:

   ```powershell
   $bash = Join-Path (Split-Path (Split-Path (Get-Command git).Source)) 'bin\bash.exe'; Set-Content -Path "$env:USERPROFILE\.config\direnv\direnv.toml" -Value "[global]`nbash_path = '$bash'"
   ```

3. Add the hook to your PowerShell profile (safe to re-run), then open a new PowerShell 7 window:

   ```powershell
   if (!(Test-Path $PROFILE)) { New-Item -ItemType File -Force -Path $PROFILE | Out-Null }; if (!(Select-String -Path $PROFILE -Pattern 'direnv hook pwsh' -Quiet)) { Add-Content -Path $PROFILE -Value '$env:XDG_CONFIG_HOME = "$env:USERPROFILE\.config"', '$env:XDG_DATA_HOME = "$env:USERPROFILE\.local\share"', '$env:XDG_CACHE_HOME = "$env:USERPROFILE\.cache"', 'Invoke-Expression "$(direnv hook pwsh)"' }
   ```

4. Check it: `cd` into a folder with an `.envrc`, run `direnv allow`, and confirm a variable is set (e.g.
   `$env:GITHUB_TOKEN`).

`.envrc` files are bash on every platform, so they are shared between macOS and Windows unchanged. Write any file
paths in them with forward slashes (`export GOOGLE_APPLICATION_CREDENTIALS="C:/Users/you/keys/play.json"`).

**Fallback if the hook misbehaves.** direnv's PowerShell support is newer than its bash/zsh support, and there are open
reports of it emitting invalid PowerShell for some system variables. If that happens to you, skip the hook and keep a
small launcher per directory instead — the variables only need to exist when `claude` starts:

```powershell
# start-claude.ps1 (keep it out of git)
$env:GITHUB_TOKEN = "ghp_..."
$env:JIRA_URL = "https://yourcompany.atlassian.net"
claude
```

#### Switching accounts

**Important caveat:** Claude Code spawns MCP servers **once, at startup**, and they inherit the shell environment at
that moment. The implication:

* ✓ Works: `cd ~/project-a && claude` — MCPs pick up project-a's env vars from `.envrc`. Quit,
  `cd ~/project-b && claude` — MCPs pick up project-b's env vars.
* ✗ Does not work: starting Claude Code in one project, then
  `cd`-ing to another mid-session. The already-running MCP servers keep the original env vars and continue talking to the original account.

**Bottom line:** to switch accounts, quit Claude Code and relaunch it from the target directory. direnv (or the
launcher script) handles the rest.

Shell commands are different: the plugin's [direnv reload hook](#direnv-reload-hook) reloads `.envrc` whenever a
Bash command changes folder, so `gh`, `git`, `jira` and `aws` always use the credentials of the folder they run in.

#### Database environments and tunnels (beta / rc / prod)

When a repo's databases exist once per environment, declare them all in the same `.envrc` instead of commenting lines
in and out. `query-db` and `analyze-db` pick the environment you name in the request (`how many orders yesterday on
beta?`), fall back to `DB_ENV`, then to the only entry of `DB_ENVS`, and otherwise ask. They open the
environment's tunnel themselves, without asking, when its port is closed, check it again before every query (SSM sessions time out after about 20 idle minutes) and reopen it if it dropped, and close it when you are done. All of that goes through the bundled `skills/query-db/scripts/db-tunnel.sh` (`db-tunnel.ps1` on Windows), so a `Bash(nc *)` deny rule in your settings does not get in the way.

* `DB_ENVS` lists the environments (`beta rc prod`); `DB_ENV` optionally sets the default.
* `DB_TENANTS` lists the tenants when one codebase serves several, each in its own database with the same schema on
  the same server, as `<tenant>=<database>` entries (a bare name means the database has the tenant's name):
  `export DB_TENANTS="pnp=pnp_api pawpatrol ramadan"`. `query-db` then queries a tenant you name, and
  `triage-monitoring` sweeps every tenant in one run. Leave it unset when the project has a single database.
* `<VAR>_<ENV>` overrides any connection variable for one environment (`MYSQL_PORT_BETA`, `MYSQL_PASS_PROD`,
  `MONGODB_URI_RC`, `REDIS_URL_BETA`, `PGPORT_PROD`, `ES_URL_RC`); the plain `<VAR>` holds what every environment
  shares.
* `<ENGINE>_TUNNEL_<ENV>` (`MYSQL`, `PG`, `MONGODB`, `REDIS` or `ES`) is the `ssm-jump` command that opens the tunnel.
  Add `-a` so it never stops to ask which instance to use. Its `--forward host:remote_port:local_port` local port must
  match the port the connection variable uses.
* Point these at the **read** endpoint (replica) so queries spread over the read replicas. When a writer exists,
  add `<VAR>_<ENV>_WRITE` and `<ENGINE>_TUNNEL_<ENV>_WRITE` on their own local port (reader port + 100); `query-db`
  uses them only for a write you confirmed, and `analyze-db` never does. Without them, one endpoint serves both.
* Give every environment its own local port so all tunnels can be up at once. Convention: prod keeps the service's
  port, rc adds 10000, beta adds 20000 (MySQL 4306 / 14306 / 24306).
* `CACHE_DSN` / `CACHE_DSN_<ENV>` are accepted for Redis when `REDIS_URL` is unset.
* Amazon DocumentDB is configured as MongoDB (`MONGODB_URI_<ENV>`, `MONGODB_TUNNEL_<ENV>`). Through a tunnel its URI needs
  `directConnection=true`, `tlsAllowInvalidHostnames=true`, `authSource=admin` (when the URI names a database),
  `retryWrites=false` and `tls=true&tlsCAFile=<path>/global-bundle.pem`; the tunnel script warns when the first two are
  missing.

```bash
export DB_ENVS="beta prod"
export MYSQL_HOST="127.0.0.1"
export MYSQL_USER="app"
export MYSQL_DB="app"

export MYSQL_PORT_BETA="24306"
export MYSQL_PASS_BETA="..."
export MYSQL_TUNNEL_BETA="ssm-jump --profile acme -a api-beta-standalone --forward api-db-read-beta.example.com:4306:24306"
export MYSQL_PORT_BETA_WRITE="24406"
export MYSQL_TUNNEL_BETA_WRITE="ssm-jump --profile acme -a api-beta-standalone --forward api-db-beta.example.com:4306:24406"
export REDIS_URL_BETA="redis://127.0.0.1:26379"
export REDIS_TUNNEL_BETA="ssm-jump --profile acme -a api-beta-standalone --forward api-cache-beta.example.com:6379:26379"

export MYSQL_PORT_PROD="4306"
export MYSQL_PASS_PROD="..."
export MYSQL_TUNNEL_PROD="ssm-jump --profile acme -a api-prod-standalone --forward api-db-prod.example.com:4306:4306"
export REDIS_URL_PROD="redis://127.0.0.1:6379"
export REDIS_TUNNEL_PROD="ssm-jump --profile acme -a api-prod-standalone --forward api-cache-prod.example.com:6379:6379"

# Plain variables: what the app and the database MCP servers use
export MYSQL_PORT="$MYSQL_PORT_PROD"
export MYSQL_PASS="$MYSQL_PASS_PROD"
export REDIS_URL="$REDIS_URL_PROD"
```

The database MCP servers connect once, at startup, to the plain variables, so when `DB_ENVS` is set both skills query
PostgreSQL, MySQL, MongoDB and Redis through their CLIs, which can target any environment mid-session.

On Windows, set the same variables as Windows user environment variables instead of an `.envrc`. Both skills then run
their commands in PowerShell 7 and open tunnels through the `ssm-jump.cmd` wrapper that the
[ci-tools Windows installer](https://github.com/Cloud-Officer/ci-tools#windows-installation) puts on the user `PATH`.

#### Sharing one schema document across repositories

`query-db` reads `docs/db.md` from the current repository. To query from another repository, point `DB_DOC` at the
file in its `.envrc`: `export DB_DOC="$HOME/src/api/docs/db.md"`. The path can be absolute, `~/`-prefixed or relative
to the project root. `analyze-db` writes to the same path and asks first when it lies outside the current repository.

### Recommended Permissions

This plugin bundles several MCP servers. By default, Claude Code will prompt for permission each time an MCP tool is called. To auto-approve these tools, add the following entries to the
`permissions.allow` array in your `~/.claude/settings.json`:

```json
{
  "permissions": {
    "allow": [
      "mcp__appstore__*",
      "mcp__plugin_co-dev_appstore__*",
      "mcp__aws__*",
      "mcp__plugin_co-dev_aws__*",
      "mcp__chrome-devtools__*",
      "mcp__plugin_co-dev_chrome-devtools__*",
      "mcp__context7__*",
      "mcp__plugin_co-dev_context7__*",
      "mcp__fetch__*",
      "mcp__plugin_co-dev_fetch__*",
      "mcp__gcloud__*",
      "mcp__plugin_co-dev_gcloud__*",
      "mcp__github__*",
      "mcp__plugin_co-dev_github__*",
      "mcp__mongodb__*",
      "mcp__plugin_co-dev_mongodb__*",
      "mcp__mysql__*",
      "mcp__plugin_co-dev_mysql__*",
      "mcp__playstore__get_app_details",
      "mcp__playstore__get_reviews",
      "mcp__playstore__validate_package_name",
      "mcp__plugin_co-dev_playstore__get_app_details",
      "mcp__plugin_co-dev_playstore__get_reviews",
      "mcp__plugin_co-dev_playstore__validate_package_name",
      "mcp__playwright__*",
      "mcp__plugin_co-dev_playwright__*",
      "mcp__playwright-webkit__*",
      "mcp__plugin_co-dev_playwright-webkit__*",
      "mcp__postgres__*",
      "mcp__plugin_co-dev_postgres__*",
      "mcp__redis__*",
      "mcp__plugin_co-dev_redis__*",
      "mcp__xcode__*",
      "mcp__plugin_co-dev_xcode__*"
    ]
  }
}
```

If you also use remote MCP servers (see [Configure Remote MCPs](#configure-remote-mcps-optional)), add their patterns too — `mcp__slack__*` covers the server bundled by the `slack` plugin:

```json
{
  "permissions": {
    "allow": [
      "mcp__atlassian__*",
      "mcp__bigquery__*",
      "mcp__cookieyes__get_banner_status",
      "mcp__cookieyes__get_compliance_status",
      "mcp__cookieyes__get_embed_code",
      "mcp__cookieyes__get_scan_results",
      "mcp__cookieyes__get_website_details",
      "mcp__cookieyes__list_banners",
      "mcp__cookieyes__list_domains",
      "mcp__figma__*",
      "mcp__monday__*",
      "mcp__newrelic__*",
      "mcp__paypal__*",
      "mcp__slack__*"
    ]
  }
}
```

`cookieyes` is listed tool by tool rather than as `mcp__cookieyes__*` on purpose: the three tools left out
(`update_banner_colours`, `update_banner_layout`, `trigger_cookie_scan`) change a live consent banner or consume the
plan's monthly scan quota, so they should keep prompting.

**Note:** These entries merge with your existing
`allow` list — you don't need to replace it. Only add entries for the MCP servers you actually use.

**Renamed instances** (see [Naming caveat for multi-tenant setups](#configure-remote-mcps-optional)) need their own
permission entry — e.g. `mcp__atlassian-companya__*` and `mcp__atlassian-companyb__*` instead of (or in addition to) the
bare `mcp__atlassian__*`.

## Usage

### Skills

These skills are automatically available to Claude. The **Setup** column lists what you need to configure for each — env
vars, one-time auth commands, or remote MCP additions. Skills with no setup work out of the box.

| Skill                    | Description                                                                                                             | Setup                                                                                                                                                                                                                                                                                                                                     |
|--------------------------|-------------------------------------------------------------------------------------------------------------------------|-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| `analyze-db`             | Generate docs/db.md with database schema docs                                                                           | DB-specific env vars — see `query-db` row                                                                                                                                                                                                                                                                                                 |
| `appstore`               | Manage App Store Connect (builds, TestFlight, reviews, IAPs, Xcode Cloud); pre-submission check; phased-release gate    | macOS-only. MCP: `mint install zelentsov-dev/asc-mcp@v4.1.6` *(or)* CLI fallback: `brew install asc`. Env: `ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_PRIVATE_KEY_PATH` (path to `.p8`) — see **App Store Connect credentials** below. [Create API key](https://appstoreconnect.apple.com/access/integrations/api)                               |
| `aws`                    | Manage AWS infrastructure and services                                                                                  | `aws configure` or an SSO profile (`aws configure sso`), or env: `AWS_PROFILE` *(or)* `AWS_ACCESS_KEY_ID` + `AWS_SECRET_ACCESS_KEY` + `AWS_REGION`                                                                                                                                                                                        |
| `code-review-deep`       | Exhaustive multi-phase code audit using parallel agents, plus Swift concurrency and SwiftUI rules on Swift repos        | None — uses bundled `github` + `context7` MCPs; optional remote `cookieyes` MCP adds a consent-snippet check; optional `oasdiff` CLI for the OpenAPI breaking-change check                                                                                                                                                                |
| `code-standards`         | House standards for authoring code and tests — comment discipline and the diff sweep that enforces it                   | None — reference skill, no credentials or tools                                                                                                                                                                                                                                                                                           |
| `create-issue`           | Create GitHub or Jira issues with proper templates                                                                      | GitHub: `gh auth login` *(or)* `GITHUB_TOKEN`. Jira: atlassian remote MCP *(or)* `jira init`                                                                                                                                                                                                                                              |
| `create-pr`              | Generate PR content, block secrets and sensitive files, open the PR, return to default branch                           | GitHub: `gh auth login` *(or)* `GITHUB_TOKEN`                                                                                                                                                                                                                                                                                             |
| `crashlytics`            | Query Firebase Crashlytics crash data from BigQuery                                                                     | bigquery remote MCP *(or)* `gcloud auth application-default login` *(or)* a service-account key (`GOOGLE_APPLICATION_CREDENTIALS` + `CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE`). Env: `BQ_PROJECT`, `BQ_CRASHLYTICS_DATASET`, `BQ_CRASHLYTICS_*_TABLE`; optional `BQ_SESSIONS_DATASET`, `BQ_SESSIONS_*_TABLE`                               |
| `doc-tracker-coverage`   | Verify a Google Doc section's items are tracked in Monday/Jira                                                          | Google Doc read: Workspace Docs MCP *(or)* `claude.ai Google Drive` MCP *(or)* published-to-web doc. monday: `claude mcp add monday` (`${MONDAY_TOKEN}`). Jira: atlassian remote MCP *(or)* `jira init` Optional env: `DOC_TRACKER_COVERAGE_TEAMS`                                                                                        |
| `email-writing`          | House style for every email: HTML bodies with real lists, no em or en dashes, no Markdown                               | None. Applies to any mail MCP (Google Workspace MCP, Outlook / Microsoft 365); the email guard hook enforces it                                                                                                                                                                                                                           |
| `gcloud`                 | Manage Google Cloud infrastructure and services                                                                         | `gcloud auth login && gcloud config set project <id>`. Optional: `CLOUDSDK_ACTIVE_CONFIG_NAME` for named configs                                                                                                                                                                                                                          |
| `heroku`                 | Manage Heroku apps, dynos, logs, and databases                                                                          | `heroku login`                                                                                                                                                                                                                                                                                                                            |
| `loco`                   | Manage Loco translation assets (create, delete, scan) and check local catalogs (check, pseudo-locale)                   | Env: `LOCO_API_KEY` *(or)* per-project `LOCO_API_KEY_<PROJECT>` (e.g. `LOCO_API_KEY_IOS`). Apple String Catalogs (`.xcstrings`) additionally need the `xcode` MCP. `check` needs no key; it reads Rails YAML through `ruby`                                                                                                               |
| `migrate-code`           | Port a codebase to another language/framework via a six-step rulebook/translate/compile/test/verify engine              | None — uses the repo's own build/test commands + bundled `context7` MCP                                                                                                                                                                                                                                                                   |
| `monday`                 | Manage monday.com boards, items, groups, columns, and updates                                                           | `claude mcp add monday` with a `${MONDAY_TOKEN}` Bearer header — see [Configure Remote MCPs](#configure-remote-mcps-optional). Token from avatar → Developers → My access tokens. MCP-only, no CLI fallback                                                                                                                               |
| `monday-weekly-report`   | Weekly project-status report from monday.com board(s)                                                                   | `claude mcp add monday` with a `${MONDAY_TOKEN}` Bearer header (see `monday` above). For attribution enable dynamic API. Optional env: `MONDAY_WEEKLY_REPORT_BOARDS`, `MONDAY_WEEKLY_REPORT_TO` (required for `--send`), `MONDAY_WEEKLY_REPORT_CC`, `MONDAY_WEEKLY_REPORT_ROLES` / `MONDAY_WEEKLY_REPORT_STATUSES` (cache path overrides) |
| `newrelic`               | Query New Relic observability data, alerts, and logs                                                                    | newrelic remote MCP *(or)* env: `NEW_RELIC_API_KEY`, `NEW_RELIC_ACCOUNT_ID`, `NEW_RELIC_REGION` *(or)* `newrelic profile add --name default --apiKey NRAK-... --accountId ...`. See [Avoid repeated sign-ins](#avoid-repeated-sign-ins-optional)                                                                                          |
| `ongage`                 | Manage Ongage email marketing — contacts, lists, segments, campaigns, transactional sends, and analytics (read/write)   | Env: `ONGAGE_API_KEY` (Ongage → API Keys; the plan must include API access), optional `ONGAGE_LIST_ID`. Calls the REST API with `curl` + `jq` — no MCP. Asks before every write, and before deletes and sends shows the exact target                                                                                                      |
| `paypal`                 | Manage PayPal invoices, payments, and disputes                                                                          | paypal remote MCP **(required — no CLI fallback)**                                                                                                                                                                                                                                                                                        |
| `playstore`              | Fetch, analyze, and respond to Google Play reviews; Android pre-submission check, listing limits, staged-rollout gate   | Env: `GOOGLE_APPLICATION_CREDENTIALS` (path to service-account JSON; needs Google Play Developer API + Play Console access). Requires `uv`/`uvx` on PATH. Optional: `ANDROID_HOME` with build-tools 35+ and an NDK for the 16 KB check; the rollout gate reads crash data through `crashlytics`                                           |
| `query-db`               | Query databases using natural language via CLI                                                                          | Per DB: PG (`PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`, `PGDATABASE`) · MySQL (`MYSQL_HOST`, `MYSQL_PORT`, `MYSQL_USER`, `MYSQL_PASS`, `MYSQL_DB`) · Mongo (`MONGODB_URI`) · Redis (`REDIS_URL`) · SQLite (`SQLITE_DB`) · BigQuery (`BQ_PROJECT`, `BQ_DATASETS`) · ES (`ES_URL`, `ES_API_KEY`) · `DB_DOC` (optional schema-doc path)      |
| `review-architecture`    | Review or create docs/architecture.md                                                                                   | None — uses bundled `fetch` + `context7` MCPs                                                                                                                                                                                                                                                                                             |
| `review-aws-cost`        | Audit AWS spend for optimization: last 3 complete months vs the same 3 months of the previous year                      | `aws configure` or an SSO profile (`aws configure sso`), or env: `AWS_PROFILE` *(or)* `AWS_ACCESS_KEY_ID` + `AWS_SECRET_ACCESS_KEY` + `AWS_REGION`. Cost Explorer must be enabled; caller needs `ce:Get*`/`ce:List*` plus read on the services audited                                                                                    |
| `review-copy`            | Audit user-facing copy — microcopy, form/help text, voice & tone, i18n readiness, marketing; writes docs/copy-review.md | None — uses `git` + optional `loco` handoff for i18n keys                                                                                                                                                                                                                                                                                 |
| `review-design`          | Compare UI code against Figma designs (Android, iOS, web)                                                               | figma remote MCP **(required — no CLI fallback)**. Optional for rendered comparison: bundled `chrome-devtools` (web) and the `xcode` MCP (iOS); without them the review falls back to source-only                                                                                                                                         |
| `review-pr`              | Yes/No merge verdict per PR against its ticket, proven findings only; an already reviewed PR gets a follow-up           | GitHub: `gh auth login` *(or)* `GITHUB_TOKEN`; Jira: `jira` CLI *(or)* Atlassian MCP; optional repo properties `compliance` and `iec62304_class`; optional env `WORK_ISSUE_REVIEW`                                                                                                                                                        |
| `review-readme`          | Review or create README.md to match standards                                                                           | None — uses bundled `fetch` + `context7` MCPs                                                                                                                                                                                                                                                                                             |
| `review-seo`             | Audit SEO + GEO + web quality (perf, CWV, keyboard, reflow, a11y) + sitemap + JSON-LD for a codebase and/or live URL    | None — uses `curl` + bundled `fetch` + `chrome-devtools` MCPs; optional remote `cookieyes` MCP adds consent-banner checks                                                                                                                                                                                                                 |
| `review-user-guide`      | Review or create docs/user-guide.md with user documentation                                                             | None — uses bundled `fetch` + `context7` MCPs                                                                                                                                                                                                                                                                                             |
| `run-linters`            | Run linters and fix any issues found                                                                                    | None — runs project linters already configured in the repo                                                                                                                                                                                                                                                                                |
| `sendgrid`               | Manage Twilio SendGrid — sends, contacts, templates, suppressions, stats, account, senders, webhooks (read/write)       | Env: `SENDGRID_API_KEY` (Settings → API Keys), optional `SENDGRID_REGION=eu`, `SENDGRID_ON_BEHALF_OF` (subuser), `SENDGRID_VALIDATION_API_KEY`. Calls the v3 REST API with `curl` + `jq` — no MCP. Asks before every write, and before deletes and sends shows the exact target                                                           |
| `slack-writing`          | House style for every Slack message: chat-like, no greeting or sign-off, Slack formatting                               | None. Applies to any Slack MCP (the `slack` plugin, the claude.ai Slack connector); the Slack guard hook enforces it                                                                                                                                                                                                                      |
| `sprint-quick-wins`      | Find not-started team issues (Jira sprint + GitHub), rate how easy each is, fix approved ones in parallel               | GitHub: `gh auth login` *(or)* `GITHUB_TOKEN`. Jira: `JIRA_URL`/`JIRA_EMAIL`/`JIRA_API_TOKEN` and a `jira` CLI config with `project:` and `board:` (`JIRA_CONFIG_FILE` wins). Run from the project top folder                                                                                                                             |
| `sprint-summary`         | Summarize sprint items grouped by repo in ~3-day blocks                                                                 | atlassian remote MCP *(or)* `jira init`                                                                                                                                                                                                                                                                                                   |
| `testrail`               | Manage TestRail — cases, suites, runs, plans, results, milestones, attachments, reports, users (read/write)             | Env: `TESTRAIL_URL`, `TESTRAIL_USER`, `TESTRAIL_API_KEY` (My Settings → API Keys; API enabled in Site Settings), optional `TESTRAIL_PROJECT_ID`. Calls API v2 with `curl` + `jq` — no MCP. Asks before every write, previews deletes with `soft=1`, and shows the exact target before deletes and closes                                  |
| `triage-monitoring`      | Triage prod/rc/beta across dashboard, New Relic, CloudWatch, Heroku, Crashlytics, Zendesk; propose issues               | Sources it detects: see `query-db`, `newrelic`, `aws`, `heroku`, `crashlytics` rows. Zendesk env: `ZENDESK_SUBDOMAIN`, `ZENDESK_EMAIL`, `ZENDESK_API_TOKEN`, optional `ZENDESK_QUERY` (e.g. `brand:"UGM"`), `ZENDESK_ENV_TAG_<ENV>`, `ZENDESK_QUERY_<TENANT>`. Tenants: `DB_TENANTS`. Run from the project top folder                     |
| `twilio`                 | Manage Twilio — SMS/MMS/WhatsApp, calls, recordings, numbers, Messaging Services, Verify, Lookup, usage (read/write)    | Env: `TWILIO_ACCOUNT_SID` plus `TWILIO_API_KEY` and `TWILIO_API_SECRET` (Account → API keys & tokens) *(or)* `TWILIO_AUTH_TOKEN`, optional `TWILIO_REGION` and `TWILIO_EDGE`. Calls the REST API with `curl` + `jq` — no MCP. Asks before every write, and before sends, deletes and number purchases shows the exact target and cost     |
| `verify-resolved-issues` | Audit resolved/fixed/done issues, verify fixes, close or reopen                                                         | GitHub: `gh auth login` *(or)* `GITHUB_TOKEN`. Jira: atlassian remote MCP *(or)* `jira init`                                                                                                                                                                                                                                              |
| `weekly-dev-report`      | Weekly dev activity report from Jira sprint + GitHub                                                                    | atlassian remote MCP *(or)* `jira init`. GitHub: `gh auth login`. Optional env: `WEEKLY_DEV_REPORT_TO` (required for `--send`), `WEEKLY_DEV_REPORT_CC`, `GITHUB_USERNAME_MAP`, `WEEKLY_DEV_REPORT_ROLES` (cache path override)                                                                                                            |
| `work-issue`             | Implement GitHub/Jira issue(s) end-to-end, open a PR, then review and fix it                                            | GitHub: `gh auth login` *(or)* `GITHUB_TOKEN`. Jira: atlassian remote MCP *(or)* `jira init`. Optional env: `WORK_ISSUE_AUTO_PR=1` opens PRs without asking; `WORK_ISSUE_REVIEW` sets the [review](#automatic-review-of-the-pr); `PROOF_*` turns on [visual proof](#visual-proof-of-frontend-changes)                                     |
| `write-tests`            | Generate and run tests in the repo's own framework; enforces 80/80 coverage; fixes flaky tests, then 10 passes in a row | None — uses the test runner already in the repo (RSpec, pytest, Jest/Vitest, go test, dotnet, xcodebuild, gradle, PHPUnit/Pest, cargo, ctest, …)                                                                                                                                                                                          |
| `xcode`                  | Build, run, test, debug and inspect an Xcode project locally (schemes, destinations, test plans, LLDB, previews)        | macOS + Xcode 27 only. No credentials — but the bridge is off by default, see [Enable the Xcode MCP](#enable-the-xcode-mcp-macos). CLI fallback: `xcodebuild`, bundled with Xcode                                                                                                                                                         |

**GitHub credentials.** The `gh` and `git` CLI fallbacks read `GITHUB_TOKEN` (this is what the
[direnv](#multi-account-setups-direnv) setup sets per directory); `gh auth login` works instead if you prefer stored
credentials. The bundled `github` MCP reads `GITHUB_PERSONAL_ACCESS_TOKEN`, which `.mcp.json` fills from the same
`GITHUB_TOKEN`, so the MCP path (preferred by `code-review-deep`, `work-issue`, `verify-resolved-issues`) and the CLI
fallback authenticate as the same account with one variable.

**Jira credentials.** Skills that fall back to `curl` against the Jira REST API (`doc-tracker-coverage`,
`sprint-summary`, `verify-resolved-issues`, `weekly-dev-report`) authenticate with `JIRA_URL`, `JIRA_EMAIL`, and
`JIRA_API_TOKEN`. Set these — per directory via [direnv](#multi-account-setups-direnv) — if you rely on the CLI/curl
fallback rather than the atlassian remote MCP.

**App Store Connect credentials.** The `appstore` skill uses the bundled `asc-mcp` MCP (v4.1.6 or later, which adds
the Xcode Cloud tools) and falls back to the [`asc` CLI](https://github.com/rorkai/App-Store-Connect-CLI) only when the
MCP isn't connected. Both read `ASC_KEY_ID`, `ASC_ISSUER_ID`, and `ASC_PRIVATE_KEY_PATH`; Xcode Cloud calls need an API
key with the **Admin** role, or **App Manager** with Xcode Cloud access.

* **MCP:** reads the variables once, from the directory Claude Code was launched in (see
  [Multi-Account Setups (direnv)](#multi-account-setups-direnv)). To have it start from any directory, put the key in
  `~/.config/asc-mcp/companies.json` instead (`chmod 600` it); add one entry per team and the skill switches between them:

  ```json
  {
    "companies": [
      {
        "id": "my-company",
        "name": "My Company",
        "key_id": "XXXXXXXXXX",
        "issuer_id": "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx",
        "key_path": "/Users/you/.keys/AuthKey_XXXXXXXXXX.p8"
      }
    ]
  }
  ```

* **CLI fallback:** `brew install asc` (macOS/Linux; or `curl -fsSL https://asccli.sh/install | bash`). It reads the
  variables on every command, so a per-repo direnv `.envrc` just works — no `asc auth login` needed. The CLI sends usage
  telemetry by default; the skill runs it with `ASC_TELEMETRY_DISABLED=1`, and you can opt out globally with
  `asc telemetry disable`. The skill never uses the CLI's `asc web` commands, which log in with your Apple ID against
  Apple's private web API.

### Subagents

| Agent                            | Description                                                                                                                                                      | Setup                                                                                                                                        |
|----------------------------------|------------------------------------------------------------------------------------------------------------------------------------------------------------------|----------------------------------------------------------------------------------------------------------------------------------------------|
| `co-dev:context-researcher`      | Read-only research across code, git history, PRs, Jira and Confluence; returns an answer, cited evidence, conflicts and confidence                               | GitHub: bundled `github` MCP *(or)* `gh auth login`. Jira/Confluence: atlassian remote MCP *(or)* `jira init`. Without them it uses git only |
| `co-dev:resolved-issue-verifier` | Read-only verifier that `verify-resolved-issues` spawns per candidate issue; checks the fix in the working tree and drafts the audit comment. Not for direct use | Same as `verify-resolved-issues`                                                                                                             |
| `co-dev:review-finding-verifier` | Read-only verifier that `review-pr` spawns per PR to try to disprove each candidate finding before it is reported. Not for direct use                            | Same as `review-pr`                                                                                                                          |

Claude delegates to `context-researcher` on its own for questions about history, rationale, decisions, ownership or conventions; you can
also ask for it by name. No agent writes: each `tools` list holds only read tools, `check-repo-consistency.js` fails
the build if a write tool or an MCP wildcard is added, and the verifier guard hook limits the Bash of
both verifiers to read commands. Its Atlassian grants use the bare `atlassian` server name, so a
tenant-suffixed server such as `atlassian-companya` is not reachable from it; it falls back to the `jira` CLI there.

### Language Servers (LSPs)

The plugin declares LSPs for 13 languages. Each is **idle until you open a matching file** in your workspace — opening
`app.ts` activates the TypeScript LSP, opening `lib.go` activates
`gopls`, etc. No LSP runs in a repo that doesn't have matching file extensions.

**Why they matter:** an active LSP gives Claude **real type information** from your installed dependencies — function
signatures, references, type definitions, completions — instead of inferring from source code. This is what stops Claude
from hallucinating method names on third-party libraries or guessing the shape of a return type. Any skill that touches
code (`code-review-deep`, `migrate-code`, `run-linters`, `work-issue`, `write-tests`, `create-pr`, the deep-analysis
agents) becomes meaningfully more accurate.

**Activation rules:**

* LSPs spawn on demand when matching file extensions exist in the workspace, and stop when Claude Code exits.
* If the LSP binary is not on your
  `PATH`, that language silently falls back to source-only analysis — the rest of the plugin is unaffected.
* Each LSP communicates over stdio with Claude Code's LSP host; you don't interact with them directly.
* They are **independent of the bundled MCP servers** — different protocol, different lifecycle, different purpose. MCPs
  give Claude tools (e.g., "search GitHub", "query a database"). LSPs give Claude knowledge of your code.

**Bundled LSPs:**

| Language                | LSP binary                           | File extensions                                                       |
|-------------------------|--------------------------------------|-----------------------------------------------------------------------|
| TypeScript / JavaScript | `typescript-language-server`         | `.ts`, `.tsx`, `.js`, `.jsx`, `.mts`, `.cts`, `.mjs`, `.cjs`          |
| Python                  | `pyright-langserver`                 | `.py`, `.pyi`                                                         |
| Ruby                    | `ruby-lsp`                           | `.rb`, `.rake`, `.gemspec`, `.ru`                                     |
| Go                      | `gopls`                              | `.go`                                                                 |
| Bash                    | `bash-language-server`               | `.sh`, `.bash`, `.zsh`                                                |
| Rust                    | `rust-analyzer`                      | `.rs`                                                                 |
| YAML                    | `yaml-language-server`               | `.yml`, `.yaml` (provides GitHub Actions / k8s schema validation)     |
| Swift                   | `sourcekit-lsp` (bundled with Xcode) | `.swift`                                                              |
| PHP                     | `intelephense`                       | `.php`                                                                |
| Kotlin                  | `kotlin-lsp` (JetBrains, pre-alpha)  | `.kt`, `.kts` — JVM-only Gradle/Maven projects; KMP not yet supported |
| Java                    | `jdtls`                              | `.java`                                                               |
| C / C++ / Objective-C   | `clangd`                             | `.c`, `.cpp`, `.cc`, `.cxx`, `.h`, `.hpp`, `.hh`, `.hxx`, `.m`, `.mm` |
| Perl                    | `perlnavigator`                      | `.pl`, `.pm`, `.t`                                                    |

With TypeScript 7 or later, which no longer ships the `tsserver.js` that `typescript-language-server` needs, the plugin starts TypeScript's own built-in server (`tsc --lsp`) instead. A project's own `node_modules/typescript` is preferred over the global one.

Install commands per LSP are in the [macOS](#macos-homebrew) and [Windows](#windows-scoop) Quick Start sections. **Install only the LSPs for languages
you actually write** — each one adds a small startup cost only when its file types appear in a workspace.

### Workspace context hook

`hooks/workspace-context.js` (needs `node` and `gh`) runs when a session starts and gives Claude a short map of where it is working, so it knows the related repositories without being told each time:

* The current repository, and the other repositories from the same GitHub organization cloned next to it. When the session starts in a project's top folder instead of a repository, it uses the organization most of the subfolders belong to.
* A pointer to each repository's `README.md`, `docs/architecture.md` and `docs/db.md`, which Claude reads first to learn what a repository does before searching its code.
* The organization's shared context, read from `claude/context.md` in the organization's `.github` repository: what each repository does, which clients call which backend, the environments, the tracker and the compliance scope. Everyone in the organization gets it through GitHub, including people who cloned only one repository. Start from [docs/org-context-template.md](docs/org-context-template.md). Keep that repository **private** and readable by every team: a public `.github` repository becomes the organization's public profile.
* The [Cloud Officer open-source tools](hooks/references/cloud-officer-tools.md) (`ci-tools`, `github-build`, `ci-actions`, `soup`, ...) and when to use them.
* With `CO_PRIVATE_DIR` set (for example `export CO_PRIVATE_DIR="$HOME/Downloads/cloud-officer"` in `.envrc`), the Cloud Officer repositories cloned in that folder, such as `compliance` and `aws`. Leave it unset if you don't have them.

The organization file is cached for 24 hours in `~/.cache/co-dev/workspace-context/` (6 hours when the file does not exist), and the last cached copy is used when GitHub is unreachable; delete the cache to pick up an edit sooner. The whole context stays under Claude Code's 10,000-character limit, so a long organization file is cut off with a link to the full file. Keep the organization file under about 6,000 characters so it is not cut off in a folder with many repositories. `work-issue` uses the map to check how the other apps already handle a feature before changing one. `CO_DEV_WORKSPACE_CONTEXT=off` disables the hook.

### direnv reload hook

`hooks/direnv-reload.js` (needs `node`) runs when a session starts and adds a few lines to Claude Code's `CLAUDE_ENV_FILE`, which Claude Code runs before every Bash command. Those lines load the current folder's `.envrc` and wrap `cd`, `pushd` and `popd` so they reload it on every change of folder. A `cd ../pnp-api && gh pr create` in one command now uses `pnp-api`'s `GITHUB_TOKEN`, not the token of the folder Claude started in. It does nothing when `direnv` is not installed or the `.envrc` is not allowed. MCP servers still keep the credentials they started with; see [Switching accounts](#switching-accounts). `CO_DEV_DIRENV_RELOAD=off` disables it.

### AWS SSO login hook

`hooks/aws-sso-login.js` (needs `node`) runs after every Bash command. When the command calls `aws` and its output says the SSO session is missing or expired (`Token has expired and refresh failed`, `Error loading SSO Token`, `The SSO session associated with this profile has expired` or `ExpiredToken`), it tells Claude to run `aws sso login` for that profile in the background, to tell you a browser tab is waiting for you to sign in, and to retry the failed command once when the login ends. A second failure is reported to you. The profile comes from `--profile`, else from an `AWS_PROFILE=` in the command, else from the `.envrc` of a `direnv exec <folder>` or `cd <folder>` target or of the working folder. The hook only adds this instruction: Claude starts the login, so it knows when to retry. It works with or without the `aws` skill loaded, which has the same rule. `CO_DEV_AWS_SSO_LOGIN=off` disables it.

### ISO review context hook

`hooks/iso-review-context.js` (needs `node` and `gh`) gives Claude's built-in `/code-review` the repository's ISO scope, at every level except `ultra`, with no file committed to the reviewed repository. When `/code-review` is typed or invoked as a skill, it adds a checklist of what to look for to the session and to the subagents the review starts. Findings stay in plain language, with no control numbers. The context is cleared when the turn ends and no background work is still running.

The scope comes from two GitHub repository custom properties. Define them once at the organization level (Settings → Custom properties), set an org default, and override per repository:

| Property | Values |
| --- | --- |
| `compliance` | `none`, `iso27001`, `iso13485`, `both` |
| `iec62304_class` | `none`, `A`, `B`, `C` |

Values are cached for 24 hours in `~/.cache/co-dev/compliance/` (the last cached value is used if `gh` fails); delete the cache files to pick up a change sooner. An invalid value makes the review say the scope could not be determined. `CO_DEV_COMPLIANCE` and `CO_DEV_IEC62304_CLASS` override them for repositories not on GitHub. Repositories set to `none`, unset, or unreadable get nothing. `/review-pr <level> <PR>...` (or `--all-open`) reviews each PR once and then only follows up. When a `/review-pr` report already exists for the PR (posted on GitHub by you or a collaborator other than the PR's author, or printed on this machine), the run checks whether each earlier item is `fixed`, `not fixed` or `withdrawn` and whether the changes made since broke anything; it raises nothing new on code already reviewed, except a data loss, security hole or outage it comes across. `--fresh` forces a full review. In both cases every new bug and Should fix item is checked by a separate read-only agent (`co-dev:review-finding-verifier`) told to disprove it, and `skills/review-pr/scripts/review-state.js` refuses a finding whose quoted line is not at the PR head, works out the verdicts and prints the report; it keeps the last report per PR in `~/.cache/co-dev/review-pr/`. The first review reads each PR's ticket, runs `/code-review` with `--include-nits --include-pre-existing` always on, checks every PR against the repository's own conventions (sibling files, `CLAUDE.md`, `docs/architecture.md`, linter configs and the `code-standards` rules), reports where the code departs from the PR's Design and Impact sections without blocking on it, and gives one `Yes`, `No` or `Can't confirm` per PR in a table whose columns (Does the job?, Free of blockers?, Merge?) all use those three values, `Yes` always meaning good. Under the table, each PR shows its ticket checklist (items labelled `T1`, `T2`…, each `met`, `not met`, `can't tell` or `out of scope` with its `file:line`), when it cannot merge a fix plan whose items are tagged `(ticket Tn)`, `(bug)`, `(conflict)` or `(CI)`, and up to 8 verified **Should fix** items that never change the verdict; every fix plan and Should fix item has its own number, counted once across the whole report, so you can name it ("fix 4") in chat or when picking items. It then offers to apply the plan and the Should fix items to the PR branch. Two reviewed PRs that merge cleanly alone but conflict with each other get an `(overlap)` Should fix item on the higher-numbered one, without changing either verdict. `--post` posts each PR's report as one comment on it. It also covers `ultra`, whose cloud run does not see local hooks.

### Worktree guard hook

The plugin also ships a `PreToolUse` hook on `Bash` (`hooks/worktree-guard.js`, needs `node`). It blocks `git worktree add` when the new worktree is not inside the repository under `.claude/worktrees/` or `.worktrees/`, so sessions cannot leave `<repo>-<branch>` folders next to the repo. The denial tells Claude where to put the worktree instead.

### Verifier guard hook

A `PreToolUse` hook on `Bash`, `Write`, `Edit`, `NotebookEdit` and every MCP tool (`hooks/verifier-guard.js`, needs `node`) acts only inside the `co-dev:resolved-issue-verifier` agents that `verify-resolved-issues` spawns and the `co-dev:review-finding-verifier` agents that `review-pr` spawns, which read untrusted issue, PR and code text. It denies file writes, every MCP operation that is not a `get`, `list`, `search`, `fetch` or `*_read`, and every Bash command not on its read-only list: read subcommands of `git`, `gh` (`api` only as a GET without fields) and `jira`, and plain readers such as `cat`, `grep`, `rg`, `find`, `jq` and `sort` without their options that run programs or write files. Commands may be piped or joined, but redirects, `$(…)`, backticks, `$VAR`, subshells and variable prefixes are denied. Every other session and agent is unaffected.

### Run guard hook

A `PreToolUse` hook on `Bash` (`hooks/run-guard.js`, needs `node`) keeps test, lint and build runs from hanging or losing their output. It applies to every skill and session, and recognizes:

* Tests: Rails, RSpec, PHPUnit, Pest, Behat, pytest, unittest, coverage, tox, Jest, Vitest, Playwright, npm/pnpm/yarn/bun and Node tests, Go, .NET, Swift, Cargo, Maven, CTest, Mix, `make test`, and project scripts such as `bin/ci` or `./script/test.sh`
* Linters: `linters`, and RuboCop, ESLint, Ruff, SwiftLint, golangci-lint, Semgrep, Trivy, Brakeman, PHPStan and similar, unless they are given named files
* Builds: `xcodebuild`, Gradle, Swift, Cargo, Maven, CMake, `tsc`, `npm run build`, `next build`, `vite build` and `docker build`

It also looks inside `docker compose exec`, `docker run`, `xargs`, `bash -c` and version managers. Database queries, deployments, cloud CLIs and the Xcode MCP tools are not covered. It denies the command when the run:

* Is piped into something that stops reading early (`head`, `grep -m`, `grep -q`, `sed q`, `awk exit`), which leaves a parallel run waiting forever
* Has no hard limit (`timeout -k 10 300 ...`), or one over 300 seconds (900 for builds and project scripts). Claude Code's own timeout only moves a command to the background
* Repeats the same full suite with nothing changed in between

The denial gives the form to use, which saves the output to a file. The limit is not required when neither `timeout` nor `gtimeout` is installed (`brew install coreutils`). `CO_DEV_RUN_GUARD_MAX` sets another maximum in seconds, and `CO_DEV_RUN_GUARD=off` disables the hook. Commands the parser cannot read are allowed.

### Work budget hook

`hooks/work-budget.js` (needs `node`) watches each `work-issue` run and tells Claude when it stops making progress: a test, lint or build run repeated with no file change, the same command failing three times in a row, and a run killed at its limit. Opening the pull request ends the watch. Each agent of a batch is watched on its own, starting over at each new issue when one agent works several issues in one worktree; opening the batch's pull requests ends the batch. The hook only adds messages and never blocks a command. State is kept in `~/.cache/co-dev/work-budget/` and removed when the session ends. `CO_DEV_WORK_BUDGET=off` disables it. Apart from the hook, `work-issue` itself stops when three successive fixes each make a different test or check fail, reports the chain and asks you, and it reruns the tests instead of reporting a pass that a later file change made stale or whose exit status a pipe (`| tee`, `| tail`) could have hidden.

### Design challenge and change record

A ticket says what to build, not how. `work-issue` decides the how for every issue before it writes any code, without stopping the run when the answer is obvious:

1. A designer agent lists the real ways to build it: as many as the problem has, often one, never a padded list, each with its pros and cons.
2. A challenger agent with a fresh context drops the weak ones, checks the impact against the code, and sorts every open point into already answered, the AI's call, or needs a person. It is skipped for a bug or task with one approach and no impact.
3. With one sensible approach and no impact on interfaces, the database, dependencies (SOUP), risk controls or privacy and security, the AI picks it without asking (`Decided by: AI (obvious)`). Otherwise it asks every open point with its pros and cons and a recommendation, and records the name of the person who answered.
4. Before any code, it writes the change record: the chosen approach, the others considered and why they lost, who decided, the AI's own calls, the five impact lines, and the tests and docs planned. It is stored in the git directory (`co-dev/change-records/<branch>.md`), so it is never committed.

While coding, a departure from the design is written under **Differences from plan**, and a change of approach or impact goes back to step 3. The tests and docs gates fill in what was done against what was planned (for a bug, a root cause labelled Proven, Inferred or Unknown, and the result of a revert check that sees the new test fail again with only the fix reverted; before changing reported behaviour, `git log -S` shows whether it was deliberate, and if so you are asked), the docs gate includes the SOUP file, and `create-pr` copies the record into the PR template unchanged. A combined PR fills each template line once with every issue's value, prefixed by its ref (`**Decided by:** #123: AI (obvious). #124: Jane Doe.`), so it passes the CI `pr-body` check like a single-issue PR. In a batch, issues with an obvious design are built at once and the others wait, with every question asked together at the end. `review-pr` checks the code against the PR's Design and Impact sections and reports a mismatch as a design remark, which never blocks the merge on its own.

### Automatic review of the PR

Once its PR is open, `work-issue` runs `/review-pr auto <PR> --apply` on it, in a batch once for all the PRs, before the QA checklist, the posted screens and the move to **Code Review**. `sprint-quick-wins` does the same.

`auto` picks the level from the PR's Impact section and its diff (`skills/review-pr/scripts/review-level.js`), so the same PR always gets the same level. The level and its reason are printed before the review starts, and the board shows them with the stage each PR is at. The highest match wins, and a sensitive path counts even when the Impact line says `none`:

| Level | When |
| --- | --- |
| `low` | Only docs, copy, assets or formatting |
| `medium` | Anything else |
| `high` | A new feature, an interface or dependency change, a function used in three or more other files, or more than 300 changed lines (docs, assets, tests, lockfiles and generated files not counted) |
| `xhigh` | A migration, authentication, security or personal data, or a risk control |

It never picks `max` or `ultra`. `WORK_ISSUE_REVIEW` in the repository's `.envrc` replaces the choice with `low`, `medium`, `high` or `xhigh`; `off` makes `work-issue` skip the review.

With `--apply`, each finding is either fixed alone (one clear fix inside the ticket and the design) or asked: two sound fixes, a change to the design or its impact, scope beyond the ticket, a ticket item the code cannot settle, anything hard to undo. The questions come first and together, then the fixes go out in one push and a follow-up review checks them, at most two rounds. A PR that still does not reach `Yes` always comes to you: fix it, accept what remains, or leave it out of **Code Review**. The ticket items the review calls done are also checked by the independent verifier. The report is shown in the session and not posted on the PR.

A later `/review-pr` on the same machine is a follow-up of this review; add `--fresh` for a full one.

### Visual proof of frontend changes

When a `work-issue` change touches UI code, it can run the app against a test backend (RC, beta or a local dev server, never production) right after the code is written, before the tests, the docs, the PR and the review. It compares each screen with the ticket, its acceptance criteria and its Figma design, and fixes the code until the screen is right, at most three rounds; a screen that is still wrong, or a choice of how it should look, comes to you. The screens are then attached to the issue, so reviewers and testers look at them instead of running the build themselves. It is on in a repository whose `.envrc` sets the `PROOF_*` variables below; anywhere else the PR body says it was skipped.

| Variable | Example | Purpose |
| --- | --- | --- |
| `PROOF_BACKEND` | `rc`, `beta`, `local-dev` | Label of the backend the screens were taken against; `prod`/`production` is refused |
| `PROOF_FORBIDDEN_HOSTS` | `compliance.cloudofficer.ca` | Hosts (and their subdomains) a proof must never open, for example production |
| `PROOF_LOGIN` | `email` (default), `email-code`, `email-link`, `password`, `password+totp` | How the test accounts sign in |
| `PROOF_ACCOUNTS` | `free=qa+free@example.com,paid=qa+paid@example.com` | One test account per plan or role; Claude picks the one(s) the issue concerns |
| `PROOF_PASSWORD_<ACCOUNT>`, `PROOF_TOTP_<ACCOUNT>` | `op://QA/app-user/password`, `op://QA/app-user/one-time password` | For password logins: 1Password references only. The TOTP reference points at the one-time password field, whose seed is read once and the codes computed locally |
| `PROOF_BROKER` | `off` | Turns off the per-session secret broker, so each secret is read with its own `op read` (and its own 1Password prompt) |
| `PROOF_PROFILES` | `clinic,etna-ms` | Several apps in one repository; any variable suffixed `_<PROFILE>` (`PROOF_IOS_SCHEME_ETNA_MS`) applies to that app only |
| `PROOF_IOS_SCHEME`, `PROOF_IOS_CONFIG`, `PROOF_IOS_DEVICE` | `App`, `Debug-RC`, `iPhone 16` | iOS build pointed at RC, on a fixed simulator |
| `PROOF_ANDROID_VARIANT`, `PROOF_ANDROID_AVD` | `rcDebug`, `Pixel_8` | Android variant pointed at RC, on a fixed emulator |
| `PROOF_WEB_START`, `PROOF_WEB_URL` | `npm run dev:rc`, `http://localhost:5173` | Web app run against RC (or only `PROOF_WEB_URL` for a deployed RC site) |
| `PROOF_WEB_SIGN_IN`, `PROOF_CHROME` | `/users/sign_in`, a Chrome or Chromium binary | Web sign-in page for a password login, and the browser `capture-web` runs headless (default: Google Chrome, then `google-chrome`/`chromium` on the `PATH`) |
| `PROOF_CODE_PATTERN` | `\b(\d{6})\b` (default) | How to find the login code in the email |
| `PROOF_LINK_PATTERN` | an `https://` or app-scheme link (default) | How to find the login link in the email |
| `PROOF_PREREQUISITES` | `market=screen-unreachable:the server picks the country from the IP;facebook=login-failed:needs a Facebook account` | Shots the device cannot reach, as `name=<None code>:<reason>` entries separated by `;`; the proof plan marks them `None:` up front instead of trying. Any code but `1password-locked` |
| `PROOF_LINK_REWRITE` | `https://app.example.com/=>myapp-rc://` | Rewrites the email's link so it opens the RC app or site; comma-separated `from=>to` rules. `PROOF_LINK_REWRITE_WEB` (or `_IOS`, `_ANDROID`) applies to that platform only, so one workspace `.envrc` can serve every app |

For a password login, 1Password is asked once per Claude Code session, at the start of the run while you are still there: `work-issue` runs `proof.js broker warm` before any other work when the issue may touch the UI. It starts a small broker that reads every `PROOF_PASSWORD_*` and `PROOF_TOTP_*` reference in a single `op inject`, keeps the values in memory only, and serves only those references over a Unix socket in `~/.cache/co-dev/proof-broker/` (folder `0700`, socket `0600`) until the Claude Code process exits, or for at most 12 hours. TOTP codes are computed from the stored seed, so a fresh code never prompts again. A refused or unanswered prompt is remembered for the session; `proof.js broker warm --retry` clears it and prompts again. If 1Password is still locked when the screens are due, the PR opens with its proof marked `Pending:`, then Claude asks whether to retry or skip the proof (once for a whole batch, with a push notification when available); it never skips on its own. A wrong `op://` reference is reported as such, not as a locked vault, and does not stop the other accounts from being read. Without the broker, every command Claude runs is a new terminal session to 1Password, and each read would prompt; on iOS the password goes through the simulator's pasteboard so it never appears in the conversation. On the web, `proof.js capture-web` signs in in its own headless Chrome (password from the broker, TOTP code when the app asks for one) and captures every screen of the batch in that process, switching to each issue's branch between shots; a mode-600 session file lets a shot be redone without signing in again. For a passwordless login, Claude asks the app for a login email, reads the QA mailbox through the email MCP configured in your environment (only mail to that account received after the request), types the code, or opens the rewritten link when the screen has no code field. A per-account lock keeps parallel runs from using each other's codes, and codes and links are never written to the PR, the issue or the logs. It captures one screen per acceptance criterion (before and after for a bug), shrinks each to a 1x PNG of about 150 KB, and records an optional short flow (MP4 on Jira, GIF on GitHub).

The screens go on the issue, in the QA checklist comment, not on the PR: as native attachments on Jira, and on GitHub (which has no upload API) as files on an orphan `pr-proof` branch, pinned to the commit that holds them. The PR body's `## Visual proof` section links there, marked out of date when a file other than tests and docs changed after the capture and the screens were not checked again. When a later test or review fix changes a captured screen, that screen alone is checked again. A failed proof never blocks the PR, but it is never skipped either: a UI change is not moved to Code Review until `proof.js check` accepts the PR body's `## Visual proof` section, which must hold the captured line or a `None:` with a coded failure (`build-failed`, `device-failed`, `backend-down`, `login-failed`, `no-login-email`, `account-locked`, `screen-unreachable`), or `None: 1password-locked: skipped by the user` when you chose to skip it. `Pending:`, an empty section, or a `Skipped:` for a UI change other than "proof not configured" or "refused" are rejected. The test backend must hold test data only, since the screens are stored in Jira or GitHub; Claude drops any screen that shows what looks like another person's data. In a batch, each agent checks the screens of its own issue right after its code; `proof.js device acquire` gives them the simulator, emulator or browser one at a time, only while they install and capture, and a turn left unused for 10 minutes goes to the next. A doubt about the look pauses that issue until you answer, then it goes on from its own branch. Screens an agent cannot check (a tool, login or 1Password failure) are checked by the command before the PRs, in one device session, from the build the agent left (`proof.js artifact keep` and `artifact install`, refused when the build is from another commit). A repository can ship scripts for long recurring paths (guest sign-up, magic-link login) as `.co-dev/proof-flows/<name>.sh`, which `proof.js flow run <name>` runs from the default branch with their output kept out of the logs. The helper is `skills/work-issue/scripts/proof.js`.

### Email guard hook

A `PreToolUse` hook on mail MCP tools (`hooks/email-guard.js`, needs `node`) checks every draft, send, reply or forward call from a tool whose name contains `mail` or `outlook` (for example the Google Workspace MCP's `draft_gmail_message` and `send_gmail_message`, or an Outlook / Microsoft 365 MCP). It denies the call when the subject or body contains an em dash, an en dash or `--` outside `<code>` or `<pre>` (so a command such as `ruby audit.rb --config macos.yaml` can be written exactly), when the body contains Markdown (`-` bullets, `#` headings, `**bold**`, `[text](url)` links, backticks, pipe tables), or when the body format is plain text instead of HTML. The denial tells Claude what to fix, and the `email-writing` skill has the full house style. Because a draft is stored on the mail server, an HTML body with real `<ul><li>` lists looks native in macOS Mail, Mimestream, Outlook and Gmail alike; no client detection is needed. Set `CO_DEV_EMAIL_GUARD=off` to disable it for a session. Email sent through a CLI such as `gmail` is not checked.

### Slack guard hook

A `PreToolUse` hook on Slack MCP tools (`hooks/slack-guard.js`, needs `node`) checks every send, schedule, draft, post or reply call from a tool whose name contains `slack` (for example the `slack` plugin's `slack_send_message` and `slack_schedule_message`, or the claude.ai Slack connector). It denies the call when the message opens with a greeting to a person (`Hi Yves,`, `Bonjour Marie,`, a lone `Hello`), ends with a sign-off and a name (`Thanks,` then `Yves`, or `Cheers, Yves`), or contains Markdown Slack does not render (`**bold**`, `#` headings, pipe tables, `[text](url)` links). A greeting to the whole channel (`Hi team,`, `Bonjour à tous,`, `<!channel>`) and a plain `Thanks!` are allowed, and text inside backticks or code blocks is not checked. Canvases take standard Markdown and are not checked. The denial tells Claude what to fix, and the `slack-writing` skill has the full house style. Set `CO_DEV_SLACK_GUARD=off` to disable it for a session.

### Ask guard hook

A `Stop` hook (`hooks/ask-guard.js`, needs `node`) catches the question that scrolls away. When a turn ran at least 10 tool calls since your last prompt and ends on a question in plain text (a last line ending in `?`, or a waiting phrase such as "waiting for your answer", "let me know which", "should I proceed", "dis-moi si"), it blocks the stop. Claude is told to ask with `AskUserQuestion`, which opens a dialog that stays on screen, or, when the choice needs no review at all, to take its recommended option and note it (under **AI calls** in a `work-issue` change record). Short chat turns, text in backticks or code blocks, and a turn already continued by a Stop hook are not checked. `CO_DEV_ASK_GUARD_MIN_TOOLS` changes the 10-call threshold, and `CO_DEV_ASK_GUARD=off` disables it.

`work-issue` follows the same rule: it asks up front (step 5 for the what, step 6 for the how when more than one approach is sensible), asks straight away anything a person should review that comes up later, and never leaves such a question in the PR description. It makes silently only the choices that need no review, listed under **AI calls** in the change record as information. In a batch, an issue with a question is parked with `needs_input` while the others finish, every parked question is asked in one dialog at the end, and the parked issues then continue in parallel. Each question opens with the issue in plain words and what the choice decides, and each option says what happens if it is picked and its main downside, so you can answer without having read the issue.

### Claim guard hook

`hooks/claim-guard.js` (needs `node`) stops outputs from citing sources nobody opened. It applies to every skill, session and subagent.

**What it remembers.** After each successful call, it adds to a per-session list what the call opened: a URL fetched with `WebFetch` or a fetch MCP tool, a file read with `Read`, a folder or file searched with `Grep` or `Glob`, a GitHub issue or PR or a Jira ticket viewed through an MCP tool, and the URLs, paths, tickets and PRs those results list. In Bash only known readers count (`curl`, `wget`, `gh api`, `gh pr view`/`list`/`diff`, `gh issue view`/`list`, `gh search`, `git show`/`log`/`diff`/`grep`/`blame`, `jira issue view`/`list`, and `cat`, `head`, `tail`, `sed`, `grep`, `rg`, `ls`, `jq` on a path); a command never counts just because it succeeded. What you type in a prompt counts too. Never counted: Claude's own text, Agent and Workflow results, background task notifications, hook messages, failed calls, a reference that a result only repeats from the call's own input (the body a create call echoes back, the query of a search), an output tool's result other than the URL of what it created, and what a file the session wrote says when it is read back (the file itself may still be cited). The list lives in `~/.cache/co-dev/claim-guard/<session>.jsonl` (mode 0600), shared by the session's subagents, kept across compaction, and removed when the session ends (files older than 7 days are removed too). It holds URLs without their fragment, paths, ticket and PR references, and hashes of six-word windows of each read result for the quote check; never the text itself.

**What it checks.** Before a `Write` or `Edit` of a `*.md` or `*.mdx` file or anything under a `docs/` folder (not under `~/.claude/` or the temp folder), a GitHub or Atlassian create, update, comment or review call, a mail or Slack send, and a `gh pr`/`gh issue` `create`, `edit`, `comment` or `review`, a `gh api …/comments` or a `jira issue create`, `edit` or `comment add` in Bash (inline `--body`, a heredoc fed to `--body-file -`, or a body file), and when Claude ends its turn (the final answer). It reports:

* a URL never fetched or returned by a tool (fragments ignored; `example.com`, `localhost`, `*.test` and URLs with `{`, `<`, `$` or `...` are placeholders and skipped);
* a file never read or searched, a `path:line` (or `path#L12`, `path:12-20`) past the end of the file, and a `path:line` whose file does not exist (a path with no line that does not exist yet is skipped, as it may be a file to create);
* a Jira key, `#123` or `owner/repo#123` never viewed (look-alikes such as `ISO-27001` or `UTF-8` are skipped);
* in report files (`docs/**`, `*-report.md`, `*_REPORT.md`, `*-audit.md`), a quote of six words or more, in double quotes or a `>` block, that is not word for word in an opened source. This one only ever warns.

Fenced and indented code blocks are not checked (inline backticks are), nor the file's own path, the `https://claude.ai/code/session_…` attribution, and references the plugin itself ships in its skills, agents, docs and hook context.

**Modes.** `CO_DEV_CLAIM_GUARD` sets it:

* `warn` (the default): the call goes ahead; Claude gets the list of unverified references with the instruction to open each source or remove the claim, and you see a one-line `claim-guard:` notice. At the end of a turn you see the notice only.
* `block`: the call is denied with the list (at most 10, then a count); a turn that ends with an unverified reference is continued once, never twice.
* `off`: nothing is recorded or checked, and the rule below is not injected.

**The citation rule.** At every session start (including after `/compact`, a resume or a fork) and in every subagent, the hook adds `hooks/references/citation-rule.md` to Claude's context: every factual claim in an output carries its source (a link, a `path:line`, a ticket, or the query or command), and a source is cited only after it was opened in this session. No skill file had to change.

**Known gaps.** A source opened before the plugin loaded, in the session a fork or resume came from, or by a call whose output was cut before the reference is reported as unverified: open it again. A body passed as `--body-file "$VAR"` cannot be read before the command runs and is not checked. A claim with no reference at all is covered only by the rule, and whether a source supports the claim is not judged. This is why the guard starts in `warn` mode: switch to `block` once the warnings you see are the right ones.

### Waiting notification hook

`hooks/notify-waiting.js` (needs `node`, macOS only) raises a desktop notification when Claude Code waits for you: on every `Notification` event (a permission prompt, Claude idle and waiting for your input, an MCP form) and when an `AskUserQuestion` dialog opens, with the first question as the message. The title names the project folder. It uses `terminal-notifier` when it is installed (`brew install terminal-notifier`) and `osascript` otherwise, and passes the text as arguments, never inside a script. Claude Code sends the permission and idle events only when you seem away from the terminal (no typing for about six seconds, or 60 seconds after a reply). `CO_DEV_NOTIFY=off` disables it.

### Mods

`hooks/hooks.json` also names a Claude Code hooks module, `hooks/mods/register.tsx`, which changes only what the interface draws. It never changes what a skill computes, what the model reads or whether a tool call runs:

* **Ticket links.** In Claude's replies, `#123` and `owner/repo#123` (same GitHub owner as the session's `origin` remote) link to the GitHub issue, Jira keys such as `DEV-1234` link to `$JIRA_URL/browse/DEV-1234`, and bare GitHub pull request and issue URLs are shortened to `owner/repo#123`. Nothing is linked to any other host: without a `github.com` remote or an `https` `JIRA_URL` the references stay plain text. Code spans, code blocks, existing links and look-alikes such as `ISO-27001`, `UTF-8` or `SHA-256` are left alone.
* **Parallel runs pane.** When `work-issue` (several issues), `sprint-quick-wins` or `code-review-deep` starts its workflow, a `Parallel runs` pane opens (unasked only on a terminal of 144 columns or more) with each agent's issue (the current one of `3 of 5` when one agent works several), what it is doing (`testing`, `linting`, `editing`…) with its edit and test-run counts, its latest step, and once it ends its outcome (the PR title, `blocked: <reason>`, or `2 ready, 1 blocked`) and every pull request opened for it. `/co-dev-runs` opens the pane, and prints the same list as text when no pane can be placed; the pane and the text also hold the progress board.
* **Progress line above the prompt.** While a parallel run, a progress board or a single-issue `work-issue` todo list is active, one line above the prompt shows it at any width and on mobile, for example `work-issue · 4/6 done · IN-6007 testing · IN-6009 PR #88 · IN-6004 blocked`.
* **Notices.** A one-line notice on the bar by the prompt when a pull request opens, an agent is blocked (with its reason), an issue waits for your answer, or the no-progress check reports a stuck run.
* **Gate checklists.** Under a `work-issue` workflow call, one line per issue ticks its gates: Design, Challenge, Implement, Visual proof, Tests, Docs, PR and Review, with the review's level (`Review (high)`) (`✓` done, `…` running, `✗` failed, `?` waiting for you, `–` not needed, `·` not yet). A single-issue run gets the same line under its todo list.
* **Review progress.** While `/review-pr` runs, alone or from `work-issue`, the line above the prompt shows each PR's level and stage, for example `review · PR #88 [high] code review (2/5 reviewers done)`: reading the ticket, code review, checking findings, writing the report, fixing, checking the fixes, waiting for your answer. `/co-dev-runs` also gives the reason for the level.
* **Progress board.** The `mcp__co-dev__progress_board` tool lets a long skill (`triage-monitoring`, `review-aws-cost`, `weekly-dev-report`, `verify-resolved-issues`, `sprint-quick-wins`, `migrate-code`) set its items and update each status (`running`, `done`, `blocked`, `question`, `failed`…); the board feeds the progress line and shows in `/co-dev-runs`.
* **Report cards.** A reply holding a severity table (the `triage-monitoring` severity summary, the `review-aws-cost` summary, with its verified saving in the heading), the `review-pr` verdict table or the `verify-resolved-issues` counts is drawn inside a card headed with the counts, for example `Report · 3 findings: 1 Critical · 2 High` or `Review · 3 PRs: 1 Yes · 1 No · 1 Can't confirm`. On a terminal narrower than 60 columns it stays plain text.
* **Status line.** Counts only, for this session: `co-dev: 3 PRs opened · 1 blocked · 2 questions waiting`. Nothing on it measures time.

Without mods (an older Claude Code, `claude -p`, the SDK, or mods turned off) every skill prints the same text as before, so nothing depends on them.

### Local Development

```bash
claude --plugin-dir /path/to/claude-code-plugin-dev
```

Run the same checks as CI before opening a pull request:

```bash
node scripts/check-workflow-syntax.js
node scripts/check-repo-consistency.js
npm test
```

`npm test` and CI also run the mod tests, `hooks/mods/*.test.tsx`, against Claude Code's own test kit with `npx -y @anthropic-ai/claude-code@latest plugin test .` (unpinned, so it tests the current Claude Code release; it needs network access but no login). Two more checks run by hand: `claude plugin validate .` reads the hooks module the way Claude Code loads it, and `tsc -p .` type-checks the module once Claude Code has written its API declarations to `.claude-plugin/types/` (an interactive `claude --plugin-dir .` session writes them; the folder is not committed).

## Contributing

We love your input! We want to make contributing to this project as easy and transparent as possible, whether it's:

* Reporting a bug
* Discussing the current state of the code
* Submitting a fix
* Proposing new features
* Becoming a maintainer

Pull requests are the best way to propose changes to the codebase. We actively welcome your pull requests:

1. Fork the repo and create your branch from `master`.
2. If you've added code that should be tested, add tests. Ensure the test suite passes.
3. Update the documentation.
4. Make sure your code lints.
5. Issue that pull request!

When you submit code changes, your submissions are understood to be under the same [License](LICENSE) that covers the project. Feel free to contact the maintainers if that's a concern.
