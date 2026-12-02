/**
 * Auto-Sync Engine from Pawn Reports (XML & Excel: Transaksi + Buku Besar)
 * Antrean Charger Sepeda Listrik & Gadai
 */

import * as XLSX from 'xlsx';
import {
  extendGadaiUnit,
  redeemGadaiUnit,
  createGadaiUnit,
  updateUnitStatusFromSync,
  normalizeHistoryEntry
} from './storage';
import { sanitizeText } from './security';
import {
  isXmlContent,
  decodeBufferToUtf8,
  parseTransaksiXml,
  parseBukuBesarXml
} from './xmlReportParser';

/**
 * Filter cerdas untuk memastikan hanya SEPEDA LISTRIK yang diproses
 * (Mengecualikan sepeda pancal manual, sepeda motor bensin, peralatan elektronik rumah tangga, dsb)
 */
export function isElectricBicycle(kategori = '', subKategori = '', namaBarang = '') {
  const katUpper = String(kategori || '').toUpperCase();
  const subUpper = String(subKategori || '').toUpperCase();
  const namaUpper = String(namaBarang || '').toUpperCase();
  const text = `${katUpper} ${subUpper} ${namaUpper}`;

  // Blacklist unit non-sepeda-listrik
  const isPancal = text.includes('PANCAL') || text.includes('MANUAL') || text.includes('THRILL');
  const isMotorBensin =
    text.includes('SEPEDA MOTOR') ||
    text.includes('MOTOR ') ||
    text.includes('JUPITER') ||
    text.includes('VARIO') ||
    text.includes('BEAT');
  const isHomeAppliance =
    text.includes('OVEN') ||
    text.includes('KOMPOR') ||
    text.includes('KIPAS') ||
    text.includes('RICE COOKER') ||
    text.includes('SETRIKA') ||
    text.includes('BLENDER') ||
    text.includes('DISPENSER');

  if (isPancal || isMotorBensin || isHomeAppliance) {
    return false;
  }

  // Kecocokan eksplisit Sub Kategori atau frasa "SEPEDA LISTRIK"
  if (subUpper.includes('SEPEDA LISTRIK') || text.includes('SEPEDA LISTRIK')) {
    return true;
  }

  const hasBike = text.includes('SEPEDA') || text.includes('BIKE');
  const hasElectricKeyword =
    text.includes('LISTRIK') ||
    text.includes('UWINFLY') ||
    text.includes('U-WINFLY') ||
    text.includes('U WINFLY') ||
    text.includes('U WINLFY') ||
    text.includes('GODA') ||
    text.includes('EXOTIC LISTRIK') ||
    text.includes('SELIS') ||
    text.includes('TAILG') ||
    text.includes('AGATHOS');

  const hasDedicatedEbikeBrand =
    text.includes('UWINFLY') ||
    text.includes('U-WINFLY') ||
    text.includes('U WINFLY') ||
    text.includes('U WINLFY') ||
    text.includes('GODA') ||
    text.includes('SELIS') ||
    text.includes('EXOTIC LISTRIK') ||
    text.includes('TAILG') ||
    text.includes('AGATHOS');

  return (hasBike && hasElectricKeyword) || hasDedicatedEbikeBrand;
}

/**
 * Pemetaan kolom Status dari laporan sumber (XML/Excel) ke status internal aplikasi
 */
export function mapReportStatusToBarang(rawStatus = '', tglPelunasan = '') {
  const st = String(rawStatus || '').trim().toLowerCase();

  if (st === 'active' || st === 'aktif' || st === 'berjalan') {
    return 'AKTIF';
  }
  if (st === 'lelang' || st === 'siap lelang') {
    return 'LELANG';
  }
  if (st === 'finish' || st === 'lunas' || st === 'ditebus' || st === 'tebus') {
    return 'DITEBUS';
  }
  if (st === 'barang terjual' || st === 'terjual' || st === 'terjual_lelang' || st === 'terjual lelang') {
    return 'TERJUAL_LELANG';
  }
  if (st === 'inactive' || st === 'batal' || st === 'cancel') {
    return null;
  }

  const cleanPelunasan = String(tglPelunasan || '').trim();
  if (cleanPelunasan && cleanPelunasan !== '-') {
    return 'DITEBUS';
  }

  return st === '' ? 'AKTIF' : null;
}

