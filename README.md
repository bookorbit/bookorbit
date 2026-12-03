<div align="center">

<h1>
  OpenOrbit
</h1>

An app attestation free version of BookOrbit.

[![Latest release](https://img.shields.io/github/v/release/bookorbit/bookorbit?label=latest&style=flat-square)](https://github.com/bookorbit/bookorbit/releases)

![BookOrbit dashboard showing reading stats, widgets, and book shelves](docs/images/dashboard-overview.png)

---

<a id="what-is-bookorbit"></a>

## 📚 What is BookOrbit?

**[BookOrbit](https://bookorbit.app)** organizes your books and lets you enjoy them anywhere: on iPhone, iPad, Apple Watch, Android, the web, Kobo, or KOReader. Your reading progress, highlights, and status stay synchronized, so you can start a chapter in one place and continue in another.

Around that core sit read-along books built from an ebook and its audiobook, book requests that download and file new titles for you, a spoiler-free AI reading companion, 12 metadata providers, reading statistics and achievements, OPDS and Send-to-Kindle delivery, multi-user accounts with OIDC/SSO, and automatic sync out to Hardcover, Readwise, and StoryGraph. All of it runs on infrastructure you control.


<a id="quick-start-docker"></a>

## 🐳 Quick Start (Docker)

```bash
mkdir bookorbit && cd bookorbit
mkdir -p books data/app data/postgres
curl -fsSLo .env https://raw.githubusercontent.com/bookorbit/bookorbit/main/.env.example
curl -fsSLo docker-compose.yml https://raw.githubusercontent.com/bookorbit/bookorbit/main/docker-compose.yml
```

Edit `.env` and set these required values:

```dotenv
APP_URL=http://your-server-ip:3000   # the URL you'll open in your browser
BOOKS_HOST_PATH=./books              # folder on your server where your book files live

POSTGRES_PASSWORD=         # database password           - openssl rand -hex 24
JWT_SECRET=                # signs login tokens          - openssl rand -hex 32
SETUP_BOOTSTRAP_TOKEN=     # one-time setup wizard token - openssl rand -hex 16
```

If your local book folder is owned by a user other than UID 1000, also set `PUID` and `PGID` to match that owner. Getting these wrong is the most common cause of permission errors on first scan.

Then start:

```bash
docker compose up -d
```

Open `http://your-server-ip:3000` and complete setup using your `SETUP_BOOTSTRAP_TOKEN`.

For the full installation guide including reverse proxy setup, host file permissions, secrets from mounted files, external databases, OIDC hardening, and environment variable reference, see **[bookorbit.app/installation](https://bookorbit.app/installation)**.


## 🛠️ Documentation

Full documentation lives at **[bookorbit.app](https://bookorbit.app/what-is-bookorbit)**: libraries, metadata, readers, Kobo sync, OPDS, users and permissions, OIDC and more.

**Guides**

- **Book requests**: indexers, download clients, path mappings, automation and the encryption key they need. See the [book requests guide](https://bookorbit.app/book-requests/).
- **AI providers**: connect OpenAI, Anthropic, Gemini, OpenRouter, a proxy or a local runner for AI features such as story guides, and the `AI_ENCRYPTION_KEY` that keeps provider keys encrypted. See [docs/AI_PROVIDERS.md](docs/AI_PROVIDERS.md).
- **Read-aloud**: optional STAlign generation and QuartzNet hardware acceleration. See [docs/READ_ALOUD.md](docs/READ_ALOUD.md).
- **API keys**: script and automation access with read-only, permission and library limits. See [docs/API_KEYS.md](docs/API_KEYS.md).
- **App attestation**: why a few features answer only the official iOS and Android apps, and what stays open to every client. See [docs/APP_ATTESTATION.md](docs/APP_ATTESTATION.md).
- **Jobs and bulk actions**: the Jobs page for long-running work, and bulk actions that keep running after the tab closes. See [docs/JOBS.md](docs/JOBS.md).
- **External metadata providers**: add a source that runs beside BookOrbit, such as FantLab or MangaBaka, with [docs/METADATA_PROVIDERS.md](docs/METADATA_PROVIDERS.md), or build your own with [docs/BUILDING_METADATA_PROVIDERS.md](docs/BUILDING_METADATA_PROVIDERS.md).

<<<<<<< Updated upstream
**Contributing**

- **Local development**: architecture, first-time setup, running, testing and conventions in [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).
- **Contributing**: branch naming, test expectations, the PR checklist and commit format in [CONTRIBUTING.md](CONTRIBUTING.md).

<a id="support-bookorbit"></a>

## ❤️ Support BookOrbit

BookOrbit is built and maintained independently. Behind what appears to be a single product is a growing ecosystem: the core server and web application, Kobo and KOReader integrations, native iPhone and Apple Watch apps, and an Android app currently in development.

Each part requires its own engineering, testing, compatibility, release, and support work. Keeping the entire ecosystem moving at its current pace, without compromising quality, requires considerable time, focus, and energy. Support helps make that pace sustainable and creates more room for thoughtful development.

If BookOrbit is valuable to you and you would like to support its continued development, you can:

- [Get the official iPhone and Apple Watch app](https://apps.apple.com/us/app/bookorbit-the-official-app/id6811807346)
- [Support BookOrbit on Ko-fi](https://ko-fi.com/neonbookorbit)
- [Contribute through Open Collective](https://opencollective.com/bookorbit)
- [Star BookOrbit on GitHub](https://github.com/bookorbit/bookorbit)

Financial support is entirely optional. Using BookOrbit, recommending it to others, or starring the repository also makes a meaningful difference.

<a id="unsupported-storage-configurations"></a>

## Storage requirements

Book libraries on SMB/CIFS or NFS are supported when the share is mounted read-only and **Read-only library** is enabled under the library's **File updates** settings. Keep application data, PostgreSQL, Book Dock, download and import folders, and writable libraries on local storage. For Docker, pass the book mount to the container as read-only as well. Use a read-only mount wherever BookOrbit or its download clients can reach the same collection.

Use a scheduled scan to discover new or changed files. Enabling **Watch folders** on a read-only library uses polling. For large shares, scheduled scans avoid the ongoing cost of polling. On a writable library, disabling automatic file updates still allows a manual **Write & Rename**. A read-only library blocks that action too. Metadata and cover edits stay in BookOrbit. Deleting a book removes its records and cached covers. A later scan can rediscover the source files.

Writable network storage, FUSE, cloud mounts and distributed filesystems remain unsupported. Writable paths require dependable atomic renames, locking and filesystem consistency.

<a id="repository-activity"></a>

## 📈 Repository Activity

![BookOrbit repository activity: commits, issues, and pull requests over the last 30 days](https://repobeats.axiom.co/api/embed/f572f532340ae02697af0a164e3839818071be2c.svg)

<a id="translations"></a>

## 🌐 Translations

Help translate BookOrbit into your language on [Crowdin](https://crowdin.com/project/bookorbit).

When adding user-facing text in code, add the Vue I18n key only to `client/src/locales/en.json`. Do not edit non-English catalogs in a feature pull request; untranslated keys fall back to English until Crowdin provides a translation. See [docs/LOCALIZATION.md](docs/LOCALIZATION.md) for the complete workflow.

[![Translation progress](https://raw.githubusercontent.com/bookorbit/bookorbit/generated-charts/translation-progress.svg)](https://crowdin.com/project/bookorbit)

<a id="star-history"></a>

## ⭐ Star History

[![BookOrbit GitHub star history](https://raw.githubusercontent.com/bookorbit/bookorbit/generated-charts/star-history.svg)](https://github.com/bookorbit/bookorbit/stargazers)

<a id="help-and-community"></a>

## 💬 Help and Community

- **Questions and help:** [Ask in GitHub Issues](https://github.com/bookorbit/bookorbit/issues/new?template=question.yml) or [browse help requests](https://github.com/bookorbit/bookorbit/issues?q=is%3Aissue%20label%3Asupport).
- **Community conversations:** [Start a conversation](https://github.com/bookorbit/bookorbit/issues/new?template=discussion.yml) or [browse community topics](https://github.com/bookorbit/bookorbit/issues?q=is%3Aissue%20label%3Adiscussion).
- **Bug reports:** [GitHub Issues](https://github.com/bookorbit/bookorbit/issues/new?template=bug_report.yml)
- **Feature requests:** [GitHub Issues](https://github.com/bookorbit/bookorbit/issues/new?template=feature_request.yml)
- **Security vulnerabilities:** Follow the private reporting process in the [Security Policy](.github/SECURITY.md).

Questions are welcome, even if you are unsure whether something is a bug. Share workflows, your setup, or companion apps in community conversations. See the [community guide](docs/COMMUNITY.md) for choosing a category and how topics are handled.

<a id="a-note-on-the-api"></a>
<a id="api-compatibility"></a>

## 🔌 API Compatibility

> [!IMPORTANT]
> BookOrbit's API evolves alongside its official clients. Backwards compatibility is maintained for released official apps, but the API is not currently a stable public integration surface, and compatibility with third-party clients is not guaranteed. For the most reliable experience, use the official apps, OPDS, Kobo sync, or the KOReader plugin.

=======
>>>>>>> Stashed changes
<a id="credits"></a>

## 🙏 Credits

BookOrbit's read-aloud generation is built on the work of the [Storyteller](https://gitlab.com/storyteller-platform/storyteller) project. Its open-source libraries, `@storyteller/align` and `@storyteller/ghost-story`, align an ebook with its audiobook to produce the EPUB 3 read-along, and the QuartzNet alignment models come from Storyteller's model registry. Many thanks to the Storyteller team for their incredible work.

<a id="license-and-attribution"></a>

## ⚖️ License and Attribution

Copyright (C) 2025-2026 neon and BookOrbit contributors.

BookOrbit is licensed under the **[GNU Affero General Public License v3.0 only](LICENSE)**.

BookOrbit material whose copyright holders have authorized them is also subject to the **[BookOrbit Additional Terms](ADDITIONAL_TERMS.md)** under sections 7(b), 7(c), 7(d), and 7(e) of the GNU AGPL v3. See the **[Attribution and Legal Notice](NOTICE)** for the required attribution.

---

**Powered by [BookOrbit](https://github.com/bookorbit/bookorbit)**

Copyright (C) 2025-2026 neon.

Additional copyright is held by the respective BookOrbit contributors.

Original project: <https://github.com/bookorbit/bookorbit>

Licensed under the GNU Affero General Public License, version 3 only, with additional terms. This software is provided without warranty. You may redistribute and modify it under those terms.
