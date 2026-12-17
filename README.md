<div align="center">

<h1>
  <img src="docs/images/bookorbit-icon.png" alt="" width="128" height="128"><br>
  BookOrbit
</h1>

A self-hosted library and reading platform for ebooks, PDFs, audiobooks, and comics.

[![Latest release](https://img.shields.io/github/v/release/bookorbit/bookorbit?label=latest&style=flat-square)](https://github.com/bookorbit/bookorbit/releases)
[![Stars](https://img.shields.io/github/stars/bookorbit/bookorbit?style=flat-square&color=FFC72C)](https://github.com/bookorbit/bookorbit/stargazers)
[![GHCR Pulls](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fghcr-badge.elias.eu.org%2Fapi%2Fbookorbit%2Fbookorbit%2Fbookorbit&query=downloadCount&label=Docker%20Pulls&logo=docker&style=flat-square&color=2496ed)](https://github.com/bookorbit/bookorbit/pkgs/container/bookorbit)

[![Website](https://img.shields.io/badge/Website-bookorbit.app-blue?style=flat-square&logo=googlechrome&logoColor=white&color=4169E1)](https://bookorbit.app)
[![Demo](https://img.shields.io/badge/Demo-live-brightgreen?style=flat-square&logo=rocket&logoColor=white&color=40a829)](https://demo.bookorbit.app/magic?token=2d92cb900e184cf0eb8b11f72cffc6011673d1016e1b300d750eb3d76abc1572)
[![App Store](https://img.shields.io/badge/App_Store-download-0D96F6?style=flat-square&logo=appstore&logoColor=white)](https://apps.apple.com/us/app/bookorbit-the-official-app/id6811807346)
[![Google Play](https://img.shields.io/badge/Google_Play-download-3DDC84?style=flat-square&logo=googleplay&logoColor=white)](https://play.google.com/store/apps/details?id=app.bookorbit.reader)
[![Reddit](https://img.shields.io/badge/Reddit-r%2FBookOrbit-FF4500?style=flat-square&logo=reddit&logoColor=white)](https://www.reddit.com/r/BookOrbit/)

![BookOrbit on the web and on iPhone, both showing Snow Crash in progress. The web dashboard has a reading goal, a reading streak, and book shelves.](docs/images/dashboard-hero.webp)

<p align="center">
  <a href="#what-is-bookorbit">Overview</a> &bull;
  <a href="#this-fork">This fork</a> &bull;
  <a href="#quick-start-docker">Quick Start</a> &bull;
  <a href="#bookorbit-mobile-apps">Mobile Apps</a> &bull;
  <a href="#koreader-plugin">KOReader</a> &bull;
  <a href="#features">Features</a> &bull;
  <a href="#documentation-and-contributing">Docs</a> &bull;
  <a href="#community-and-support">Community</a> &bull;
  <a href="#support-bookorbit">Support</a> &bull;
  <a href="#managed-hosting">Hosting</a>
</p>

</div>

---

<a id="what-is-bookorbit"></a>

## 📚 What is BookOrbit?

**[BookOrbit](https://bookorbit.app)** is an open-source, self-hosted ecosystem for everything you read and listen to: ebooks, PDFs, audiobooks, and comics in one library, on iPhone, iPad, Apple Watch, Android, the web, Kobo, and KOReader. Start a chapter on one device and finish it on another; progress, highlights, and status follow you.

Around that core: read-along books that pair an ebook with its audiobook, book requests that find, download, and file new titles, an optional spoiler-free AI reading companion, 12 built-in metadata providers plus 15 ready-made external ones, reading statistics and achievements, OPDS and Send-to-Kindle delivery, multi-user accounts with OIDC/SSO, sync out to Hardcover, Readwise, and StoryGraph, and import from Booklore, Grimmory, Audiobookshelf, and Calibre-Web Automated. All of it runs on infrastructure you control.

![BookOrbit server at the centre. Books come in from library folders, the Library Dock, and book requests. They go out to the web app, iPhone and iPad, Apple Watch, Android, Kobo, and KOReader, to OPDS apps and Send to Kindle, and to Hardcover, Readwise, and StoryGraph.](docs/images/sync-diagram.webp)

<a id="live-demo"></a>

### 🚀 Live Demo

Try the live instance before you install. No account required.

[![Launch Live Demo](https://img.shields.io/badge/Launch%20Live%20Demo-2ea44f?style=for-the-badge&logo=rocket&logoColor=white)](https://demo.bookorbit.app/magic?token=2d92cb900e184cf0eb8b11f72cffc6011673d1016e1b300d750eb3d76abc1572)
[![Visit Website](https://img.shields.io/badge/Visit%20Website-bookorbit.app-4169E1?style=for-the-badge&logo=googlechrome&logoColor=white)](https://bookorbit.app)

> **Note:** The demo includes a sample library of public domain books. Some administrative features are limited in the public demo. Self-hosting BookOrbit provides the full experience.

<a id="this-fork"></a>

## This fork (`feat/custom-metadata-list-field`)

Personal fork work on top of upstream BookOrbit. **Not merged into [bookorbit/bookorbit](https://github.com/bookorbit/bookorbit) `main`.**

Adds a **list** custom metadata field type (multi-value string chips) with filter/sort, table editing, and EPUB/FB2 round-trip.

| Branch                                                                                                          | Purpose                                                                       |
| --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| [`feat/custom-metadata-list-field`](https://github.com/driedell/bookorbit/tree/feat/custom-metadata-list-field) | **This branch.** List-type custom metadata only.                              |
| [`feat/fanfic-manager`](https://github.com/driedell/bookorbit/tree/feat/fanfic-manager)                         | Default fork tip: hybrid fanfic manager built on top of this list-field base. |

Diff vs upstream: `git diff origin/main...feat/custom-metadata-list-field`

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

<a id="unsupported-storage-configurations"></a>

### Storage requirements

Keep application data, PostgreSQL, and writable paths on local storage. SMB/CIFS and NFS book libraries are supported when the share is mounted read-only and **Read-only library** is enabled in BookOrbit. Use a read-only bind mount in Docker as well. See the [storage guide](docs/STORAGE.md) for setup and scanning.

<a id="bookorbit-mobile-apps"></a>
<a id="bookorbit-for-iphone-and-apple-watch"></a>
<a id="bookorbit-for-android"></a>

## 📱 BookOrbit for iPhone, iPad, Apple Watch & Android

The official apps connect to your own BookOrbit server. Read, listen, download and upload from your phone or tablet, and your place, highlights and listening progress stay in step with the web reader, Kobo and KOReader.

<div align="center">

<a href="https://apps.apple.com/us/app/bookorbit-the-official-app/id6811807346"><img src="https://toolbox.marketingtools.apple.com/api/badges/download-on-the-app-store/black/en-us?size=250x83" alt="Download BookOrbit on the App Store" width="162" height="54"></a>
<a href="https://play.google.com/store/apps/details?id=app.bookorbit.reader"><img src="client/src/assets/google-play-badge.png" alt="Get BookOrbit on Google Play" width="181" height="54"></a>

</div>

### iPhone

![Ten BookOrbit iPhone screens showing Home, the library, ebook reader themes, Read Along, audiobook playback, a comic page, Constellations, achievements, Year in Review, and book requests](docs/images/ios-app-gallery.webp)

### Android

![Eight BookOrbit Android screens showing Home, the library, ebook reader themes, audiobook playback, Constellations, achievements, reading activity, and book requests](docs/images/android-app-gallery.webp)

### Apple Watch

![Four BookOrbit Apple Watch screens showing Home, the library, the listening list, and audiobook playback](docs/images/apple-watch-showcase.webp)

### On iPhone, iPad and Android

<table>
<tr>
<td width="33%"><b>Read</b><br>Ebooks, PDFs and comics, with your fonts and themes</td>
<td width="33%"><b>Listen</b><br>Audiobooks with chapters, 4x speed, CarPlay and Android Auto</td>
<td width="33%"><b>Read Along</b><br>Follow the highlighted text as it is narrated, or read aloud</td>
</tr>
<tr>
<td><b>Go offline</b><br>Downloads for offline use, with progress synced later</td>
<td><b>Reading help</b><br>Recaps, character reminders and Constellations, with server AI on</td>
<td><b>Notebook</b><br>Highlights, notes, bookmarks, reviews and a reading journal</td>
</tr>
<tr>
<td><b>Activity</b><br>Reading stats, achievements and Year in Review</td>
<td><b>Add books</b><br>Request, scan a barcode or shelf, upload, photograph a page</td>
<td><b>Widgets</b><br>Home Screen widgets for what you read and listen to</td>
</tr>
</table>

**Only on Apple devices:** Apple Watch (watchOS 26 or later) with independent offline audiobook playback, and panel-by-panel comics on iPhone.

<details>
<summary><strong>Every app feature in detail</strong></summary>

- **Read**: Ebooks, PDFs and comics, with your choice of fonts, spacing, margins and themes. Look words up, add your own dictionaries and review the words you save.
- **Listen**: Audiobooks with chapters, an Up Next queue, speeds up to 4x and sleep timers, with lock screen controls and car support through CarPlay on iPhone and Android Auto on Android.
- **Read Along and text to speech**: Follow the highlighted text while the narration plays, or have a voice read any ebook aloud.
- **Go offline**: Download books, comics and audiobooks, and progress catches up when the connection returns.
- **Reading help**: Recaps, reminders of who a character is, and answers that use only the pages you have read, plus Constellations, a map of a story's characters, places and terms. These need AI turned on for the server.
- **Notebook**: Highlights, notes, bookmarks, reviews and a reading journal for every book and across the library.
- **Activity**: Reading activity, achievements and Year in Review, the year's reading as a story to share.
- **Add books**: Request missing ones, scan a barcode or a bookshelf, upload files from the device, and photograph a printed page to open the ebook at the same passage. Approvers can approve requests and pick downloads from the phone.
- **Widgets**: Home Screen widgets for what you are reading and listening to.

- **Apple Watch**: Send audiobooks to the watch for independent offline playback, with progress reconciled later.
- **Comics, panel by panel**: The iPhone app can frame each panel in turn.

</details>

<a id="koreader-plugin"></a>

## 🔄 KOReader Plugin

The BookOrbit plugin for KOReader adds progress sync, two-way annotation sync, and a native catalog browser: navigate, search, and download books from your library without leaving the device.

![BookOrbit KOReader Plugin on unbranded e-readers showing Home, book details, catalog browsing, dashboard customization, series, and navigation](docs/images/koreader-plugin-preview.webp)

1. In BookOrbit, go to **Settings > KOReader**, create credentials if prompted, and click **Download Plugin**.
2. Unzip `bookorbit.koplugin.zip`.
3. Copy `bookorbit.koplugin` to `koreader/plugins/` on the device.
4. Restart KOReader and open a book.
5. Use **Tools > BookOrbit Sync** to connect.

The download is pre-configured with your server URL and credentials, so there is no manual entry on the device. For full setup and sync options, see **[bookorbit.app/koreader-plugin](https://bookorbit.app/koreader-plugin)**.

<a id="features"></a>

## ✨ Features

### Reading Experience & Sync

- **Built-in Web Readers**: Ebooks (EPUB, KEPUB, MOBI, AZW3, AZW, FB2), PDFs and DjVu, comics (CBZ, CBR, CB7), and audiobooks (M4B, MP3, M4A, OPUS, OGG, FLAC), with no plugins required.
- **Native Mobile Apps**: Read, listen, download, and upload offline from apps for [iPhone, iPad, Apple Watch, and Android](#bookorbit-mobile-apps).
- **Four-Way Sync (Kobo + KOReader + Web + Mobile Apps)**: Progress and annotations, including deletions, sync both ways between Kobo, KOReader, the web reader, and the mobile apps.
- **Read-Along Books**: Turn an EPUB and its audiobook into one synchronized read-along with each word highlighted as it is spoken, in step across the web reader, the apps, Kobo, and KOReader. Books without audio can be read aloud by a text-to-speech voice.
- **Spoiler-Free Reading Companion**: The mobile apps recap the story so far, remind you who a character is, and answer questions using only the pages you have read. It runs on OpenAI, Anthropic, Gemini, OpenRouter, or a local Ollama, LM Studio, or vLLM, with a monthly spending cap, and stays off until an admin turns it on.
- **KOReader Plugin**: An on-device catalog browser with search, download, and status and rating management, alongside full progress and annotation sync.
- **Annotations & Highlights**: Highlights from the web reader, the mobile apps, KOReader, and Kobo merge into one searchable hub, filterable by color, style, and source and exportable as Markdown, CSV, or JSON.
- **Hardcover, Readwise & StoryGraph Sync**: Push status, progress, reading dates, and ratings to Hardcover on configurable triggers, status and progress to The StoryGraph, and new highlights and notes to Readwise. Hardcover history can be pulled back to fill blank BookOrbit entries.
- **Statistics, Goals & Achievements**: Reading time, heatmaps, streaks, and library health, plus yearly goals, monthly challenges, 80+ achievements, and a history of every finished read and reread. Reading DNA profiles your reading style from your session history.

### Library Management

- **Multiple Libraries**: Per-library folders, scan rules, and format priorities, built to stay fast with tens of thousands of books.
- **12 Built-in Metadata Providers**: Google Books, Open Library, Amazon, Goodreads, Kobo, Hardcover, Audible, Audnexus, Libro.fm, iTunes, ComicVine for comics, and RanobeDB for light novels, plus 15 ready-made [external providers](docs/METADATA_PROVIDERS.md) such as Douban, FantLab, BnF, and MangaBaka. Edits and covers are written back into EPUB, PDF, CBZ, MOBI, AZW, FB2, and audiobook files.
- **Smart Scopes & Collections**: Curated lists and rule-based saved filters, such as "unread science fiction over 400 pages", that update themselves and can sync to Kobo as collections.
- **Book Requests**: Ask for an ebook, an audiobook, or both, and BookOrbit searches your Torznab and Newznab indexers or Prowlarr, downloads through qBittorrent, Transmission, Deluge, rTorrent, NZBGet, SABnzbd, or TorBox, and files the book into the right library. Other users can request too, with an approval step you control.
- **Editions & Duplicate Merging**: The ebook, audiobook, and translation of a book show once in lists, series, and author pages, each keeping its own files and progress. Duplicates merge into one record with progress, highlights, and notes carried over.

### Platform & Delivery

- **Multi-User & SSO**: Per-user permissions and isolated reading data, with native OIDC support for Authentik, Keycloak, and Authelia.
- **Multilingual Interface**: Available in 25 languages, with community translations on [Crowdin](https://crowdin.com/project/bookorbit). See the [localization guide](docs/LOCALIZATION.md).
- **Content Delivery**: OPDS support for compatible apps, Send-to-Kindle via email, and browser drag-and-drop uploads.
- **Automated Ingestion**: Drop files into the Library Dock folder to review them before they reach a library. Each library can have its own dock that adds metadata and, with auto-file on, names and files the books.
- **Migration from Other Apps**: Coming from Booklore, Grimmory, Audiobookshelf, or Calibre-Web Automated? Bring over book details, reading status, progress, and, where the source has them, bookmarks, highlights, and collections.

<details>
<summary><strong>More features</strong></summary>

**Reading**

- **Read in your own fonts**: Upload fonts, including CJK and variable fonts, and tune paragraph spacing and indents while publisher styling stays intact by default.
- **Comics and manga that read naturally**: Series folders laid out the Kavita or Komga way are recognised on their own, and the last page opens the next issue.
- **Audiobooks with the right chapters**: Fix missing or wrong chapters by pulling them from Audible or the ebook, with cuts that snap to the pauses in the audio.

**Your library**

- **See which volumes you are missing**: Every series shows what you have read, what you own and the gaps in between.
- **Find any book in seconds**: Sort on any field with a second level, filter on anything, open a page for every genre and tag, switch to a sortable table, or press Command-K to search from anywhere.
- **Track what matters to you**: Add your own fields, such as a date, a number, a link or a yes/no, then sort and filter by them; their values are saved into EPUB, PDF and CBZ files.
- **More metadata sources**: The ready-made external providers are AudioSilo, BnF, Databáze knih, Douban, FantLab, J-Novel Club, Kakao, Libris, LubimyCzytac, MangaBaka, Moly, Romance.io, Soundbooth Theater, Yandex Books, and YES24. Cover art is sourced from iTunes, DuckDuckGo, and AudiobookCovers.

**On your devices**

- **Your Kobo store books too**: Books bought from the Kobo store and Kobo Plus titles arrive on the device alongside your BookOrbit library.

**Running the server**

- **Works behind your login proxy**: Kobo, KOReader and OPDS keep syncing when Cloudflare Access, Authelia or another login proxy sits in front of BookOrbit.
- **Automate with API keys**: Give scripts and automations their own keys, limited to read-only access, chosen permissions or chosen libraries.
- **Every long task in view**: The Jobs page shows what is running, waiting or failed, with pause, resume, reorder and cancel, and bulk actions keep going after you close the tab.

</details>

<a id="how-i-actually-use-bookorbit"></a>

## 📖 A Typical Workflow

One read-along EPUB3 per book: listened to on iPhone, carried offline to Apple Watch for runs, read on a Kobo through KOReader, and picked up again on the laptop. One file, one reading position, no reconciling an audiobook against an ebook.

Read the full walkthrough at **[bookorbit.app/my-workflow](https://bookorbit.app/my-workflow)**.

<a id="community-and-support"></a>
<a id="help-and-community"></a>

## 💬 Help and Community

[![Crowdin](https://img.shields.io/badge/Crowdin-translate-2E3340?style=flat-square&logo=crowdin&logoColor=white)](https://crowdin.com/project/bookorbit)
[![Contributing](https://img.shields.io/badge/Contributing-guide-orange?style=flat-square&logo=handshake&logoColor=white)](https://github.com/bookorbit/bookorbit/blob/main/CONTRIBUTING.md)
[![Coverage](https://img.shields.io/codecov/c/github/bookorbit/bookorbit?style=flat-square&flag=server&token=F6TADEFCUV&label=server%20coverage)](https://codecov.io/gh/bookorbit/bookorbit)

<a id="documentation-and-contributing"></a>

### Where to go

| Need                         | Where                                                                                                                                                                                                           |
| :--------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Questions and help**       | [Ask in GitHub Issues](https://github.com/bookorbit/bookorbit/issues/new?template=question.yml) or [browse help requests](https://github.com/bookorbit/bookorbit/issues?q=is%3Aissue%20label%3Asupport)         |
| **Community conversations**  | [Start a conversation](https://github.com/bookorbit/bookorbit/issues/new?template=discussion.yml) or [browse community topics](https://github.com/bookorbit/bookorbit/issues?q=is%3Aissue%20label%3Adiscussion) |
| **Bug reports**              | [GitHub Issues](https://github.com/bookorbit/bookorbit/issues/new?template=bug_report.yml)                                                                                                                      |
| **Feature requests**         | [GitHub Issues](https://github.com/bookorbit/bookorbit/issues/new?template=feature_request.yml)                                                                                                                 |
| **Security vulnerabilities** | Follow the private reporting process in the [Security Policy](.github/SECURITY.md)                                                                                                                              |
| **Documentation**            | [User documentation](https://bookorbit.app/what-is-bookorbit) and [feature guides](docs/README.md)                                                                                                              |
| **Contributing**             | [Contributing guide](CONTRIBUTING.md) and [local development](docs/DEVELOPMENT.md)                                                                                                                              |
| **Translations**             | [Crowdin](https://crowdin.com/project/bookorbit), with the workflow [below](#translations)                                                                                                                      |

Questions are welcome, even if you are unsure whether something is a bug. Share workflows, your setup, or companion apps in community conversations. See the [community guide](docs/COMMUNITY.md) for choosing a category and how topics are handled.

<a id="translations"></a>

## 🌐 Translations

Help translate BookOrbit into your language on [Crowdin](https://crowdin.com/project/bookorbit).

When adding user-facing text in code, add the Vue I18n key only to `client/src/locales/en.json`. Do not edit non-English catalogs in a feature pull request; untranslated keys fall back to English until Crowdin provides a translation. See [docs/LOCALIZATION.md](docs/LOCALIZATION.md) for the complete workflow.

[![Translation progress](https://raw.githubusercontent.com/bookorbit/bookorbit/generated-charts/translation-progress.svg)](https://crowdin.com/project/bookorbit)

<a id="repository-activity"></a>
<a id="growth"></a>
<a id="star-history"></a>

## 📈 Project Activity

[![BookOrbit commit activity over the last 12 months](https://raw.githubusercontent.com/bookorbit/bookorbit/generated-charts/commit-activity.svg)](https://github.com/bookorbit/bookorbit/graphs/commit-activity)

[![BookOrbit GitHub stars over time and container image pulls](https://raw.githubusercontent.com/bookorbit/bookorbit/generated-charts/growth.svg)](https://github.com/bookorbit/bookorbit/stargazers)

<a id="support-bookorbit"></a>

## ❤️ Support BookOrbit

BookOrbit is built and maintained independently: the server and web app, the Kobo and KOReader integrations, and the native apps for iPhone, iPad, Apple Watch, and Android. Support makes that pace sustainable and leaves more room for careful development.

<div align="center">

[![Support on Ko-fi](https://img.shields.io/badge/Ko--fi-Support-FF5E5B?style=for-the-badge&logo=kofi&logoColor=white)](https://ko-fi.com/neonbookorbit)
[![Open Collective](https://img.shields.io/badge/Open%20Collective-Contribute-7FADF2?style=for-the-badge&logo=opencollective&logoColor=white)](https://opencollective.com/bookorbit)
[![Star on GitHub](https://img.shields.io/badge/GitHub-Star-FFC72C?style=for-the-badge&logo=github&logoColor=white)](https://github.com/bookorbit/bookorbit)

<a href="https://apps.apple.com/us/app/bookorbit-the-official-app/id6811807346"><img src="https://toolbox.marketingtools.apple.com/api/badges/download-on-the-app-store/black/en-us?size=250x83" alt="Download BookOrbit on the App Store" width="162" height="54"></a>
<a href="https://play.google.com/store/apps/details?id=app.bookorbit.reader"><img src="client/src/assets/google-play-badge.png" alt="Get BookOrbit on Google Play" width="181" height="54"></a>

</div>

Financial support is entirely optional. Using BookOrbit, recommending it to others, starring the repository, [reporting a bug](https://github.com/bookorbit/bookorbit/issues/new?template=bug_report.yml), or [translating it on Crowdin](https://crowdin.com/project/bookorbit) also makes a meaningful difference.

<a id="managed-hosting"></a>

## ☁️ Managed Hosting

Prefer a hosted instance without managing Docker or servers? [Zenith offers BookOrbit hosting](https://zenith.hosting/host/bookorbit) with a web file browser for uploads, access controls, and resource usage insights.

[![Deploy with Zenith](https://cdn.zenith.hosting/buttons/deploy-with-zenith.svg)](https://zenith.hosting/host/bookorbit)

<a id="a-note-on-the-api"></a>
<a id="api-compatibility"></a>

## 🔌 API Compatibility

> [!IMPORTANT]
> BookOrbit's API evolves alongside its official clients. Backwards compatibility is maintained for released official apps, but the API is not currently a stable public integration surface, and compatibility with third-party clients is not guaranteed. For the most reliable experience, use the official apps, OPDS, Kobo sync, or the KOReader plugin.

<a id="credits"></a>

## 🙏 Credits

Thanks to the Storyteller team for the libraries and models behind BookOrbit's read-aloud generation. [Storyteller credits](docs/READ_ALOUD.md#credits)

<a id="license-and-attribution"></a>

## ⚖️ License and Attribution

Copyright (C) 2025-2026 neon and BookOrbit contributors.

BookOrbit is licensed under the **[GNU Affero General Public License v3.0 only](LICENSE)**.

BookOrbit material whose copyright holders have authorized them is also subject to the **[BookOrbit Additional Terms](ADDITIONAL_TERMS.md)** under sections 7(b), 7(c), 7(d), and 7(e) of the GNU AGPL v3. See the **[Attribution and Legal Notice](NOTICE)** for the required attribution.