/**
 * Parsing tanggal Indonesia (DD-MM-YYYY [HH:mm]) maupun ISO/SQL (YYYY-MM-DD [HH:mm:ss]) ke timestamp
 */
export function parseIndoDateToTimestamp(str) {
  if (!str || str === '-') return null;
  const raw = String(str).trim();
  if (!raw || raw === '-') return null;

  try {
    const [dPart, tPart] = raw.split(/\s+/);
    const parts = dPart.split('-').map(Number);
    if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return null;

    let day;
    let month;
    let year;
    if (parts[0] >= 1000) {
      // YYYY-MM-DD
      [year, month, day] = parts;
    } else {
      // DD-MM-YYYY
      [day, month, year] = parts;
    }

    const timeParts = (tPart || '00:00:00').split(':').map((x) => Math.floor(Number(x)));
    const hour = Number.isFinite(timeParts[0]) ? timeParts[0] : 0;
    const minute = Number.isFinite(timeParts[1]) ? timeParts[1] : 0;
    const second = Number.isFinite(timeParts[2]) ? timeParts[2] : 0;

    const ts = new Date(year, month - 1, day, hour, minute, second).getTime();
    return Number.isFinite(ts) ? ts : null;
  } catch (e) {
    return null;
  }
}

/**
 * Helper parsing File Transaksi format Excel (.xlsx / .xls) dengan deteksi multi-sheet cerdas
 */
function parseTransaksiExcel(arrayBuffer) {
  const t0 = Date.now();
  const wb = XLSX.read(arrayBuffer, { type: 'array' });
  let totalRowsScanned = 0;

  for (const sheetName of wb.SheetNames) {
    const sheet = wb.Sheets[sheetName];
    if (!sheet) continue;
    const aoa = XLSX.utils.sheet_to_json(sheet, { header: 1 });
    if (!Array.isArray(aoa) || aoa.length === 0) continue;

    let headerIdx = -1;
    for (let i = 0; i < Math.min(15, aoa.length); i++) {
      const row = aoa[i];
      if (!Array.isArray(row)) continue;
      const lower = row.map((c) => String(c || '').trim().toLowerCase());
      const hasKode = lower.some((c) => c.includes('nomer gadai') || c.includes('nomor gadai') || c.includes('no gadai') || c.includes('kode gadai'));
      const hasBarang = lower.some((c) => c.includes('nama barang') || c.includes('kategori'));
      if (hasKode && hasBarang) {
        headerIdx = i;
        break;
      }
    }

    if (headerIdx === -1) continue;

    const headers = aoa[headerIdx].map((h) => String(h || '').trim());
    const rows = [];
    for (let i = headerIdx + 1; i < aoa.length; i++) {
      totalRowsScanned++;
      const r = aoa[i];
      if (!Array.isArray(r) || r.length === 0) continue;
      const o = {};
      headers.forEach((h, idx) => {
        if (h) o[h] = r[idx] !== undefined ? r[idx] : '';
      });
      if (isElectricBicycle(o['Kategori'], o['Sub Kategori'], o['Nama Barang'])) {
        rows.push(o);
      }
    }

    return {
      sheetName,
      totalRowsScanned,
      rows,
      parseTimeMs: Date.now() - t0
    };
  }

  throw new Error('Sheet dengan header kolom Transaksi (Nomer Gadai, Nama Barang, Status) tidak ditemukan di file Excel.');
}

/**
 * Helper parsing File Buku Besar format Excel (.xlsx / .xls) dengan deteksi multi-sheet cerdas
 */
