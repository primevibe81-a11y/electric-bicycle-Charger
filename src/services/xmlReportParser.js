/**
 * Lightweight Streaming-Style XML Report Parser
 * Dirancang hemat memori untuk iPhone 13 (iOS Safari) tanpa DOMParser/SheetJS.
 * Mendukung format <report><sheet name="..."><row><cell column="N">...</cell></row></sheet></report>
 * maupun Excel 2003 SpreadsheetML (<Worksheet ss:Name="..."><Row><Cell><Data>...</Data></Cell></Row></Worksheet>).
 */

import { isSafeXmlContent, sanitizeText } from './security';

const EBIKE_PREFILTER_KEYWORDS = [
  'SEPEDA',
  'BIKE',
  'LISTRIK',
  'UWINFLY',
  'U-WINFLY',
  'U WINFLY',
  'U WINLFY',
  'GODA',
  'SELIS',
  'EXOTIC',
  'TAILG',
  'AGATHOS',
  'PACIFIC'
];

function containsAnyKeyword(upperText, keywords) {
  for (let i = 0; i < keywords.length; i++) {
    if (upperText.includes(keywords[i])) return true;
  }
  return false;
}

/**
 * Validasi keamanan XXE sebelum pemindaian XML
 */
export function assertSafeXml(xmlText) {
  if (!isSafeXmlContent(xmlText)) {
    throw new Error('Dokumen XML ditolak karena mengandung deklarasi DOCTYPE/ENTITY yang tidak diizinkan.');
  }
}

/**
 * Konversi String / ArrayBuffer / Uint8Array menjadi UTF-8 string
 */
