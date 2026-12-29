# Storage requirements

Keep application data, PostgreSQL, Book Dock, download and import folders, and writable libraries on local storage. Writable paths require dependable atomic renames, locking, and filesystem consistency. Writable network storage, FUSE, cloud mounts, and distributed filesystems are unsupported.

## Read-only network libraries

1. Mount the SMB/CIFS or NFS share read-only on the host. Use a read-only mount wherever BookOrbit or its download clients can reach the same collection.
2. For Docker, also make the library bind mount read-only. If `BOOKS_HOST_PATH` in `.env` points to the share, replace the existing `/books` entry under `services.app.volumes` in `docker-compose.yml` with this entry:

   ```yaml
   - ${BOOKS_HOST_PATH:-./books}:/books:ro
   ```

3. In the library's **File updates** settings, enable **Read-only library**.

## Scanning and file updates

Use scheduled scans to discover new or changed files. **Watch folders** uses polling for read-only libraries. On large shares, scheduled scans avoid the ongoing cost of polling.

Metadata and cover edits in a read-only library stay in BookOrbit. Deleting a book removes its records and cached covers. The source files stay on the share, so a later scan can rediscover them.

On writable libraries, manual **Write & Rename** remains available when automatic file updates are disabled. The **Read-only library** setting blocks manual writes and renames as well.

## What to back up

Back up the PostgreSQL database and the application data folder together: `data/app` on the host, `/data` in the Docker image. Keep the `.env` file with its encryption keys as well.

The data folder has a `secrets` folder with keys that are nowhere else, such as those of [notification channels](NOTIFICATION_CHANNELS.md#keys-and-backups). Its files can only be read by the user BookOrbit runs as, so run the backup as that user or as root.