function parseBukuBesarExcel(arrayBuffer) {
  const t0 = Date.now();
  const wb = XLSX.read(arrayBuffer, { type: 'array' });
  let totalRowsScanned = 0;

  for (const sheetName of wb.SheetNames) {
    const sheet = wb.Sheets[sheetName];
    if (!sheet) continue;
    const aoa = XLSX.utils.sheet_to_json(sheet, { header: 1 });
    if (!Array.isArray(aoa) || aoa.length === 0) continue;

    let headerIdx = -1;
    for (let i = 0; i < Math.min(20, aoa.length); i++) {
      const row = aoa[i];
      if (!Array.isArray(row)) continue;
      const lower = row.map((c) => String(c || '').trim().toLowerCase());
      const hasTanggal = lower.includes('tanggal');
      const hasJurnal = lower.some((c) => c.includes('no jurnal'));
      const hasRef = lower.some((c) => c.includes('ref no'));
      if (hasTanggal && hasJurnal && hasRef) {
        headerIdx = i;
        break;
      }
    }

    if (headerIdx === -1) continue;

    const headers = aoa[headerIdx].map((h) => String(h || '').trim());
    const rows = [];
    for (let i = headerIdx + 1; i < aoa.length; i++) {
      totalRowsScanned++;
      const r = aoa[i];
      if (!Array.isArray(r) || r.length === 0) continue;
      const o = {};
      headers.forEach((h, idx) => {
        if (h) o[h] = r[idx] !== undefined ? r[idx] : '';
      });
      const noJurnal = String(o['No Jurnal'] || '').trim().toUpperCase();
      if ((noJurnal.startsWith('FBR') || noJurnal.startsWith('PJR')) && isElectricBicycle('', '', o['Deskripsi'] || '')) {
        rows.push(o);
      }
    }

    return {
      sheetName,
      totalRowsScanned,
      rows,
      parseTimeMs: Date.now() - t0
    };
  }

  throw new Error('Sheet dengan header kolom Buku Besar (Tanggal, No Jurnal, Ref No, Deskripsi) tidak ditemukan di file Excel.');
}

/**
 * Analisis laporan Transaksi + (opsional) Buku Besar dalam format XML maupun Excel
 * terhadap data existingUnits.
 */
