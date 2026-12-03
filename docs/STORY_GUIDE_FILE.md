# The `.storyguide` file

A `.storyguide` file holds one story guide: the people, places and terms of a book, what is known about them at each point, how they are tied to each other, and a summary of each chapter. BookOrbit writes these files on export and reads them on import. The format is open, so other apps can read and write them too.

A file never contains text of the book. It holds names, chapter titles, the sentences an AI model wrote, and numbers that mark places in the book. With the same book at hand, those numbers lead to the exact words.

- [JSON Schema](story-guide-file.schema.json)
- [Test vectors](../server/src/modules/story-guides/test-fixtures/print-vectors.json) for folding, hashes and packing
- [An example file](../server/src/modules/story-guides/test-fixtures/a-study-in-scarlet-v1.storyguide) for A Study in Scarlet, whose [EPUB](../server/src/modules/story-guides/test-fixtures/a-study-in-scarlet.epub) is beside it. Its sentences are made up.

## The container

The file is gzipped UTF-8 JSON, one object. The name ends in `.storyguide`. Plain JSON, without gzip, is a valid file too, since some browsers unpack a download.

```jsonc
{
  "format": "bookorbit-story-guide",
  "version": 1,
  "minReader": 1,
  "exportedOn": "2026-12-02",
  "app": { "name": "bookorbit", "version": "3.13.0" },
  "book": {
    "title": "A Study in Scarlet",
    "authors": ["Arthur Conan Doyle"],
    "isbns": ["9780140439083"],
    "series": { "name": "Sherlock Holmes", "index": "1" },
    "language": "en",
    "words": 43288,
    "letters": 201844,
  },
  "guide": {
    "pipeline": "x1.te1.na2.me2.re2.ti2.li1.pr4.su1.as2",
    "builtOn": "2026-11-15",
    "models": { "careful": "claude-opus-5-5", "fast": "claude-haiku-5-5" },
    "coverage": 1,
    "entities": [],
    "ties": [],
    "summaries": [],
  },
  "text": {
    "fold": 1,
    "sketch": "base64",
    "marks": "base64",
    "spots": "base64",
    "chapters": [
      { "title": "CHAPTER I. MR. SHERLOCK HOLMES.", "from": 1266, "to": 13136 },
    ],
  },
  "fixes": [],
}
```

Dates are days without a time. `words` counts the story alone, `letters` everything in the book, and `coverage` is the share of the story that the guide covers.

## Versions

- A field may be added at any time. Ignore fields you do not know.
- `version` goes up when the meaning of something changes. `minReader` is the oldest reader that still understands the file. If it is higher than what you support, refuse the file.
- `text.fold` is the version of folding and hashing, described below. It is versioned on its own.
- Every version of BookOrbit reads every file written before it.

Show an entity kind you do not know as a term, and a tie type you do not know by its `label`.

## The guide

Every place in the book is the number of a **spot**: its index in `text.spots`, counted from 0. Spots are in reading order, so a higher number is never earlier in the book.

**Entities** have a `key`, unique in the file, a `name` and a `kind`: `character`, `place`, `group`, `event`, `object` or `idea`.

- `names` are all names of the entity, each with the spot `at` where the book first uses it. Do not show a name before its spot.
- `lines` say who or what it is, each from its spot `through` on. Show the last line whose spot has been passed, and nothing before the first one.
- `profiles` are longer versions of the same, only for some entities.
- `joins` are entries that turn out to be this entity. Before its spot `at`, a join is an entry of its own, with its own `key`, `name`, `names`, `lines` and `profiles`. From there on it is part of the entity.

**Ties** read as "`a` `label` `b`". `a` and `b` are keys of entities or joins, and `key` is `a|type|b`. `quotes` are the spots of the first few passages that state the tie, in reading order, and `count` is how many there are. Show a tie from its first quote on.

**Summaries** say what happens in one chapter, or in one part of a long chapter. Each is safe to show once its spot `through` has been passed.

## Places in the book

### Folding

Places are counted in **letters**, so that line breaks, quotation marks, accents and hyphens make no difference. To fold a book:

1. Take every document of the reading order, in order, those marked `linear="no"` included.
2. Take the text nodes of its body in document order, without those inside `script` and `style`.
3. Go through the Unicode code points. Skip every one that is neither a letter nor a number (categories L and N).
4. Decompose the rest with NFKD, put them in lower case, and keep the letters and numbers of the result, without combining marks.
5. Keep the low 16 bits of each code point that is left. Each of these is one letter.

The letters of all documents form one long list, and a letter's position is its index in it, counted from 0. `book.letters` is the length of the list.

### Spots

`text.spots` is a list of entries, packed one after the other and encoded in base64. All numbers are big endian. A varint has 7 bits a byte, the lowest first, and the highest bit is set on every byte but the last.

