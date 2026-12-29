# Notification channels

Notification channels send what happens in BookOrbit to a webhook, ntfy, Discord, Pushover, Telegram, email, Apprise, or a browser. They arrive with the first release after v3.14.0.

This page is for people who run a server or write a program that receives webhooks. Setting up each service and choosing what is sent is described in the [user documentation](https://bookorbit.app/notifications/overview/).

- [Before the first channel](#before-the-first-channel)
- [Webhooks](#webhooks)
- [New books](#new-books)
- [Keys and backups](#keys-and-backups)
- [Network](#network)
- [Retries and pausing](#retries-and-pausing)
- [Several servers](#several-servers)
- [Adding a service](#adding-a-service)

## Before the first channel

Channels need no setup on the server. Two settings are worth a look:

| Variable                           | Needed | What it does                                                                                                                  |
| ---------------------------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `APP_URL`                          | Yes    | The address people open BookOrbit at. Links in messages start with it, and alerts in a browser need it to be `https`          |
| `NOTIFICATION_ENCRYPTION_KEY`      | No     | Encrypts the addresses and tokens of channels: 64 hex characters, from `openssl rand -hex 32`. Without it, a key file is made |
| `NOTIFICATION_ENCRYPTION_KEY_FILE` | No     | Docker image only: the path of a mounted file that holds the key                                                              |

When `APP_URL` is `localhost` or another address of the machine itself, messages go out without a link, because it would lead nowhere on a phone. A path in `APP_URL` is kept.

Shared channels need the **App settings** permission (`manage_app_settings`). Personal channels need **Notifications** (`notification_access`). API keys cannot read or change channels. Creating, changing, deleting, opening and closing a shared channel is written to the audit log, without secrets.

A server can have 50 shared channels, and each person 20 of their own.

## Webhooks

A webhook channel sends one `POST` with JSON for each event. Webhooks are never grouped.

```http
POST /hooks/bookorbit HTTP/1.1
Host: automation.example.com
Content-Type: application/json
User-Agent: BookOrbit
webhook-id: 6f0b7c1e-6c1d-4a53-9a39-0d6d1f1c2b7a
webhook-timestamp: 1798380132
webhook-signature: v1,xwaiTfls4AW+5sXUbC8hSwgGG75tyU9oxmU7Cqv1P0M=

{
  "type": "book_request.submitted",
  "timestamp": "2026-12-27T14:02:11Z",
  "data": {
    "request": { "id": 214, "status": "pending", "formats": ["ebook"] },
    "book": { "title": "The Moonstone", "author": "Wilkie Collins" },
    "requestedBy": "Maya Ortiz",
    "url": "https://books.example.com/requests/214?tab=all"
  }
}
```

The body is sent on one line, without spaces between its parts. It is only spread out here to be easier to read.

| Part                | Meaning                                                                                             |
| ------------------- | --------------------------------------------------------------------------------------------------- |
| `type`              | What happened. See [Types and fields](#types-and-fields)                                            |
| `timestamp`         | When it happened, in UTC. For `books.added`, when the message was made. See [New books](#new-books) |
| `data`              | The details. Every event has `url`, which is `null` when the server does not know its own address   |
| `webhook-id`        | The message. It stays the same when the message is tried again                                      |
| `webhook-timestamp` | When this try was sent, in seconds since 1970                                                       |
| `webhook-signature` | Proves that the body came from this server and was not changed                                      |

### Stability

Types and fields are a public contract. New types and new fields may be added. None is renamed or taken away. A receiver should therefore ignore a type or a field it does not know.

### Types and fields

`data` also has `url` for every type. A field that does not apply is left out; one that BookOrbit has no value for can be `null`, such as the author of a book.

**Book requests**

| `type`                       | When                                                 | Fields                                     |
| ---------------------------- | ---------------------------------------------------- | ------------------------------------------ |
| `book_request.submitted`     | Somebody asked for a book, and it waits for approval | `request`, `book`, `requestedBy`           |
| `book_request.auto_approved` | Somebody asked for a book and needs no approval      | `request`, `book`, `requestedBy`           |
| `book_request.approved`      | A request was approved                               | `request`, `book`, `requestedBy`           |
| `book_request.rejected`      | A request was rejected                               | `request`, `book`, `requestedBy`, `note`   |
| `book_request.available`     | The book is in the library                           | `request`, `book`, `requestedBy`           |
| `book_request.needs_release` | A release has to be picked by hand                   | `request`, `book`, `requestedBy`           |
| `book_request.needs_review`  | The downloaded file has to be checked                | `request`, `book`, `requestedBy`, `reason` |
| `book_request.failed`        | The request failed                                   | `request`, `book`, `requestedBy`, `reason` |

**Library**

| `type`                                    | When                                         | Fields                                                                 |
| ----------------------------------------- | -------------------------------------------- | ---------------------------------------------------------------------- |
| `books.added`                             | New books are in a library                   | `library`, `count`, `books`                                            |
| `scan.completed`                          | A scan found changes, or was started by hand | `library`, and `added`, `updated`, `missing`, or `added` and `removed` |
| `scan.failed`                             | A scan failed                                | `library`                                                              |
| `books.unavailable`                       | Files of books are gone                      | `library`, `count`                                                     |
| `books.restored`                          | Files of books are back                      | `library`, `count`                                                     |
| `metadata_fetch.completed`                | Metadata was fetched                         | `done`, `total`, `failed`                                              |
| `metadata_fetch.completed_with_errors`    | The same, and some books failed              | `done`, `total`, `failed`                                              |
| `author_enrichment.completed`             | Details of authors were fetched              | `done`, `total`, `failed`                                              |
| `author_enrichment.completed_with_errors` | The same, and some authors failed            | `done`, `total`, `failed`                                              |
| `book_dock.finalized`                     | Files from a Library Dock were filed         | `succeeded`, `failed`, or `library`, `filed`, `held`                   |
| `book_dock.finalized_with_errors`         | The same, and some files failed              | `succeeded`, `failed`, or `library`, `filed`, `held`                   |
| `book_dock.digest`                        | A dock filed several files by itself         | `library`, `filed`, `held`                                             |
| `book_dock.digest_needs_review`           | The same, and some files wait for a decision | `library`, `filed`, `held`                                             |

**Files and bulk actions**

| `type`                                                                                            | When                                          | Fields                                            |
| ------------------------------------------------------------------------------------------------- | --------------------------------------------- | ------------------------------------------------- |
| `bulk_rename.completed`, `bulk_rename.completed_with_errors`                                      | The files of many books were renamed          | `succeeded`, `failed`                             |
| `books_moved.completed`, `books_moved.completed_with_errors`                                      | Books were moved to another library           | `succeeded`, `failed`, `library`                  |
| `file_write_back.completed`, `file_write_back.failed`                                             | Metadata was written into the files of a book | `bookId`                                          |
| `file_rename.completed`, `file_rename.failed`                                                     | The files of one book were renamed            | `bookId`                                          |
| `bulk_run.completed`, `bulk_run.completed_with_errors`, `bulk_run.failed`, `bulk_run.interrupted` | A bulk action ended                           | `kind`, `total`, `succeeded`, `failed`, `skipped` |

**Read-aloud, story guides and the rest**

| `type`                                                             | When                                    | Fields                                              |
| ------------------------------------------------------------------ | --------------------------------------- | --------------------------------------------------- |
| `read_aloud.ready`, `read_aloud.needs_review`, `read_aloud.failed` | Making a read-aloud ended               | `book`                                              |
| `read_aloud.review_expiring`                                       | A read-aloud still waits for its review | `book`                                              |
| `story_guide.ready`, `story_guide.failed`                          | Making a story guide ended              | `book`                                              |
| `story_guides.imported`, `story_guides.imported_needs_review`      | Story guides were imported from files   | `total`, `attached`, `choose`, `waiting`, `refused` |
| `email.sent`, `email.failed`                                       | Sending a book by email ended           | None. The address is never sent                     |
| `migration.completed`, `migration.failed`                          | A migration ended                       | `matched`, `unresolved` when it completed           |
| `achievement.unlocked`                                             | Personal channels only                  | `key`, `name`                                       |
| `test`                                                             | **Send a test** was pressed             | None                                                |

**What the fields hold**

| Field         | Value                                                                                                                                                                                                                      |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `request`     | `id`, `status` and `formats`, a list of `ebook` and `audiobook`. The status is `pending`, `approved`, `rejected`, `cancelled`, `searching`, `grabbed`, `downloading`, `importing`, `needs_review`, `available` or `failed` |
| `book`        | `title` and `author` for a request, `id` and `title` for a read-aloud or a story guide                                                                                                                                     |
| `books`       | At most five books, each with `id`, `title` and `author`. `count` is the full number                                                                                                                                       |
| `library`     | `id` and `name`. `null` when files belong to no library                                                                                                                                                                    |
| `requestedBy` | The name of the person who asked                                                                                                                                                                                           |
| `note`        | What the person who rejected the request wrote                                                                                                                                                                             |
| `reason`      | A short code, such as `below_threshold`. Codes may be added                                                                                                                                                                |
| `kind`        | `book-refresh-metadata`, `book-re-extract-cover`, `book-embed-audio-cover`, `author-refresh-metadata`, `book-move`, `book-read-aloud`, `book-story-guide` or `book-reset-sort-title`. Kinds may be added                   |

A message never holds a file path, an error text or an email address. With **Hide book details**, `title`, `author`, `books`, `requestedBy` and `note` are left out as well. The `id` of a book, the library, the numbers and `url` stay.

In a personal webhook, `requestedBy` is only there for people who manage requests, and `books.added` has neither `count` nor `books` for somebody with content restrictions.

### Check the signature

Signatures follow [Standard Webhooks](https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md), so its ready-made [libraries](https://www.standardwebhooks.com/) work. The signing secret starts with `whsec_`, and the key is what follows it, decoded from base64. The signature is an HMAC with SHA-256 over the id, the timestamp and the body, joined with dots.

Three things matter:

- Use the body exactly as it arrived. Parsing it and writing it again changes it.
- Refuse a timestamp that is more than a few minutes off, so that nobody can send an old message again.
- Compare in constant time.

Node.js, without a library:

```js
import { createHmac, timingSafeEqual } from "node:crypto";

const TOLERANCE_SECONDS = 5 * 60;

/** `rawBody` is the body as it arrived, before it was parsed. */
export function isFromBookOrbit(secret, headers, rawBody) {
  const id = headers["webhook-id"];
  const timestamp = headers["webhook-timestamp"];
  const signatures = headers["webhook-signature"];
  if (!id || !timestamp || !signatures) return false;

  const age = Math.abs(Date.now() / 1000 - Number(timestamp));
  if (!(age <= TOLERANCE_SECONDS)) return false;

  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const expected = createHmac("sha256", key)
    .update(`${id}.${timestamp}.${rawBody}`)
    .digest();
  return signatures.split(" ").some((signature) => {
    const [version, value = ""] = signature.split(",");
    const given = Buffer.from(value, "base64");
    return (
      version === "v1" &&
      given.length === expected.length &&
      timingSafeEqual(given, expected)
    );
  });
}
```

Python, without a library:

```python
import base64, hashlib, hmac, time


def is_from_bookorbit(secret, headers, raw_body):
    """headers: names in lower case. raw_body: the bytes as they arrived."""
    try:
        message_id = headers["webhook-id"]
        timestamp = headers["webhook-timestamp"]
        signatures = headers["webhook-signature"].split(" ")
        if abs(time.time() - int(timestamp)) > 5 * 60:
            return False
    except (KeyError, ValueError):
        return False

    key = base64.b64decode(secret.removeprefix("whsec_"))
    signed = f"{message_id}.{timestamp}.".encode() + raw_body
    expected = "v1," + base64.b64encode(hmac.new(key, signed, hashlib.sha256).digest()).decode()
    return any(hmac.compare_digest(expected.encode(), given.encode()) for given in signatures)
```

To try a receiver of your own without BookOrbit: with the secret `whsec_ZXhhbXBsZS1zZWNyZXQtb25seS1mb3ItdGhlLWRvY3M=`, the signature in the example at the top is right for this body. Its timestamp is old, so leave that check out for the moment.

```text
{"type":"book_request.submitted","timestamp":"2026-12-27T14:02:11Z","data":{"request":{"id":214,"status":"pending","formats":["ebook"]},"book":{"title":"The Moonstone","author":"Wilkie Collins"},"requestedBy":"Maya Ortiz","url":"https://books.example.com/requests/214?tab=all"}}
```

The secret is made in the browser when the channel is set up and is not shown again after saving. To change it, select **Replace** beside the saved secret, then **Make a new secret**. The new one counts as soon as the channel is saved. There is no time in which both count, so change the receiver right after saving.

### A small receiver

This one uses the function above from `verify.mjs`. It answers first-time and repeated messages alike, and acts only on the first.

```js
import { createServer } from "node:http";
import { isFromBookOrbit } from "./verify.mjs";

const SECRET = process.env.BOOKORBIT_WEBHOOK_SECRET;
const seen = new Set();

createServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const rawBody = Buffer.concat(chunks).toString("utf8");

  if (!isFromBookOrbit(SECRET, request.headers, rawBody))
    return response.writeHead(401).end();

  const id = request.headers["webhook-id"];
  if (!seen.has(id)) {
    seen.add(id);
    const { type, data } = JSON.parse(rawBody);
    console.log(type, data.book?.title ?? "", data.url ?? "");
  }
  response.writeHead(204).end();
}).listen(9099);
```

### The same message twice

A message can arrive more than once: when the answer of the receiver got lost, or when BookOrbit stopped between sending a message and noting that it was sent. Both times it has the same `webhook-id`, so keep the ids of the last two days and skip one that is already there.

**Resend** in the delivery log makes a new message with an id and a `timestamp` of its own.

Messages of one channel are sent in order, one after the other.

### What to answer

Answer with any `2xx` status within 10 seconds. Do slow work afterwards: while BookOrbit waits, the next messages of this channel wait too. The text of the answer is not read into the log.

| Answer                                                                       | What BookOrbit does                                                                      |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `2xx`                                                                        | The message is delivered                                                                 |
| `429`                                                                        | Waits as long as `Retry-After` says, up to an hour, or one minute without it             |
| `410`                                                                        | Pauses the channel at once                                                               |
| `401`, `403`, `404`, `405`, `408`, `425`, `3xx`, `5xx`, or no answer in time | [Tries again](#retries-and-pausing) for a day. A redirect is not followed                |
| `400`, `413`, `422` and other `4xx`                                          | Gives this message up and goes on with the next. After five in a row, the channel pauses |

### Own headers

A webhook can carry up to 10 headers of its own, for example `Authorization` for a receiver behind a login. A name can have 100 characters, a value 2,000. Values are stored encrypted and are not shown again after saving.

`Host`, `Content-Type`, `Content-Length`, `Transfer-Encoding`, `Connection`, `Keep-Alive`, `Expect`, `Upgrade` and everything that starts with `webhook-` cannot be set. `User-Agent` can.

When the address of a webhook is changed, its secret and the values of its headers have to be entered again. What was saved for one address is never sent to another.

### Own text

Some services take only their own kind of JSON. For these, a webhook can send a text of its own in place of the body above. Under **What it receives**, choose **My own**. The form starts with an example, says what is wrong with a text, and shows how a sample message looks in it.

| Variable                               | Value                                                                                                                                                 |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `{{title}}`                            | The first line of the message, such as "Maya Ortiz asked for a book"                                                                                  |
| `{{message}}`                          | The rest of the message. It can have several lines, joined with `\n`. For several new books, their titles are here                                    |
| `{{type}}`                             | The type, such as `book_request.submitted`                                                                                                            |
| `{{book.title}}`, `{{book.author}}`    | The book of a request, or the new book when there is only one. A read-aloud and a story guide have a title and no author. Empty for several new books |
| `{{request.id}}`, `{{request.status}}` | The request                                                                                                                                           |
| `{{user.name}}`                        | The person who asked. Empty in a personal webhook of somebody who does not manage requests                                                            |
| `{{url}}`                              | The link                                                                                                                                              |

A variable that an event has no value for is empty. A test only fills in `{{title}}`, `{{message}}`, `{{type}}` and `{{url}}`. Variables may be added. None is renamed or taken away.

These rules hold for the text:

- It is JSON with at most 8,192 characters, and every variable in it stands between quotation marks. There are no conditions and no loops. A text with a mistake or an unknown variable cannot be saved.
- Filled in, it can have 64 KB. BookOrbit does not send a larger one, and the delivery log says **Not sent**. This does not count towards a pause of the channel.
- Values are escaped for JSON, so a title with quotes in it is safe. For the service that reads the text, they are not changed.
- **Do not put a password or a key in it.** The text is not stored encrypted, the form shows it again, and it stays when the address is changed. Use a [header](#own-headers) for a key.

The signature covers the text that is sent. `webhook-id` and the other headers are the same.

#### Slack

The [user documentation](https://bookorbit.app/notifications/services/#slack-and-others-with-a-format-of-their-own) has a short text for a Slack incoming webhook. Slack reads some signs in it as commands: `<!channel>` calls everybody in the channel, and `<address|words>` is a link that hides its address. A request can have any title, so a title can hold these signs too. This text shows everything as it is written:

```json
{
  "text": "News from BookOrbit",
  "blocks": [
    {
      "type": "section",
      "text": {
        "type": "plain_text",
        "text": "{{title}}\n{{message}}\n{{url}}"
      }
    }
  ]
}
```

Slack shows the first `text` in alerts on a phone, and the block in the channel.

## New books

**New books added**, which is `books.added` in a webhook, stands for all books that came into one library in a row. The message is made:

- a minute after the last book, or after ten minutes when more keep coming,
- after a scan of the library, a minute after the scan has ended.

While a scan runs, nothing is said about new books in its library. If a scan hangs, for example on a network share that does not answer, the message waits until the scan ends or the server stops.

Until then, the books are only kept in memory. A server that is stopped queues the message first, and gives up after a few seconds when the database does not answer. A server that crashes loses the message. The books themselves are in the library either way. If the database cannot be read when the message is due, BookOrbit tries once more after a minute.

## Keys and backups

Addresses, tokens and signing secrets of channels are stored encrypted in the database. The keys are not in the database. They are small files in the application data folder, `/data` in the Docker image:

| File                                                | What it is for                                                                        | Made                                 |
| --------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------ |
| `<APP_DATA_PATH>/secrets/notification-channels.key` | Encrypts the settings of channels. Not used when `NOTIFICATION_ENCRYPTION_KEY` is set | When the first channel is saved      |
| `<APP_DATA_PATH>/secrets/web-push.key`              | Signs alerts to browsers. There is no variable for it                                 | When a browser first asks for alerts |

**Back up the `secrets` folder together with the database.** Only the owner of the files can read them, so the backup has to run as that user or as root. Keep `NOTIFICATION_ENCRYPTION_KEY` in the same safe place as the other keys if it is set.

| After a restore                                                                 | What happens                                                                    | What to do                                                                                                                    |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `notification-channels.key` is missing                                          | Messages wait and are tried again for a day. Then the channels pause            | Put the file back before a channel is saved. Saving one makes a new key, and every other channel then has to be entered again |
| Another key is there, or `NOTIFICATION_ENCRYPTION_KEY` was changed or set later | Channels pause with "The saved secret cannot be read any more. Enter it again." | Bring the old key back, or enter addresses and tokens again                                                                   |
| The key file is damaged                                                         | Channels cannot be saved, and messages wait                                     | Put it back from a backup, or delete it and enter the secrets again                                                           |
| `NOTIFICATION_ENCRYPTION_KEY` is not 64 hex characters                          | Channels cannot be saved or used, and the log has a warning                     | Correct it and restart                                                                                                        |
| `web-push.key` is missing                                                       | Alerts to browsers stop. A new key is made when a browser asks for it           | Nothing. Each browser starts again once BookOrbit is opened in it                                                             |

A copy of the database that runs somewhere else, such as a test server with the same key, sends messages too. Switch its channels off first.

## Network

BookOrbit only makes calls outwards. Nothing has to reach the server from outside for channels to work, not even for Telegram.

| Channel                | Host                                                                                                                                                                               |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Webhook, ntfy, Apprise | The address entered, such as `ntfy.sh`                                                                                                                                             |
| Discord                | `discord.com`, or the host in the webhook address                                                                                                                                  |
| Pushover               | `api.pushover.net`                                                                                                                                                                 |
| Telegram               | `api.telegram.org`                                                                                                                                                                 |
| Email                  | The mail server set up under **Settings > Email**                                                                                                                                  |
| Alerts in a browser    | The push service of that browser: `fcm.googleapis.com` for Chrome, `updates.push.services.mozilla.com` for Firefox, `*.push.apple.com` for Safari, `*.notify.windows.com` for Edge |

The browser chooses its push service, and its maker can change the host. Message, title and link are encrypted for that one browser before they are sent there, so the push service cannot read them.

Requests time out after 10 seconds, 20 with a picture, and 30 for email and Apprise. Redirects are not followed, so enter the final address.

### Addresses in the home network

People with **App settings** can enter a private address, such as `192.168.1.20`, for shared channels and for their own. For everybody else, a private address is refused: when the channel is saved, and again before each message. Link-local addresses and the metadata addresses of cloud providers are refused for everybody.

To let readers use an ntfy or Apprise server in the home network, add it as a shared channel and open it to readers. They use it without seeing its address or token.

`localhost` inside a container is the container itself. To reach another container, use its service name, such as `http://ntfy:80`.

## Retries and pausing

Retries belong to the channel, not to the message. The oldest message is tried again, and newer ones wait behind it, so the order is kept.

After the first failure, the next tries come after 30 seconds, 3 minutes, 15 minutes and 45 minutes, and then 2, 5, 11, 18 and 24 hours after that first failure. When the last one fails too, the channel is paused and a notice shows up under the bell: for the owner of a personal channel, or for everybody with **App settings** when it is shared.

A channel is paused at once when trying again cannot help, for example when a Discord webhook was deleted, a bot was blocked, or the monthly limit of Pushover is used up. Five messages in a row that a service does not accept pause it too.

A paused channel starts again when its settings are corrected and saved, or when a test with the saved settings arrives. Messages that waited are marked as failed. They are not sent by themselves; an admin can send each again from the delivery log of the shared channels.

At most 1,000 messages wait for one channel. Beyond that, the oldest are left out, and the channel says how many.

The delivery log keeps the facts of a message for 30 days: the event, the names, the numbers, and the answer as a code. It never keeps the text of an answer or an address.

## Several servers

Several BookOrbit servers can share one database. Each channel is served by one of them at a time, so a message goes out once. For this to work:

- All servers need the same key: the same `secrets` folder, or the same `NOTIFICATION_ENCRYPTION_KEY`. Alerts in browsers need the same `web-push.key`.
- Their clocks have to agree. When they differ by more than a minute, a message can be sent twice.

## Adding a service

A service is an adapter on the server and a form in the web client.

1. Add the name to `CHANNEL_SERVICES`, and the types of its settings, in `packages/types/src/notification-channel.ts`. Everything still compiles without the other steps, but the service is not offered before it has an adapter and a form.
2. Write the adapter in `server/src/modules/notification/channels/adapters/`. The interface with its comments is in `channel-adapter.ts`, and `pushover.adapter.ts` is a short example. Every call goes through `channel-http.ts`, which checks addresses, sets timeouts and keeps secrets out of the log.
3. Register it in `channel-adapter.registry.ts`, and add its fields to `dto/channel-parts.dto.ts`.
4. Add the definition and the form in `client/src/features/notification-channels/services/`, list it in `index.ts` there, and add its texts under `notificationChannels.services` in `client/src/locales/en.json`.
5. Test the adapter against `testing/receiver.ts`, which answers in place of the service. `pnpm e2e:run -- notification-channel-services` runs all of them.

A new type of notification needs a place in `CHANNEL_REACH` and in `WEBHOOK_CONTRACT`, in the same types file, and words in `notification-channel-message.ts`. Never put a path, an address or an error text into the facts it sends.