export function analyzePawnExcelFiles(transaksiInput, bukuBesarInput = null, existingUnits = [], options = {}) {
  const totalStart = Date.now();

  try {
    // 1. Parse Transaksi (XML cepat atau Excel)
    const transaksiIsXml = isXmlContent(transaksiInput, options.transaksiFileName);
    const transParsed = transaksiIsXml
      ? parseTransaksiXml(decodeBufferToUtf8(transaksiInput), isElectricBicycle)
      : parseTransaksiExcel(transaksiInput);

    // 2. Parse Buku Besar jika disediakan (opsional)
    let bbParsed = { sheetName: null, totalRowsScanned: 0, rows: [], parseTimeMs: 0 };
    let bukuBesarFormat = 'NONE';
    if (bukuBesarInput) {
      const bbIsXml = isXmlContent(bukuBesarInput, options.bukuBesarFileName);
      bukuBesarFormat = bbIsXml ? 'XML' : 'EXCEL';
      bbParsed = bbIsXml
        ? parseBukuBesarXml(decodeBufferToUtf8(bukuBesarInput), isElectricBicycle)
        : parseBukuBesarExcel(bukuBesarInput);
    }

    // 3. Index unit existing berdasarkan kodeGadai & riwayatKodeGadai
    const existingMap = new Map();
    const historicalOldCodesSet = new Set();

    existingUnits.forEach((u) => {
      const currentCode = String(u.kodeGadai || '').trim();
      if (currentCode) {
        existingMap.set(currentCode, u);
      }
      if (Array.isArray(u.riwayatKodeGadai)) {
        u.riwayatKodeGadai.forEach((entry) => {
          const norm = normalizeHistoryEntry(entry);
          const oldCode = String(norm.kodeGadaiLama || '').trim();
          if (oldCode && oldCode !== '-') {
            if (!existingMap.has(oldCode)) {
              existingMap.set(oldCode, u);
            }
            if (oldCode !== currentCode) {
              historicalOldCodesSet.add(oldCode);
            }
          }
        });
      }
    });

    // 4. Deduplikasi e-bike orders berdasarkan Nomer Gadai & kelompokkan per Nama Customer
    const orderByCodeMap = new Map();
    transParsed.rows.forEach((ord) => {
      const code = sanitizeText(ord['Nomer Gadai'] || '');
      if (!code) return;

      const tglOrderMs = parseIndoDateToTimestamp(ord['Tanggal Order']);
      const existingOrd = orderByCodeMap.get(code);
      if (!existingOrd || (tglOrderMs || 0) > (existingOrd._tglOrderMs || 0)) {
        orderByCodeMap.set(code, {
          ...ord,
          _code: code,
          _custUpper: sanitizeText(ord['Nama Customer'] || '').toUpperCase(),
          _tglOrderMs: tglOrderMs,
          _jatuhTempoMs: parseIndoDateToTimestamp(ord['Tanggal Jatuh Tempo']),
          _mappedStatus: mapReportStatusToBarang(ord['Status'], ord['Tanggal Pelunasan'])
        });
      }
    });

    const uniqueOrders = Array.from(orderByCodeMap.values());
    const ordersByCustMap = new Map();
    uniqueOrders.forEach((ord) => {
      if (!ord._custUpper) return;
      if (!ordersByCustMap.has(ord._custUpper)) {
        ordersByCustMap.set(ord._custUpper, []);
      }
      ordersByCustMap.get(ord._custUpper).push(ord);
    });

    const fbrList = bbParsed.rows;
    const mutations = [];
    const processedOldCodes = new Set();
    const processedNewCodes = new Set();

    // A. Deteksi PERPANJANGAN & TEBUS dari FBR/PJR Buku Besar (hanya untuk unit yang aktif di gudang saat ini)
    fbrList.forEach((fbr) => {
      const desc = sanitizeText(fbr['Deskripsi'] || '');
      const refNo = sanitizeText(fbr['Ref No'] || '');
      const custName = sanitizeText(fbr['Nama Customer'] || '');
      if (!refNo) return;

      // Lewati nomor yang sudah tercatat sebagai akad lama di riwayat (mencegah ping-pong re-upload)
      if (historicalOldCodesSet.has(refNo) || processedOldCodes.has(refNo)) return;

      const existingUnit = existingMap.get(refNo);
      // Hanya cocokkan pelunasan untuk unit yang saat ini memang memegang nomor akad refNo tersebut
      if (!existingUnit || existingUnit.kodeGadai !== refNo) return;

      const fbrTs = parseIndoDateToTimestamp(fbr['Tanggal']);
      const custOrders = ordersByCustMap.get(custName.toUpperCase()) || [];

      // Cari akad baru milik nasabah yang sama yang lebih baru/setara waktunya dan masih aktif/lelang
      const candidateNewOrders = custOrders
        .filter((ord) => {
          if (ord._code === refNo) return false;
          if (historicalOldCodesSet.has(ord._code)) return false;
          if (ord._mappedStatus !== 'AKTIF' && ord._mappedStatus !== 'LELANG') return false;
          if (fbrTs && ord._tglOrderMs && ord._tglOrderMs < fbrTs - 24 * 60 * 60 * 1000) {
            return false;
          }
          return true;
        })
        .sort((a, b) => (b._tglOrderMs || 0) - (a._tglOrderMs || 0));

      const matchingNewOrder = candidateNewOrders[0] || null;

      if (matchingNewOrder) {
        const newCode = matchingNewOrder._code;
        processedOldCodes.add(refNo);
        processedNewCodes.add(newCode);

        if (existingUnit.kodeGadai === newCode) return;

        mutations.push({
          type: 'PERPANJANG',
          label: 'Perpanjangan Gadai (Renewal)',
          badgeColor: 'amber',
          unitId: existingUnit.id,
          oldKodeGadai: refNo,
          newKodeGadai: newCode,
          namaNasabah: custName,
          merkSepeda: sanitizeText(matchingNewOrder['Nama Barang'] || existingUnit.merkSepeda || 'Sepeda Listrik'),
          tglOrderBaru: matchingNewOrder['Tanggal Order'],
          jatuhTempoBaru: matchingNewOrder['Tanggal Jatuh Tempo'],
          jatuhTempoBaruMs: matchingNewOrder._jatuhTempoMs || (Date.now() + 30 * 24 * 60 * 60 * 1000),
          targetStatus: matchingNewOrder._mappedStatus || 'AKTIF',
          pinjaman: matchingNewOrder['Jumlah Pinjaman'],
          catatan: `Perpanjangan otomatis dari nomor lama #${refNo}`,
          existingUnit
        });
      } else {
        processedOldCodes.add(refNo);
        if (existingUnit.statusBarang === 'DITEBUS' || existingUnit.statusBarang === 'TERJUAL_LELANG') return;

        mutations.push({
          type: 'TEBUS',
          label: 'Ditebus / Pelunasan (Keluar Gudang)',
          badgeColor: 'blue',
          unitId: existingUnit.id,
          kodeGadai: refNo,
          namaNasabah: custName,
          merkSepeda: existingUnit.merkSepeda || sanitizeText(desc.replace(/^Pinjaman a\/n [^ ]+ /i, '')),
          tglPelunasan: fbr['Tanggal'],
          existingUnit
        });
      }
    });

    // B. Deteksi UPDATE STATUS & GADAI BARU dari Transaksi (menggunakan Status akurat dari laporan)
    uniqueOrders.forEach((ord) => {
      const code = ord._code;
      if (processedNewCodes.has(code) || processedOldCodes.has(code)) return;

      const mappedStatus = ord._mappedStatus;
      if (!mappedStatus) return; // Abaikan status 'inactive' / batal

      const existingUnit = existingMap.get(code);

      if (existingUnit) {
        // Jangan sentuh jika ini hanya kode historis yang sudah diperpanjang ke kode baru
        if (existingUnit.kodeGadai !== code) return;

        if (existingUnit.statusBarang !== mappedStatus) {
          mutations.push({
            type: 'UPDATE_STATUS',
            label: `Perubahan Status (${existingUnit.statusBarang} → ${mappedStatus})`,
            badgeColor: 'violet',
            unitId: existingUnit.id,
            kodeGadai: code,
            namaNasabah: sanitizeText(ord['Nama Customer'] || existingUnit.namaNasabah || ''),
            merkSepeda: sanitizeText(ord['Nama Barang'] || existingUnit.merkSepeda || ''),
            fromStatus: existingUnit.statusBarang,
            toStatus: mappedStatus,
            jatuhTempo: ord['Tanggal Jatuh Tempo'],
            jatuhTempoMs: ord._jatuhTempoMs,
            existingUnit
          });
        }
        return;
      }

      // Unit belum pernah ada di DB: HANYA masukkan yang masih ada di fisik gudang (AKTIF atau LELANG)
      // Data historis yang sudah finish/terjual tidak dimasukkan agar Fisik Gudang tetap akurat
      if (mappedStatus !== 'AKTIF' && mappedStatus !== 'LELANG') return;

      mutations.push({
        type: 'BARU',
        label: mappedStatus === 'LELANG' ? 'Unit Lelang Baru Terdeteksi' : 'Gadai Baru Masuk (Inflow)',
        badgeColor: mappedStatus === 'LELANG' ? 'amber' : 'emerald',
        kodeGadai: code,
        namaNasabah: sanitizeText(ord['Nama Customer'] || ''),
        merkSepeda: sanitizeText(ord['Nama Barang'] || ''),
        pinjaman: ord['Jumlah Pinjaman'],
        tglOrder: ord['Tanggal Order'],
        tglOrderMs: ord._tglOrderMs,
        jatuhTempo: ord['Tanggal Jatuh Tempo'],
        jatuhTempoMs: ord._jatuhTempoMs || (Date.now() + 30 * 24 * 60 * 60 * 1000),
        statusBarang: mappedStatus,
        hargaLelang: mappedStatus === 'LELANG' ? 2500000 : 0,
        batteryLevel: 100
      });
    });

    return {
      success: true,
      mutations,
      counts: {
        total: mutations.length,
        perpanjang: mutations.filter((m) => m.type === 'PERPANJANG').length,
        tebus: mutations.filter((m) => m.type === 'TEBUS').length,
        baru: mutations.filter((m) => m.type === 'BARU').length,
        updateStatus: mutations.filter((m) => m.type === 'UPDATE_STATUS').length
      },
      meta: {
        formatTransaksi: transaksiIsXml ? 'XML' : 'EXCEL',
        formatBukuBesar: bukuBesarFormat,
        transaksiSheet: transParsed.sheetName,
        bukuBesarSheet: bbParsed.sheetName,
        transaksiRowsScanned: transParsed.totalRowsScanned,
        bukuBesarRowsScanned: bbParsed.totalRowsScanned,
        ebikeFoundInFile: uniqueOrders.length,
        parseTimeMs: Date.now() - totalStart
      }
    };
  } catch (err) {
    console.error('Error analyzing report files:', err);
    return {
      success: false,
      error: err?.message || String(err),
      mutations: [],
      counts: { total: 0, perpanjang: 0, tebus: 0, baru: 0, updateStatus: 0 }
    };
  }
}

