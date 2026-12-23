// Minimal ZIP reader for KMZ archives (stored and deflate entries), using the
// browser's native DecompressionStream so no external library is required.
(function (global) {
  'use strict';

  const EOCD_SIG = 0x06054b50;
  const CEN_SIG = 0x02014b50;
  const LOC_SIG = 0x04034b50;

  function findEndOfCentralDirectory(view) {
    // The EOCD record is at least 22 bytes and may be followed by a comment of up to 64 KiB.
    const minPos = Math.max(0, view.byteLength - 22 - 0xffff);
    for (let i = view.byteLength - 22; i >= minPos; i--) {
      if (view.getUint32(i, true) === EOCD_SIG) return i;
    }
    throw new Error('Not a valid KMZ/ZIP file (end of central directory not found).');
  }

  async function inflateRaw(bytes) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('This browser does not support DecompressionStream; please use a recent Chrome, Edge, Firefox or Safari.');
    }
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  /**
   * Reads a ZIP archive and returns a Map of entry path -> Uint8Array.
   * @param {ArrayBuffer} buffer
   */
  async function readZip(buffer) {
    const view = new DataView(buffer);
    const bytes = new Uint8Array(buffer);
    const eocd = findEndOfCentralDirectory(view);
    const entryCount = view.getUint16(eocd + 10, true);
    let ptr = view.getUint32(eocd + 16, true);

    const utf8 = new TextDecoder('utf-8');
    const entries = new Map();

    for (let n = 0; n < entryCount; n++) {
      if (view.getUint32(ptr, true) !== CEN_SIG) throw new Error('Corrupted ZIP central directory.');
      const method = view.getUint16(ptr + 10, true);
      const compressedSize = view.getUint32(ptr + 20, true);
      const nameLen = view.getUint16(ptr + 28, true);
      const extraLen = view.getUint16(ptr + 30, true);
      const commentLen = view.getUint16(ptr + 32, true);
      const localOffset = view.getUint32(ptr + 42, true);
      const name = utf8.decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen));
      ptr += 46 + nameLen + extraLen + commentLen;

      if (name.endsWith('/')) continue;
      if (view.getUint32(localOffset, true) !== LOC_SIG) throw new Error('Corrupted ZIP local header for ' + name);
      const localNameLen = view.getUint16(localOffset + 26, true);
      const localExtraLen = view.getUint16(localOffset + 28, true);
      const start = localOffset + 30 + localNameLen + localExtraLen;
      const raw = bytes.subarray(start, start + compressedSize);

      if (method === 0) entries.set(name, raw.slice());
      else if (method === 8) entries.set(name, await inflateRaw(raw));
      else console.warn('Skipping ZIP entry with unsupported compression method', method, name);
    }
    return entries;
  }

  // ---------------------------------------------------------------- writing

  const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
    return table;
  })();

  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  async function deflateRaw(bytes) {
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  function dosDateTime(date) {
    const time = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
    const day = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
    return { time, day };
  }

  /**
   * Builds a ZIP archive. Entries keep the given order (KMZ readers expect the main KML first).
   * @param {Map<string, Uint8Array>} entries path -> content
   * @returns {Promise<Blob>}
   */
  async function writeZip(entries) {
    const encoder = new TextEncoder();
    const { time, day } = dosDateTime(new Date());
    const chunks = [];
    const central = [];
    let offset = 0;

    for (const [name, data] of entries) {
      const nameBytes = encoder.encode(name);
      const compressed = typeof CompressionStream !== 'undefined' ? await deflateRaw(data) : null;
      const useDeflate = compressed && compressed.length < data.length;
      const body = useDeflate ? compressed : data;
      const crc = crc32(data);

      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, LOC_SIG, true);
      local.setUint16(4, 20, true);
      local.setUint16(6, 0x0800, true); // UTF-8 file names
      local.setUint16(8, useDeflate ? 8 : 0, true);
      local.setUint16(10, time, true);
      local.setUint16(12, day, true);
      local.setUint32(14, crc, true);
      local.setUint32(18, body.length, true);
      local.setUint32(22, data.length, true);
      local.setUint16(26, nameBytes.length, true);
      local.setUint16(28, 0, true);

      const cen = new DataView(new ArrayBuffer(46));
      cen.setUint32(0, CEN_SIG, true);
      cen.setUint16(4, 20, true);
      cen.setUint16(6, 20, true);
      cen.setUint16(8, 0x0800, true);
      cen.setUint16(10, useDeflate ? 8 : 0, true);
      cen.setUint16(12, time, true);
      cen.setUint16(14, day, true);
      cen.setUint32(16, crc, true);
      cen.setUint32(20, body.length, true);
      cen.setUint32(24, data.length, true);
      cen.setUint16(28, nameBytes.length, true);
      cen.setUint32(42, offset, true);

      chunks.push(new Uint8Array(local.buffer), nameBytes, body);
      central.push(new Uint8Array(cen.buffer), nameBytes);
      offset += 30 + nameBytes.length + body.length;
    }

    const centralSize = central.reduce((s, c) => s + c.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, EOCD_SIG, true);
    end.setUint16(8, entries.size, true);
    end.setUint16(10, entries.size, true);
    end.setUint32(12, centralSize, true);
    end.setUint32(16, offset, true);

    return new Blob([...chunks, ...central, new Uint8Array(end.buffer)], { type: 'application/vnd.google-earth.kmz' });
  }

  global.KmzReader = { readZip, writeZip };
})(window);