| Field    | Size    | Meaning                                                                                                                                                 |
| -------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| position | varint  | Letters since the previous spot's position; since 0 for the first one                                                                                   |
| letters  | varint  | Letters in the passage; 0 for the end of a document                                                                                                     |
| after    | 3 bytes | Spot hash of the 24 letters from the position on; 0 when the text ends before that                                                                      |
| before   | 3 bytes | Spot hash of the 24 letters that end at the position; 0 when there are fewer                                                                            |
| flags    | 1 byte  | Bit 0: the spot is the end of a document. Bits 1 to 3: characters of the passage before its first letter. Bits 4 to 7: characters after its last letter |

With the very same text, the position is all that is needed. The two hashes find the place again in a copy whose text differs a little.

### Marks

`text.marks` holds one **landmark** for about every 250 letters of the story, each a window of 60 letters that occurs only once in the book. They show whether two copies have the same text, and where a place of one is in the other.

| Field    | Size    | Meaning                                                               |
| -------- | ------- | --------------------------------------------------------------------- |
| position | varint  | Letters since the previous landmark's position; since 0 for the first |
| hash     | 6 bytes | Window hash of the 60 letters from the position on                    |

### Sketch

`text.sketch` holds the 64 smallest different window hashes of the whole text, in ascending order, 6 bytes each. Two copies of a book share most of them, so a sketch finds likely books without reading them.

### Hashes

All arithmetic is on unsigned 32-bit integers that wrap around. `mix` is the end of MurmurHash3:

```text
mix(h):
  h = h xor (h >> 16)
  h = h * 0x85ebca6b
  h = h xor (h >> 13)
  h = h * 0xc2b2ae35
  return h xor (h >> 16)
```

The **window hash** has 48 bits and covers 60 letters:

```text
a = 0, b = 0
for each letter:
  a = a * 0x01000193 + mix(letter + 0x9e3779b9)
  b = b * 0x2c1b3c6d + mix(letter + 0x7f4a7c15)
hash = mix(a) * 65536 + (mix(b) and 0xffff)
```

The **spot hash** has 24 bits and covers 24 letters:

```text
h = 0x811c9dc5
for each letter:
  h = (h xor letter) * 0x01000193
hash = mix(h) and 0xffffff
```

### Chapters

`text.chapters` lists the documents that hold the story, with their title when the book has one, and their first letter and the letter after their last one.

## Fixes

`fixes` are changes that people made for every reader of the book, in the order in which they apply. They are optional in practice: without them the guide is as the models wrote it. A fix has an `id` (a UUID), a `kind`, a `target`, its `data`, and `from`.

`target.key` is the key of an entity or join, or of a tie for `tie-hide` and `tie-type`. `target.names` are names it had when the fix was made, in lower case, to find it again in a guide with other keys.

| Kind         | Data                                    | Effect                                                                        |
| ------------ | --------------------------------------- | ----------------------------------------------------------------------------- |
| `rename`     | `name`                                  | Gives it another name                                                         |
| `kind`       | `kind`: `person`, `place` or `term`     | Moves it to another group                                                     |
| `guide-kind` | `kind`: an entity kind                  | The same, to an exact kind                                                    |
| `merge`      | `into`: a target                        | Makes it a join of another entity                                             |
| `split`      | `name`                                  | Makes one of its names an entity of its own                                   |
| `hide`       |                                         | Removes it, with its ties                                                     |
| `line`       | `text`, `through` (a spot, optional)    | Replaces the line at that spot; without `through`, adds a line from `from` on |
| `line-hide`  | `through` (a spot)                      | Removes the line at that spot                                                 |
| `tie-hide`   | `a`, `b`: names of each side (optional) | Removes a tie                                                                 |
| `tie-type`   | `type`, `a`, `b`                        | Gives a tie another type                                                      |
| `tie-add`    | `type`, `b`: a target                   | Adds a tie from the target to `b`                                             |

`from` says where a fix that adds something starts to show: `"start"`, `"end"`, or the number of a spot, which means after the document that holds it. It is `null` for a fix that starts where the thing it changes starts.

## What BookOrbit checks

An import is refused when the file cannot be read, when it is larger than 2 MB or 16 MB unpacked, when the book is in a language without story guides, or when the text is not that of the book. At least 95% of the text must be there for a guide to be used by itself. Between 88% and 95%, or when a chapter is missing, somebody has to decide. A guide that names people before the book does in more than 2% of its lines is refused, and single lines that do are left out.

These limits apply to a file:

| Part                                            | At most                   |
| ----------------------------------------------- | ------------------------- |
| Entities, ties, summaries                       | 10,000, 5,000 and 2,000   |
| Names, joins and lines of an entity             | 200, 100 and 2,000        |
| Quotes of a tie                                 | 10                        |
| Characters of a name, line, profile and summary | 200, 500, 3,000 and 4,000 |
| Landmarks and spots                             | 100,000 and 200,000       |
| Fixes                                           | 2,000                     |

An item that makes no sense by itself, such as a tie to somebody who is not in the file, is left out. When more than 5% of the items are like that, the whole file is refused.

The checks cannot tell whether a guide is right. A guide that fits the book can still say something false, or give away the ending in words that name nobody new. Import guides from people you trust.