export const analyzePawnReportFiles = analyzePawnExcelFiles;

/**
 * Terapkan seluruh mutasi hasil sinkronisasi ke Store & Supabase
 */
export async function applyBatchSyncMutations(mutations = []) {
  if (!Array.isArray(mutations) || mutations.length === 0) {
    return { success: false, message: 'Tidak ada mutasi yang dipilih.' };
  }

  let appliedCount = 0;
  const logs = [];

  for (const m of mutations) {
    if (m.type === 'PERPANJANG') {
      if (m.unitId) {
        const res = extendGadaiUnit(
          m.unitId,
          m.newKodeGadai,
          m.jatuhTempoBaruMs,
          m.catatan || `Perpanjangan otomatis dari #${m.oldKodeGadai}`,
          m.targetStatus || 'AKTIF'
        );
        if (res.success) {
          appliedCount++;
          logs.push(`Perpanjang #${m.oldKodeGadai} -> #${m.newKodeGadai}`);
        }
      }
    } else if (m.type === 'TEBUS') {
      if (m.unitId) {
        const res = redeemGadaiUnit(m.unitId, 'Ditebus lunas via sinkronisasi laporan buku besar');
        if (res.success) {
          appliedCount++;
          logs.push(`Tebus #${m.kodeGadai} (${m.namaNasabah})`);
        }
      }
    } else if (m.type === 'UPDATE_STATUS') {
      if (m.unitId) {
        const res = updateUnitStatusFromSync(m.unitId, m.toStatus, {
          jatuhTempoAt: m.jatuhTempoMs,
          notes: `Sinkronisasi status otomatis (${m.fromStatus} -> ${m.toStatus})`
        });
        if (res.success) {
          appliedCount++;
          logs.push(`Update Status #${m.kodeGadai}: ${m.fromStatus} -> ${m.toStatus}`);
        }
      }
    } else if (m.type === 'BARU') {
      const res = createGadaiUnit({
        kodeGadai: m.kodeGadai,
        merkSepeda: m.merkSepeda,
        namaNasabah: m.namaNasabah,
        statusBarang: m.statusBarang || 'AKTIF',
        hargaLelang: m.hargaLelang,
        batteryLevel: 100,
        kondisiBaterai: 'PRIMA',
        catatanBaterai: 'Unit masuk via sinkronisasi laporan gadai',
        jatuhTempoAt: m.jatuhTempoMs,
        lastChargedAt: m.tglOrderMs
      });
      if (res.success) {
        appliedCount++;
        logs.push(`Baru #${m.kodeGadai} [${m.statusBarang || 'AKTIF'}] (${m.merkSepeda})`);
      }
    }
  }

  return {
    success: true,
    appliedCount,
    logs,
    message: `Berhasil menerapkan ${appliedCount} mutasi sepeda listrik ke sistem.`
  };
}
