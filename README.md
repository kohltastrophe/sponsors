<div align="right">
<a href="https://github.com/kohltastrophe/sponsors/releases"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/kohltastrophe/kohltastrophe/main/.github/img/link-download-dark.svg"><img alt="Download" src="https://raw.githubusercontent.com/kohltastrophe/kohltastrophe/main/.github/img/link-download.svg"></picture></a>
<a href="https://discord.gg/kohl"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/kohltastrophe/kohltastrophe/main/.github/img/link-discord-dark.svg"><img alt="Discord" src="https://raw.githubusercontent.com/kohltastrophe/kohltastrophe/main/.github/img/link-discord.svg"></picture></a>
</div>

# sponsors

[![CI](https://img.shields.io/github/actions/workflow/status/kohltastrophe/sponsors/release.yml?style=for-the-badge)](https://github.com/kohltastrophe/sponsors/actions/workflows/release.yml) [![License](https://img.shields.io/github/license/kohltastrophe/sponsors?style=for-the-badge)](LICENSE.md) [![GitHub Release](https://img.shields.io/github/v/release/kohltastrophe/sponsors?style=for-the-badge)](https://github.com/kohltastrophe/sponsors/releases)

A zero-dependency `node24` GitHub Action and CLI that builds a light/dark-aware `sponsors.svg` wall and matching platform call-to-action cards from GitHub Sponsors, Ko-fi, and OpenCollective. It commits generated SVGs and rolling Ko-fi state to an orphan `badges` branch so `main` stays free of bot commits.

<p align="center">
  <picture><source media="(prefers-color-scheme: dark)" srcset="assets/preview/sponsor-github-dark.svg" /><img src="assets/preview/sponsor-github-light.svg" alt="GitHub Sponsors CTA card preview" width="390" /></picture><picture><source media="(prefers-color-scheme: dark)" srcset="assets/preview/sponsor-kofi-dark.svg" /><img src="assets/preview/sponsor-kofi-light.svg" alt="Ko-fi CTA card preview" width="390" /></picture>
</p>

<p align="center">
  <picture><source media="(prefers-color-scheme: dark)" srcset="assets/preview/sponsors-dark.svg" /><img src="assets/preview/sponsors-light.svg" alt="Sponsors wall preview" /></picture>
</p>

## What It Does

- Reads your funding handles from `.github/FUNDING.yml` (or falls back to the repository owner) and generates CTA cards only for the platforms you configure.
- Emits auto-themed `*.svg` files plus static `*-light.svg` and `*-dark.svg` pairs by default so GitHub `<picture>` embeds follow GitHub's theme picker and standalone SVG links follow OS color schemes.
- Deduplicates supporters across GitHub Sponsors, Ko-fi, and OpenCollective by profile identity, summing active recurring amounts before fetching avatars in parallel.
- Scales from small walls (`<= 20` sponsors at ~520px width) to large lists by compacting lower tiers and enforcing a 3.8 MB byte budget so GitHub's 5 MB Camo proxy limit is never exceeded.
- Writes directly to an orphan `badges` branch via Git plumbing without modifying `HEAD`, preserving sibling files on the same branch and skipping pushes when nothing changed.

## Quick Start

### 1. Add `.github/workflows/sponsors.yml`

If your repo has `.github/FUNDING.yml` (for example `github: your-username` and `ko_fi: your-kofi`), the action detects your platforms automatically. Without `FUNDING.yml`, it defaults to GitHub Sponsors for the repository owner.

```yaml
name: Sponsors

on:
  schedule:
    - cron: "0 */6 * * *"
  workflow_dispatch:
    inputs:
      dry_run:
        description: Render SVGs without updating badges
        type: boolean
        default: false
  repository_dispatch:
    types: [sponsors-updated, kofi-webhook]
  push:
    branches: [main]
    paths:
      - ".github/FUNDING.yml"
      - ".github/sponsors.json"
      - ".github/workflows/sponsors.yml"

permissions:
  contents: write

concurrency:
  group: sponsors
  cancel-in-progress: false

jobs:
  sponsors:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7

      - uses: kohltastrophe/sponsors@v1
        with:
          token: ${{ secrets.SPONSORS_TOKEN }}
```

When `SPONSORS_TOKEN` is unset, the action falls back to `github.token` to fetch your public GitHub Sponsors list and push to `badges`. GitHub redacts sponsor tier dollar amounts on `GITHUB_TOKEN`, so add a read-only classic PAT with only `read:user` (plus `read:org` for organization sponsors) as `SPONSORS_TOKEN` if you want automatic Featured tier placement by monthly amount.

### 2. Run the Workflow and Paste the Embed Snippet

Trigger the workflow once from the **Actions** tab (or push `.github/workflows/sponsors.yml`). Open the completed run summary and expand **README embed snippet** to copy ready-to-paste `<picture>` HTML tailored to your repo, branch, and platforms.

For manual reference, a GitHub + Ko-fi embed looks like this (`width="390"` fits two cards side by side in repository README columns; profile READMEs can use `422`):

```html
<p align="center">
  <a href="https://github.com/sponsors/your-username"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/your-username/your-repo/badges/sponsor-github-dark.svg" /><img src="https://raw.githubusercontent.com/your-username/your-repo/badges/sponsor-github-light.svg" alt="GitHub Sponsors" width="390" /></picture></a><a href="https://ko-fi.com/your-kofi"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/your-username/your-repo/badges/sponsor-kofi-dark.svg" /><img src="https://raw.githubusercontent.com/your-username/your-repo/badges/sponsor-kofi-light.svg" alt="Ko-fi" width="390" /></picture></a>
</p>

<p align="center">
  <a href="https://github.com/sponsors/your-username"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/your-username/your-repo/badges/sponsors-dark.svg" /><img src="https://raw.githubusercontent.com/your-username/your-repo/badges/sponsors-light.svg" alt="Sponsors" /></picture></a>
</p>
```

> [!TIP]
> **Make individual sponsors clickable with GitHub Pages:** GitHub renders README SVGs inside `<img>` tags (which disable links inside SVGs), and `raw.githubusercontent.com` serves a `sandbox` CSP. Enable GitHub Pages on your `badges` branch (root `/`) in repository settings, then link the wall image to `https://<your-username>.github.io/<your-repo>/sponsors.svg`. Visitors who click the wall open an interactive SVG where every avatar links to that sponsor's profile.

## Custom Configuration (`.github/sponsors.json`)

Create `.github/sponsors.json` only when you want custom tiers, identity overrides, exclusions, or manual sponsor entries. Include `"$schema"` for editor validation and autocomplete:

```json
{
  "$schema": "https://raw.githubusercontent.com/kohltastrophe/sponsors/main/sponsors.schema.json",
  "featured_threshold": 25,
  "active_window_days": 35,
  "exclude": ["some-bot"],
  "overrides": {
    "alex": "github:octocat",
    "octocat": {
      "name": "The Octocat",
      "url": "https://github.blog"
    }
  },
  "tiers": [
    { "title": "Gold sponsors", "monthly_dollars": 100, "preset": "xl", "cols": 4 },
    { "title": "Featured sponsors", "monthly_dollars": 25, "preset": "lg", "show_labels": true },
    { "title": "Sponsors", "monthly_dollars": 0, "preset": "base", "show_labels": false },
    { "title": "Past sponsors", "monthly_dollars": -1, "preset": "xs" }
  ],
  "sponsors": [
    {
      "github": "octocat",
      "name": "Alex",
      "platform": "kofi",
      "monthly_dollars": 5,
      "is_one_time": true,
      "date": "2026-12-06"
    }
  ]
}
```

- **`overrides`**: Keys match case-insensitively on login, display name, or `sha256:<email_sha256>`. Values accept GitHub shorthand (`"github:user"` or `"@user"`) or an object with `github`, `name`, `url` (any `https://` URL), `avatar_url`, `monthly_dollars`, or `is_one_time`.
- **`sponsors`**: Manual entries support `"github": "username"` (auto-filling `login`, `url`, and `avatar_url`) or any custom `https://` `url` and `avatar_url`. Entries remain active permanently unless you set `expires_at` or `date` (`YYYY-MM-DD`, active for `active_window_days`).
- **`tiers`**: Each tier supports `preset` (`xs`, `sm`, `base`, `md`, `lg`, `xl`), `monthly_dollars` (`-1` for past sponsors), `is_one_time`, `avatar_size`, `cols`, `show_labels`, `featured`, `cell_w`, `cell_h`, and `max_chars`.
- **Global options**: `split_themes` (default `true`), `tier_label_align` (`"center"` or `"left"`), `max_width`, `max_svg_bytes` (default `3800000`), `include_past`, `kofi_tiers`, and `allowed_hosts`.

<details>
<summary><strong>Real-Time Webhook Relay Worker (Optional)</strong></summary>

By default, the scheduled workflow refreshes sponsors every 6 hours. To update badges within seconds of a Ko-fi payment or GitHub Sponsors event, deploy `worker.mjs` to Cloudflare Workers:

```bash
npx wrangler deploy
npx wrangler secret put SPONSORS_TOKEN
npx wrangler secret put KOFI_VERIFICATION_TOKEN
npx wrangler secret put GITHUB_WEBHOOK_SECRET
```

- `SPONSORS_TOKEN`: Fine-grained GitHub PAT with **Contents: Read and write** on your target repository (triggers `repository_dispatch`).
- `KOFI_VERIFICATION_TOKEN`: Verification token from [ko-fi.com/manage/webhooks](https://ko-fi.com/manage/webhooks).
- `GITHUB_WEBHOOK_SECRET`: Webhook secret configured in your GitHub Sponsors dashboard (`Content type: application/json`).

The Worker resolves the target repository from the request path (`POST https://<worker>.workers.dev/<owner>/<repo>`), the `GITHUB_REPO` variable, the GitHub Sponsors `sponsorable.login` field, or the authenticated token owner (`<login>/<login>`). Ko-fi supporters can tag `@username`, `gh:username`, or `github.com/username` in their name or message to link their GitHub profile and avatar automatically, with SHA-256 Gravatar and initials fallbacks.

</details>

<details>
<summary><strong>Action Inputs and Outputs Reference</strong></summary>

### Inputs

| Input | Default | Description |
| :--- | :--- | :--- |
| `token` | `${{ github.token }}` | GitHub token for reading GitHub Sponsors tiers (`read:user` / `read:org`). Falls back to `push-token` when empty. |
| `push-token` | `${{ github.token }}` | GitHub token for pushing the orphan `branch` to `origin`. |
| `login` | `""` | GitHub user or organization login override (defaults to `.github/FUNDING.yml` or repo owner). |
| `kofi` | `""` | Ko-fi handle or URL override (defaults to `.github/FUNDING.yml`). |
| `opencollective` | `""` | OpenCollective slug override (defaults to `.github/FUNDING.yml`). |
| `config` | `.github/sponsors.json` | Optional JSON file with custom tiers, overrides, exclusions, and manual sponsors. |
| `output` | `""` | Output SVG path for the sponsors wall (defaults to `$RUNNER_TEMP/sponsors/sponsors.svg`). |
| `branch` | `badges` | Orphan Git branch for generated SVGs and rolling Ko-fi state (`""` skips branch publish). |
| `push` | `"true"` | Force-push the updated orphan branch to `origin` when its tree changes. |
| `dry-run` | `""` | Render SVGs without updating branches or pushing (auto-reads `workflow_dispatch` `inputs.dry_run`). |
| `split-themes` | `"true"` | Emit static `-light.svg` and `-dark.svg` pairs alongside auto-themed SVGs. |
| `working-directory` | `.` | Repository root directory. |

### Outputs

| Output | Description |
| :--- | :--- |
| `sponsors_count` | Total number of public sponsors rendered. |
| `has_recurring` | `"true"` when active recurring or GitHub sponsors exist. |
| `dry_run` | `"true"` when running in dry-run mode. |
| `svg_path` | Path to the generated `sponsors.svg` file. |
| `cards` | Comma-separated paths to the generated `sponsor-<platform>.svg` CTA cards. |

</details>

<details>
<summary><strong>CLI Usage</strong></summary>

```bash
sponsors --demo --output /tmp/sponsors.svg           # Render offline demo wall + light/dark pairs and CTA cards
sponsors --demo --no-split-themes -o /tmp/wall.svg   # Emit auto-themed SVGs only
sponsors --branch badges --push                      # Fetch live sponsors and publish to badges
sponsors --branch badges --dry-run                   # Preview output without updating refs or pushing
npm test                                             # Run unit, property, git branch, CLI, and worker tests
```

</details>

## Sponsors

`sponsors` is free and [MIT-licensed](LICENSE.md). If it helps your project, you can support development on [GitHub Sponsors](https://github.com/sponsors/kohltastrophe) or [Ko-fi](https://ko-fi.com/kohltastrophe).

<p align="center">
  <a href="https://github.com/sponsors/kohltastrophe"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/kohltastrophe/kohltastrophe/badges/sponsor-github-dark.svg" /><img src="https://raw.githubusercontent.com/kohltastrophe/kohltastrophe/badges/sponsor-github-light.svg" alt="GitHub Sponsors" width="390" /></picture></a><a href="https://ko-fi.com/kohltastrophe"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/kohltastrophe/kohltastrophe/badges/sponsor-kofi-dark.svg" /><img src="https://raw.githubusercontent.com/kohltastrophe/kohltastrophe/badges/sponsor-kofi-light.svg" alt="Ko-fi" width="390" /></picture></a>
</p>

<p align="center">
  <a href="https://kohltastrophe.github.io/kohltastrophe/sponsors.svg"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/kohltastrophe/kohltastrophe/badges/sponsors-dark.svg" /><img src="https://raw.githubusercontent.com/kohltastrophe/kohltastrophe/badges/sponsors-light.svg" alt="Sponsors" /></picture></a>
</p>
