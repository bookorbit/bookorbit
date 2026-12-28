# Read-Aloud EPUB Generation

BookOrbit can combine a plain EPUB with one or more audiobook files and produce an EPUB 3 Media Overlays edition. Generation uses STAlign from `@storyteller/align` with the QuartzNet15x5 CTC model, or the MMS model for languages QuartzNet15x5 does not cover.

It can also keep only the timings. The plain EPUB is then highlighted while its separate audiobook plays, and the two share one position, without a second copy of the narration; see [Read-aloud without a new file](#read-aloud-without-a-new-file).

The API server does not run machine learning work in its own process. It stores and authorizes jobs, validates sources and output, and publishes the generated EPUB. A separate worker performs audio preparation, speech model inference, text alignment, and EPUB generation.

## Supported languages

QuartzNet15x5 models are available for Arabic, Armenian, Catalan, Chinese, English, Faroese, French, German, Icelandic, Italian, Japanese, Kazakh, Maltese, Polish, Portuguese, Russian, and Spanish.

Other languages, such as Dutch, Swedish, Korean and Hindi, use MMS (`mms-300m-1130-forced-aligner`), a single multilingual model. BookOrbit chooses the model from the narration language and names it in the dialog before the job starts. MMS is slower than QuartzNet15x5, most of all on a CPU. Its one-time download is about 600 MB at half precision, the default on a GPU, and 1.2 GB at full precision, which a CPU always uses.

The worker reports in `/health` which models it runs. A worker from before MMS support offers only the QuartzNet15x5 languages; update it to align the others.

## How the worker runs a job

The worker is two kinds of process:

- A small control process answers BookOrbit over HTTP: health, starting a job, status, and cancellation. It runs one job at a time and never runs pipeline code, so it keeps answering while a job works.
- Each job runs in its own child process, which works through the stages in order: preparing audio, downloading the speech model (only the first time a language is used), generating emissions, marking up the EPUB, aligning, and validating the output.

Cancelling a job stops it at the next safe point. If it has not stopped after 30 seconds, the worker kills it. A job whose process exits unexpectedly is reported as crashed, and the worker stays up for the next job.

### Resuming

Each finished stage leaves a marker in the job's folder that records the inputs it used: the source files with their sizes and modification times, the language, the highlighting granularity, the model, and for alignment the chapter decisions. When BookOrbit retries a job, or resubmits it after the worker restarts, every stage whose inputs are unchanged is reused instead of run again. Emissions are also cached per track, so a run interrupted halfway through inference resumes with the tracks it already finished. Changing which chapters are included reruns only the alignment.

A job's folder is removed by BookOrbit when the job is published, cancelled or discarded, and kept for a while after a failure so a retry resumes.

## Docker deployment

Read-aloud generation is opt-in. Add the following values to the deployment `.env`:

```dotenv
COMPOSE_PROFILES=read-aloud
READ_ALOUD_WORKER_URL=http://read-aloud-worker:8787
READ_ALOUD_WORKER_TOKEN=<a-random-secret-of-at-least-16-characters>
READ_ALOUD_WORKER_IMAGE=ghcr.io/bookorbit/bookorbit-read-aloud-worker:latest
```

Generate the shared token with `openssl rand -hex 32`. The worker port is exposed only to the Compose network. The app and worker must use the same token.

To keep the token out of `.env`, set `READ_ALOUD_WORKER_TOKEN_FILE` to the path of a file that holds it, instead of `READ_ALOUD_WORKER_TOKEN`; setting both stops the containers at startup. Compose passes the same path to the app and the worker, and each reads the file when it starts, so the file must be mounted into both containers at that path and be readable by `PUID`. A container that cannot read the file refuses to start. For example, in a Compose override:

```yaml
services:
  app:
    volumes:
      - ./secrets/read-aloud-worker-token:/run/secrets/read-aloud-worker-token:ro
  read-aloud-worker:
    volumes:
      - ./secrets/read-aloud-worker-token:/run/secrets/read-aloud-worker-token:ro
```

```dotenv
READ_ALOUD_WORKER_TOKEN_FILE=/run/secrets/read-aloud-worker-token
```

The file holds only the token; a trailing newline is fine.

Then start or update the deployment normally:

```bash
docker compose up -d --wait
```

The worker image runs on the CPU unless an AMD or Intel GPU is passed in; see [GPU in Docker](#gpu-in-docker). It mounts two folders:

- The book library, read-only, at `/books`.
- `data/app/read-aloud`, at `/data/read-aloud`. This holds job folders (`jobs/`), the speech model cache (`ghost-story/models/`), and temporary files (`tmp/read-aloud-worker/`, emptied when the worker starts). The worker cannot see the rest of BookOrbit's data folder.

The first job for each language downloads its model from Storyteller's model registry: about 190 MB for each QuartzNet15x5 language, or MMS once for every other language. Every file is checked against the registry before the model is used, and an interrupted download resumes on the next job instead of leaving a broken model behind. The worker therefore needs outbound HTTPS access the first time a language is used. Keep `data/app/read-aloud` persistent so the model is downloaded only once.

### Libraries in other folders

The worker reads books from the folders listed in `READ_ALOUD_LIBRARY_ROOTS` (comma-separated, default `/books`) and reports the ones it can read to BookOrbit. A book whose files are outside every readable folder shows that reason before a job starts instead of failing later.

A listed folder the worker cannot read, such as a network mount that is not up yet, is logged and left out. The worker checks it again on later health checks and before each job, so it is picked up once it becomes readable, without a restart.

If BookOrbit has libraries mounted somewhere other than `/books`, give the worker the same mounts at the same paths, read-only, in a Compose override, and list them:

```yaml
services:
  read-aloud-worker:
    volumes:
      - /srv/audiobooks:/audiobooks:ro
```

```dotenv
READ_ALOUD_LIBRARY_ROOTS=/books,/audiobooks
```

## Native worker

Run the worker natively to use an Apple Silicon GPU through MLX, or a native Linux NVIDIA setup. Docker Desktop on macOS runs Linux containers and cannot reach the Mac's GPU.

Prerequisites: Node.js 24 or later, pnpm, and `ffmpeg` with `ffprobe` version 7 or newer on the `PATH` (on macOS, `brew install ffmpeg`). Older releases such as the 5.1 in Debian 12 reject an option STAlign passes to `ffprobe`, and every job then fails while preparing audio.

Install the monorepo dependencies, then build the shared types and the worker:

```bash
pnpm install
pnpm --filter @bookorbit/types build
pnpm --filter @bookorbit/read-aloud-worker build
```

The worker must see book files at the same paths the BookOrbit server uses, and its job folder must be the server's `<APP_DATA_PATH>/read-aloud/jobs` (or translate the paths with a path map, see "Folders mounted at other paths" below):

```bash
READ_ALOUD_WORKER_TOKEN=<shared-token> \
READ_ALOUD_LIBRARY_ROOTS=/path/to/library \
READ_ALOUD_WORK_ROOT=/path/to/app-data/read-aloud/jobs \
pnpm --filter @bookorbit/read-aloud-worker start
```

`READ_ALOUD_LIBRARY_ROOTS` takes a comma-separated list. For a single folder, `READ_ALOUD_LIBRARY_ROOT=/path/to/library` works too; when both are set, `READ_ALOUD_LIBRARY_ROOTS` is used.

Configure the server with:

```dotenv
READ_ALOUD_WORKER_URL=http://127.0.0.1:8787
READ_ALOUD_WORKER_TOKEN=<shared-token>
```

A native worker listens on `127.0.0.1` only. To reach it from another machine or from a container, set `READ_ALOUD_WORKER_HOST=0.0.0.0` (or a specific address) and keep the port off untrusted networks; the token is the only protection. `PORT` changes the port from 8787.

Temporary files go to a `read-aloud-worker` folder inside `READ_ALOUD_TMP_DIR` (by default a `tmp` folder beside the job folder). This includes each job's unpacked working copy of the EPUB, which is removed when the run ends. The worker empties only that folder when it starts, so a shared folder such as `/tmp` is safe to use. When the job folder is a network share, point `READ_ALOUD_TMP_DIR` at a local disk: unpacking and deleting thousands of small files over SMB can leave placeholder files that make the delete fail with `ENOTEMPTY`, and the job then stops at "The ebook text couldn't be prepared for matching". On macOS the speech models are cached in `~/Library/Application Support/ghost-story/models`.

### Folders mounted at other paths

A worker on another machine often reaches the library and the job folder through network shares mounted somewhere else than where the server sees them. macOS cannot create top-level folders such as `/books` without a reboot, so recreating the server's paths there is awkward. `READ_ALOUD_PATH_MAP` translates instead: a comma-separated list of `server-path=local-path` pairs, where the server path is what BookOrbit calls the folder and the local path is where this machine reaches it.

```bash
READ_ALOUD_WORKER_TOKEN=<shared-token> \
READ_ALOUD_PATH_MAP=/books=/path/to/mounts/books,/data/read-aloud=/path/to/mounts/read-aloud \
READ_ALOUD_LIBRARY_ROOTS=/path/to/mounts/books \
READ_ALOUD_WORK_ROOT=/path/to/mounts/read-aloud/jobs \
pnpm --filter @bookorbit/read-aloud-worker start
```

- With a path map, every other path setting (`READ_ALOUD_LIBRARY_ROOTS`, `READ_ALOUD_WORK_ROOT`, `READ_ALOUD_TMP_DIR`) is still a folder on the worker's own machine.
- The paths in each job request are translated before anything is read. The longest matching server path wins, and a path no pair covers is used as written. The usual checks then apply to the translated path: a source must resolve inside a library folder, and the job folder must be `READ_ALOUD_WORK_ROOT` plus the job id.
- The health reply reports the library folders and the job folder under the server's names, so BookOrbit's mount checks and the library placement shown in the dialog work as usual.
- Each server path and each local path may appear only once, and neither may be a filesystem root.

## Hardware acceleration

For local emissions, `READ_ALOUD_CTC_DEVICE` controls where the speech model runs:

| Value    | Runtime                                                                                                                                                          |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `auto`   | MLX on native macOS with Apple Silicon, otherwise CPU                                                                                                            |
| `cpu`    | Everywhere                                                                                                                                                       |
| `mlx`    | Native macOS on Apple Silicon, through Metal                                                                                                                     |
| `cuda`   | Native Linux x64 with CUDA 12 and cuDNN 9 installed; never chosen by auto                                                                                        |
| `webgpu` | Experimental; a native worker with a GPU, or the linux/amd64 Docker image with an AMD or Intel GPU passed in; never chosen by auto, not available on Linux arm64 |

An explicit setting that cannot run on the host stops the worker at startup instead of silently falling back to the CPU. With `cuda` or `webgpu`, the worker also opens a tiny bundled model on that device at startup and refuses to start, with the reason in its log, if ONNX Runtime cannot use it. The Docker image has no CUDA, so `cuda` always stops it there. It has Mesa's Vulkan drivers for AMD and Intel GPUs but not Mesa's CPU driver, so `webgpu` starts only when a GPU is passed in.

Optional tuning values are `READ_ALOUD_CTC_DTYPE=fp16|fp32` and `READ_ALOUD_CTC_BATCH_SIZE=<1-64>`. Leave both unset or `auto` unless you have measured the target system. CPU always runs float32, and Storyteller chooses a batch size of one for CPU and two for a GPU.

### Remote emissions server

Set `READ_ALOUD_CTC_SERVER_URL` to send processed audio to a [Ghost Story](https://www.npmjs.com/package/@storyteller/ghost-story) server for speech model inference. The BookOrbit worker prepares the audio, marks up the EPUB, downloads the emissions and aligns the book. The inference server needs no access to the library or the job folder.

On the inference host, install `ffmpeg` and start the same Ghost Story version listed in `workers/read-aloud/package.json`. For example, on Apple Silicon:

```bash
GHOST_STORY_API_KEY='replace-with-server-key' npx '@storyteller/ghost-story@<worker-version>' serve --device mlx
```

Set these environment variables on the worker. For the bundled Compose deployment, add them to `.env`:

```dotenv
READ_ALOUD_CTC_SERVER_URL=http://gpu-machine:8765
READ_ALOUD_CTC_SERVER_API_KEY=replace-with-server-key
```

The worker sends processed audiobook audio and the bearer key to this host. Use HTTP on a trusted private network or use HTTPS. In Compose, a mounted secret file can replace the inline key. Mount it into the worker at a path readable by `PUID` and set `READ_ALOUD_CTC_SERVER_API_KEY_FILE` to that path. The Ghost Story server requires the key unless a proxy adds it to the requests.

For languages without a QuartzNet15x5 model, the Ghost Story host downloads and runs MMS. Remote mode skips the worker's local model download and device check. Set the inference device and batch size on the Ghost Story host. The worker reports `device: cpu` and `deviceCheck: not_checked` in `/health` in this mode.

If the server is unavailable, the emissions stage fails and the job can be retried. The server can reuse uploads that are still in its cache.

The worker health response reports its version (the release for the Docker image, the package version for a native worker), the configured device, the device in use, whether it was checked at startup, the library folders it can read, and the free space in its data folder.

### GPU in Docker

On linux/amd64, the worker image can run the speech model on an AMD or Intel GPU through WebGPU and Mesa's Vulkan drivers. Pass the host's `/dev/dri` into the worker, add the group that owns the GPU's render node, and set the device. In a Compose override:

```yaml
services:
  read-aloud-worker:
    devices:
      - /dev/dri:/dev/dri
    group_add:
      - "992"
```

```dotenv
READ_ALOUD_CTC_DEVICE=webgpu
```

Replace `992` with the number that `stat -c %g /dev/dri/renderD128` prints on the host. Use the number, not a group name: the names inside the container do not match the host's. With more than one GPU, the render node can be `renderD129` or later.

If the GPU cannot be reached, the worker refuses to start and its log says why; it never runs WebGPU on the CPU. A GPU runs the model in half precision. If the worker log shows Storyteller falling back to the CPU while loading the model, set `READ_ALOUD_CTC_DTYPE=fp32`. Mesa's drivers do not cover NVIDIA GPUs, and the arm64 image has no WebGPU.

## Disk space

Before each run the worker checks the free space in its data folder and fails the job with `insufficient_storage` if there is not enough. A run needs about four times the size of the selected audio, plus seven times the EPUB, plus the speech model's emissions (about 3 KB per second of audio, roughly 115 MB for a 10 hour book), plus a 512 MB margin. Stages already cached in the job folder do not count again. A run [without a new file](#read-aloud-without-a-new-file) needs about twice the audio instead of four times, because its temporary EPUBs leave the narration out. Publishing the result needs one more copy of the output on the library volume, which BookOrbit checks separately.

## Logs

The worker writes one line per event to its standard output, in the form `[event] [phase] key=value - message`, for example:

```text
[read_aloud.worker.stage] [end] jobId=... stage=generating_emissions durationMs=812345 tracks=24 cached=4 device=cpu - stage finished
```

Job, stage, cancellation and startup lines carry the job id and durations; STAlign's own messages appear as `[read_aloud.worker.stalign]` lines. Folder paths in messages are shortened to `<work>`, `<library>`, `<tmp>` and `<home>`. Read them with `docker compose logs read-aloud-worker`. BookOrbit also stores each job's activity (stage starts and finishes, cached stages, the model download, warnings and the failure reason) and shows it with the job.

## Jobs, review and publishing

- Choose **Create Read-Aloud** from a book's menu or its Files tab. The book menu opens the setup dialog in place. When a book cannot qualify right now, the Files tab shows the reason under its toolbar.
- Select up to 50 books and choose **Create read-alouds** to queue them together. A batch uses each book's language and the saved language fallback for missing metadata, plus the saved highlighting setting. The dialog offers a language override and a highlighting choice for the batch. Books that need an EPUB or language choice, already have a read-aloud or an active job, or are missing a required source are skipped with a reason in the batch results.
- Choose what to make: a read-aloud EPUB (the default), or a [read-aloud without a new file](#read-aloud-without-a-new-file). A batch has the same choice.
- The dialog picks the plain EPUB, the audio tracks in the book's own order (change it under "Change order"), and the spoken language. One job takes at most 2,000 audio files. Sentence highlighting is the default; word highlighting is under Advanced and is experimental.
- If the book already has a read-along, the dialog offers to replace it or keep both. Replace is the default when BookOrbit generated the existing one, and Keep both when it was imported, for example from Storyteller. A replacement overwrites the file in place, so reading progress, sessions and highlights tied to it are kept, and it happens only after the new output has been validated. Because the old content is gone for good, replacing needs the Delete books permission, like deleting a file does; without it the new read-along is always added as another file. The permission is checked again when the output is published, and a job whose publisher no longer has it adds a new file instead.
- Jobs run one at a time in the background and survive page navigation. The job card shows the current step, the track or chapter it is on, elapsed time, the place in the queue, and an activity log.
- A finished job shows how many sentences matched, how much of the audio was used and which chapters are not in the narration. Its chapter table stays available under Details after the work folder is removed.
- The person who started a job, and superusers, can cancel, discard, publish, retry or re-sync it. Others with access to the book see that it is running. A job can no longer be cancelled once its output is being added to the book, including after a restart interrupted that step.
- A job whose server stops under it is picked up again when the server is back, and if the worker is still running it, the server takes that run back rather than starting another. After 4 such interruptions the job fails instead, keeping its work for Retry.
- Before anything reaches the library, the server checks that the output contains a playable media overlay and reads the alignment report.
- Matching is judged on the text the narration covers, from the first chapter that clearly matched to the last. Unmatched front and back matter beyond those, such as the copyright page, contents, acknowledgments or a sample of another book, is listed as "not in the narration" and does not count against the result.
- Output with a lot of unmatched story text, or audio tracks that could not be aligned, waits for review. The review lists every chapter with its status and match rate. Chapters can be included or excluded and the alignment re-run, which reuses the earlier work and takes minutes rather than hours. The output can also be added as it is, or discarded. Unreviewed output gets a reminder after 7 days and is discarded after 14.
- A failed job keeps its work for 7 days, so Retry resumes where it stopped. "Start over" begins a new job with the same choices.
- The requester is notified when a read-along is ready, needs review, or fails, through the Read-aloud generation notification category.

Publishing copies the output into the book's folder as `<book>.readaloud.epub` (with a number added if that name is taken), staged next to its destination and renamed into place. The admin upload size limit does not apply; `READ_ALOUD_MAX_OUTPUT_BYTES` (default 20 GB) is the only cap. BookOrbit checks the library volume has room for the file first.

Just before that copy, if the book has an audiobook cover, BookOrbit writes it into the generated EPUB as its square audiobook cover, the way Storyteller does (see [READ_ALOUD_AUDIO_COVER.md](READ_ALOUD_AUDIO_COVER.md)). The EPUB is rewritten in the job folder, which needs one more copy of the output there while it runs. A book with no audiobook cover, an unusable image or a full disk leaves the EPUB as the worker made it, the job still publishes, and the job's activity log says so.

The source EPUB and audiobook are not modified.

## Read-aloud without a new file

A book with a plain EPUB and an audiobook can be read along without gaining a file. Choose **Read-aloud without a new file** in the dialog. The job runs the same steps as a read-aloud, then saves where each sentence, or each word, is spoken in the database (tens of kilobytes for a novel) instead of publishing an EPUB. The temporary EPUB the aligner writes has no narration in it and is removed with the job folder.

- With the EPUB open in the web reader, **Listen** plays the audiobook in BookOrbit's own player. The page highlights what is spoken and turns along. Opening the EPUB while its audiobook already plays follows it at once, and closing the reader leaves the audiobook playing.
- Pages can be turned by hand while the voice plays. The page then stays where it is, and **Back to the voice** returns to the sentence being read. Turning a page while the audiobook is paused moves the audiobook along instead.
- Listening starts from the sentence it stopped at when that is on the page, and otherwise from the top of the page.
- Listening moves the place in the EPUB, and reading moves the place in the audiobook, to the sentence. Web reader, Kobo and KOReader positions take part as they do with a read-aloud EPUB.
- There is one set of timings for each EPUB, shared by everyone who can open the book. Each reader keeps their own position and can turn syncing off for the book.
- Nothing is written to the library, so it also works in a read-only library and in one that does not accept EPUB files. Libraries that keep one file per book cannot use it, as they cannot hold both files.
- An audiobook split into several files works the same as a single file.
- Generating a read-aloud EPUB saves the same timings. If that EPUB is deleted later, the plain EPUB and the audiobook stay in sync.
- When BookOrbit writes metadata into the EPUB or the audio, the timings stay valid. When the audio changes in any other way, a track goes missing or the EPUB's text changes, syncing stops, positions stay where they are, and the book page says to set it up again.
- The highlighting needs a connection to the server. An EPUB with narration of its own plays that narration instead.

A worker from before this option still completes these jobs, with the disk space of a read-aloud run. A worker too old to report where its tracks came from fails them with a message to update it.

## Credits

Thanks to the Storyteller team for the libraries and models behind BookOrbit's EPUB 3 read-alongs. The worker uses `@storyteller/align` to align ebook text with audiobook narration and build the EPUB. It uses `@storyteller/ghost-story` to load the QuartzNet15x5 and MMS alignment models from Storyteller's model registry. [Storyteller project](https://gitlab.com/storyteller-platform/storyteller)
