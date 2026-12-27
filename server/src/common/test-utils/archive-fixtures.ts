import { crc32 } from 'zlib';

import { createSevenZipTempId, getSevenZip, readSevenZipOutput } from '../sevenzip';

export interface RarFixtureEntry {
  name: string;
  data?: string;
  directory?: boolean;
  /** What the header claims the file expands to, when that is not the truth. */
  declaredSize?: number;
}

const RAR4_SIGNATURE = Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00]);

function rarBlock(type: number, flags: number, fields: Buffer): Buffer {
  const header = Buffer.alloc(7 + fields.length);
  header.writeUInt8(type, 2);
  header.writeUInt16LE(flags, 3);
  header.writeUInt16LE(header.length, 5);
  fields.copy(header, 7);
  header.writeUInt16LE(crc32(header.subarray(2)) & 0xffff, 0);
  return header;
}

/**
 * An uncompressed RAR 4 archive. No library here can write one, and writing it by hand also allows
 * the headers a real packer would never produce.
 */
export function buildRar(entries: RarFixtureEntry[], options: { damagedEnd?: boolean } = {}): Buffer {
  const blocks = [RAR4_SIGNATURE, rarBlock(0x73, 0, Buffer.alloc(6))];
  for (const entry of entries) {
    const name = Buffer.from(entry.name);
    const data = Buffer.from(entry.data ?? '');
    const fields = Buffer.alloc(25 + name.length);
    fields.writeUInt32LE(data.length, 0);
    fields.writeUInt32LE(entry.declaredSize ?? data.length, 4);
    fields.writeUInt8(3, 8);
    fields.writeUInt32LE(crc32(data), 9);
    fields.writeUInt32LE(0x5a210000, 13);
    fields.writeUInt8(20, 17);
    fields.writeUInt8(0x30, 18);
    fields.writeUInt16LE(name.length, 19);
    fields.writeUInt32LE(entry.directory ? 0o040755 : 0o100644, 21);
    name.copy(fields, 25);
    blocks.push(rarBlock(0x74, entry.directory ? 0x80e0 : 0x8000, fields), data);
  }
  blocks.push(options.damagedEnd ? Buffer.alloc(32, 0xff) : rarBlock(0x7b, 0x4000, Buffer.alloc(0)));
  return Buffer.concat(blocks);
}

/** Built by the module that reads it, because nothing else here can write a 7z. */
export async function buildSevenZip(files: Record<string, string>, switches: string[] = []): Promise<Buffer> {
  const sevenZip = await getSevenZip();
  const root = `/${createSevenZipTempId('fixture')}`;
  sevenZip.FS.mkdir(root);
  sevenZip.FS.mkdir(`${root}/files`);
  for (const [name, contents] of Object.entries(files)) {
    const segments = name.split('/');
    for (let depth = 1; depth < segments.length; depth++) {
      try {
        sevenZip.FS.mkdir(`${root}/files/${segments.slice(0, depth).join('/')}`);
      } catch {
        // Already made for an earlier file.
      }
    }
    const bytes = Buffer.from(contents);
    const fd = sevenZip.FS.open(`${root}/files/${name}`, 'w+');
    sevenZip.FS.write(fd, bytes, 0, bytes.length);
    sevenZip.FS.close(fd);
  }
  readSevenZipOutput(sevenZip, ['a', '-y', ...switches, `${root}/archive.7z`, `${root}/files/.`]);
  return Buffer.from(sevenZip.FS.readFile(`${root}/archive.7z`));
}