export function decodeBufferToUtf8(input) {
  if (typeof input === 'string') {
    return input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  }
  if (!input) return '';

  let view = null;
  if (input instanceof ArrayBuffer) {
    view = new Uint8Array(input);
  } else if (ArrayBuffer.isView(input)) {
    view = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  } else {
    return String(input);
  }

  let text = '';
  if (typeof TextDecoder !== 'undefined') {
    text = new TextDecoder('utf-8').decode(view);
  } else {
    // Fallback chunked decode untuk lingkungan tanpa TextDecoder
    const chunkSize = 0x8000;
    const parts = [];
    for (let i = 0; i < view.length; i += chunkSize) {
      parts.push(String.fromCharCode.apply(null, view.subarray(i, i + chunkSize)));
    }
    text = parts.join('');
  }
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/**
 * Deteksi otomatis apakah input adalah dokumen XML (berdasarkan ekstensi atau header XML)
 */
export function isXmlContent(input, fileName = '') {
  if (String(fileName || '').toLowerCase().trim().endsWith('.xml')) {
    return true;
  }

  let prefix = '';
  if (typeof input === 'string') {
    prefix = input.slice(0, 256);
  } else if (input instanceof ArrayBuffer || ArrayBuffer.isView(input)) {
    const view = input instanceof ArrayBuffer
      ? new Uint8Array(input, 0, Math.min(256, input.byteLength))
      : new Uint8Array(input.buffer, input.byteOffset, Math.min(256, input.byteLength));
    prefix = decodeBufferToUtf8(view);
  }

  const trimmed = prefix.replace(/^\uFEFF/, '').trimStart().toLowerCase();
  return (
    trimmed.startsWith('<?xml') ||
    trimmed.startsWith('<report') ||
    trimmed.startsWith('<workbook')
  );
}

/**
 * Decode CDATA wrapper dan XML character entities standar serta numerik
 */
export function decodeXmlEntities(str) {
  if (!str) return '';
  let text = String(str);

  if (text.includes('<![CDATA[')) {
    text = text.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  }
  if (!text.includes('&')) return text;

  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

/**
 * Ekstrak nilai atribut dari string tag XML (mendukung kutip ganda & tunggal)
 */
function extractAttr(attrsText, attrNames) {
  for (let i = 0; i < attrNames.length; i++) {
    const name = attrNames[i];
    const re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
    const m = re.exec(attrsText);
    if (m) return decodeXmlEntities(m[1] !== undefined ? m[1] : m[2]);
  }
  return '';
}

/**
 * Cek apakah tag pembuka berdiri utuh (diikuti spasi, '>', atau '/')
 */
function isTagBoundary(ch) {
  return ch === '>' || ch === '/' || ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
}

/**
 * Cari pembukaan tag tertentu mulai dari pos menggunakan indexOf (O(N), nol DOM tree)
 */
function findNextTagStart(text, tagPrefix, fromPos, limitPos) {
  let pos = fromPos;
  while (pos < limitPos) {
    const idx = text.indexOf(tagPrefix, pos);
    if (idx === -1 || idx >= limitPos) return -1;
    const nextCh = text[idx + tagPrefix.length];
    if (nextCh && isTagBoundary(nextCh)) return idx;
    pos = idx + tagPrefix.length;
  }
  return -1;
}

/**
 * Parse sel dari konten 1 baris (<row>...</row> atau <Row>...</Row>)
 */
export function parseRowCells(rowBody) {
  const cells = [];
  if (!rowBody) return cells;

  const isSpreadsheetMl = rowBody.includes('<Cell') || rowBody.includes('<Data');
  const openPrefix = isSpreadsheetMl ? '<Cell' : '<cell';
  const closeTag = isSpreadsheetMl ? '</Cell>' : '</cell>';

  let pos = 0;
  const len = rowBody.length;
  let seqIndex = 0;

  while (pos < len) {
    const tagStart = findNextTagStart(rowBody, openPrefix, pos, len);
    if (tagStart === -1) break;

    const tagEnd = rowBody.indexOf('>', tagStart + openPrefix.length);
    if (tagEnd === -1) break;

    const attrs = rowBody.slice(tagStart + openPrefix.length, tagEnd);
    const isSelfClosing = attrs.endsWith('/');
    const colAttr = extractAttr(attrs, ['column', 'ss:Index', 'index']);
    const colIdx = colAttr ? Math.max(0, Number(colAttr) - 1) : seqIndex;

    let rawContent = '';
    if (isSelfClosing) {
      pos = tagEnd + 1;
    } else {
      const closeIdx = rowBody.indexOf(closeTag, tagEnd + 1);
      if (closeIdx === -1) break;
      rawContent = rowBody.slice(tagEnd + 1, closeIdx);
      pos = closeIdx + closeTag.length;

      // Untuk Excel 2003 SpreadsheetML: ambil isi di dalam <Data ...>...</Data>
      if (isSpreadsheetMl) {
        const dataStart = findNextTagStart(rawContent, '<Data', 0, rawContent.length);
        if (dataStart !== -1) {
          const dataGt = rawContent.indexOf('>', dataStart);
          const dataClose = rawContent.indexOf('</Data>', dataGt + 1);
          if (dataGt !== -1 && dataClose !== -1) {
            rawContent = rawContent.slice(dataGt + 1, dataClose);
          }
        } else {
          rawContent = rawContent.replace(/<[^>]*>/g, '');
        }
      }
    }

    const decoded = decodeXmlEntities(rawContent);
    cells[colIdx] = sanitizeText(decoded);
    seqIndex = colIdx + 1;
  }

  return cells;
}

/**
 * Scanner baris XML berjejak memori rendah (mendukung <sheet> & <Worksheet>)
 */
export function scanXmlSheetRows(xmlText, onRow) {
  assertSafeXml(xmlText);

  const usesWorksheet = !xmlText.includes('<sheet') && xmlText.includes('<Worksheet');
  const sheetOpenPrefix = usesWorksheet ? '<Worksheet' : '<sheet';
  const sheetCloseTag = usesWorksheet ? '</Worksheet>' : '</sheet>';
  const rowOpenPrefix = usesWorksheet ? '<Row' : '<row';
  const rowCloseTag = usesWorksheet ? '</Row>' : '</row>';

  const len = xmlText.length;
  let pos = 0;
  let sheetCount = 0;

  while (pos < len) {
    const sheetStart = findNextTagStart(xmlText, sheetOpenPrefix, pos, len);
    if (sheetStart === -1) break;

    const sheetTagEnd = xmlText.indexOf('>', sheetStart + sheetOpenPrefix.length);
    if (sheetTagEnd === -1) break;

    const sheetAttrs = xmlText.slice(sheetStart + sheetOpenPrefix.length, sheetTagEnd);
    const sheetName = extractAttr(sheetAttrs, ['name', 'ss:Name']) || `Sheet ${sheetCount + 1}`;

    if (sheetAttrs.endsWith('/')) {
      sheetCount++;
      pos = sheetTagEnd + 1;
      continue;
    }

    const sheetCloseIdx = xmlText.indexOf(sheetCloseTag, sheetTagEnd + 1);
    const sheetLimit = sheetCloseIdx === -1 ? len : sheetCloseIdx;
    sheetCount++;

    let rowPos = sheetTagEnd + 1;
    let rowNum = 0;

    while (rowPos < sheetLimit) {
      const rowStart = findNextTagStart(xmlText, rowOpenPrefix, rowPos, sheetLimit);
      if (rowStart === -1) break;

      const rowTagEnd = xmlText.indexOf('>', rowStart + rowOpenPrefix.length);
      if (rowTagEnd === -1 || rowTagEnd >= sheetLimit) break;

      const rowAttrs = xmlText.slice(rowStart + rowOpenPrefix.length, rowTagEnd);
      rowNum++;

      if (rowAttrs.endsWith('/')) {
        onRow(sheetName, rowNum, '');
        rowPos = rowTagEnd + 1;
        continue;
      }

      const rowCloseIdx = xmlText.indexOf(rowCloseTag, rowTagEnd + 1);
      if (rowCloseIdx === -1 || rowCloseIdx > sheetLimit) break;

      const rowBody = xmlText.slice(rowTagEnd + 1, rowCloseIdx);
      onRow(sheetName, rowNum, rowBody);
      rowPos = rowCloseIdx + rowCloseTag.length;
    }

    pos = sheetCloseIdx === -1 ? len : sheetCloseIdx + sheetCloseTag.length;
  }

  return sheetCount;
}

function normalizeHeaderName(raw) {
  return String(raw || '').trim();
}

function buildRowObject(headers, cells) {
  const obj = {};
  for (let i = 0; i < headers.length; i++) {
    const h = headers[i];
    if (!h) continue;
    obj[h] = cells[i] !== undefined ? cells[i] : '';
  }
  return obj;
}

/**
 * Parse XML Rekap Transaksi dan ekstrak langsung baris Sepeda Listrik
 */
export function parseTransaksiXml(xmlText, isElectricBicycleFn) {
  const t0 = Date.now();
  let activeHeaders = null;
  let detectedSheetName = '';
  let totalRowsScanned = 0;
  const rows = [];

  scanXmlSheetRows(xmlText, (sheetName, rowNum, rowBody) => {
    totalRowsScanned++;

    // Deteksi header di 15 baris pertama tiap sheet jika belum ditemukan
    if (!activeHeaders && rowNum <= 15) {
      const cells = parseRowCells(rowBody).map(normalizeHeaderName);
      const lower = cells.map((c) => c.toLowerCase());
      const hasKode = lower.some((c) => c.includes('nomer gadai') || c.includes('nomor gadai') || c.includes('no gadai') || c.includes('kode gadai'));
      const hasBarang = lower.some((c) => c.includes('nama barang') || c.includes('kategori'));

      if (hasKode && hasBarang) {
        activeHeaders = cells;
        detectedSheetName = sheetName;
      }
      return;
    }

    if (!activeHeaders || sheetName !== detectedSheetName || !rowBody) return;

    // Pre-filter cepat di level raw string sebelum parse XML cell (mengabaikan ~97% baris non-sepeda)
    const upperBody = rowBody.toUpperCase();
    if (!containsAnyKeyword(upperBody, EBIKE_PREFILTER_KEYWORDS)) return;

    const cells = parseRowCells(rowBody);
    const obj = buildRowObject(activeHeaders, cells);

    const kategori = obj['Kategori'] || '';
    const subKategori = obj['Sub Kategori'] || '';
    const namaBarang = obj['Nama Barang'] || '';

    if (isElectricBicycleFn(kategori, subKategori, namaBarang)) {
      rows.push(obj);
    }
  });

  if (!activeHeaders) {
    throw new Error('Header kolom Transaksi (Nomer Gadai, Nama Barang, Status) tidak ditemukan di file XML.');
  }

  return {
    sheetName: detectedSheetName,
    totalRowsScanned,
    rows,
    parseTimeMs: Date.now() - t0
  };
}

/**
 * Parse XML Buku Besar dan ekstrak langsung jurnal pelunasan pokok (FBR/PJR) Sepeda Listrik
 */
export function parseBukuBesarXml(xmlText, isElectricBicycleFn) {
  const t0 = Date.now();
  let activeHeaders = null;
  let detectedSheetName = '';
  let totalRowsScanned = 0;
  const rows = [];

  scanXmlSheetRows(xmlText, (sheetName, rowNum, rowBody) => {
    totalRowsScanned++;

    if (!activeHeaders && rowNum <= 20) {
      const cells = parseRowCells(rowBody).map(normalizeHeaderName);
      const lower = cells.map((c) => c.toLowerCase());
      const hasTanggal = lower.includes('tanggal');
      const hasJurnal = lower.some((c) => c.includes('no jurnal'));
      const hasRef = lower.some((c) => c.includes('ref no'));

      if (hasTanggal && hasJurnal && hasRef) {
        activeHeaders = cells;
        detectedSheetName = sheetName;
      }
      return;
    }

    if (!activeHeaders || sheetName !== detectedSheetName || !rowBody) return;

    // Pre-filter sangat cepat: hanya proses baris FBR/PJR yang menyebut kata kunci e-bike
    const upperBody = rowBody.toUpperCase();
    if (!upperBody.includes('FBR') && !upperBody.includes('PJR')) return;
    if (!containsAnyKeyword(upperBody, EBIKE_PREFILTER_KEYWORDS)) return;

    const cells = parseRowCells(rowBody);
    const obj = buildRowObject(activeHeaders, cells);
    const noJurnal = String(obj['No Jurnal'] || '').trim().toUpperCase();

    if (!noJurnal.startsWith('FBR') && !noJurnal.startsWith('PJR')) return;
    if (isElectricBicycleFn('', '', obj['Deskripsi'] || '')) {
      rows.push(obj);
    }
  });

  if (!activeHeaders) {
    throw new Error('Header kolom Buku Besar (Tanggal, No Jurnal, Ref No, Deskripsi) tidak ditemukan di file XML.');
  }

  return {
    sheetName: detectedSheetName,
    totalRowsScanned,
    rows,
    parseTimeMs: Date.now() - t0
  };
}
