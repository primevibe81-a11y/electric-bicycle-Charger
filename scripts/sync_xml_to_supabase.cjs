/**
 * One-Time / On-Demand Clean Sync: XML Downloads -> Supabase (gadai_units) & src/data/realUnits.js
 * Membersihkan 143 baris kotor di Supabase menjadi tepat 63 unit bersih (36 AKTIF, 27 LELANG)
 * sesuai file Transaksi XML terbaru, sambil mempertahankan metadata operasional gudang.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const esbuild = require('esbuild');
const { createClient } = require('@supabase/supabase-js');

const ROOT = path.resolve(__dirname, '..');
const SUPABASE_URL = 'https://myfoyievvukgdaixprsr.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im15Zm95aWV2dnVrZ2RhaXhwcnNyIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTM1ODY2MTUsImV4cCI6MjEwOTE2MjYxNX0.ysjMzvJmo8y1JAGk9NRNUkUv5tmec1LkR0YfoMCMtuI';
const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

// Setup stub minimal untuk memuat modul produksi via esbuild
const mockStore = {};
global.localStorage = {
  getItem: (k) => (Object.prototype.hasOwnProperty.call(mockStore, k) ? mockStore[k] : null),
  setItem: (k, v) => { mockStore[k] = String(v); },
  removeItem: (k) => { delete mockStore[k]; }
};
global.window = undefined;
global.navigator = { onLine: false };

function loadProdModule(entryRelPath) {
  const result = esbuild.buildSync({
    entryPoints: [path.join(ROOT, entryRelPath)],
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    external: ['xlsx', '@supabase/supabase-js'],
    define: {
      'import.meta.env.VITE_SUPABASE_URL': '""',
      'import.meta.env.VITE_SUPABASE_ANON_KEY': '""',
      'import.meta.env.PROD': 'false',
      'import.meta.env.DEV': 'true'
    }
  });
  const mod = { exports: {} };
  const fn = new Function('require', 'module', 'exports', '__filename', '__dirname', result.outputFiles[0].text);
  fn(require, mod, mod.exports, path.join(ROOT, entryRelPath), path.dirname(path.join(ROOT, entryRelPath)));
  return mod.exports;
}

const xmlParser = loadProdModule('src/services/xmlReportParser.js');
const excelEngine = loadProdModule('src/services/excelSyncEngine.js');

function cleanMerkSepeda(rawMerk) {
  const s = String(rawMerk || '').trim().replace(/\s+/g, ' ');
  const stripped = s.replace(/^SEPEDA\s+LISTRIK\s+/i, '').trim();
  return stripped || s || 'SEPEDA LISTRIK';
}

function isAutoSyncNote(note) {
  const s = String(note || '').trim();
  if (!s) return true;
  return /sinkronisasi|perpanjangan\s+(otomatis|aktif|dari)|ditebus\s+lunas\s+oleh\s+nasabah|unit\s+baru\s+masuk\s+gadai/i.test(s);
}

function cleanHistoryArray(arr, currentKode) {
  if (!Array.isArray(arr)) return [];
  const seen = new Set();
  return arr.filter((entry) => {
    const oldCode = typeof entry === 'string' ? entry.trim() : String(entry?.kodeGadaiLama || '').trim();
    if (!oldCode || oldCode === '-' || oldCode === currentKode || seen.has(oldCode)) {
      return false;
    }
    seen.add(oldCode);
    return true;
  });
}

(async () => {
  console.log('=== SINKRONISASI BERSIH XML -> SUPABASE & REAL_EXCEL_UNITS ===\n');

  const dlDir = path.join(os.homedir(), 'Downloads');
  const transXmlPath = path.join(dlDir, 'Transaksi 01-05-2026 - 02-12-2026.xml');
  if (!fs.existsSync(transXmlPath)) {
    console.error('❌ File XML Transaksi tidak ditemukan di:', transXmlPath);
    process.exit(1);
  }

  console.log('1. Membaca & memindai XML:', path.basename(transXmlPath));
  const transXml = fs.readFileSync(transXmlPath, 'utf8');
  const parsed = xmlParser.parseTransaksiXml(transXml, excelEngine.isElectricBicycle);

  // Deduplikasi berdasarkan Nomer Gadai & saring hanya unit fisik gudang (AKTIF & LELANG)
  const xmlPhysicalMap = new Map();
  parsed.rows.forEach((r) => {
    const code = String(r['Nomer Gadai'] || '').trim();
    if (!code) return;
    const status = excelEngine.mapReportStatusToBarang(r['Status'], r['Tanggal Pelunasan']);
    if (status !== 'AKTIF' && status !== 'LELANG') return;

    const tglOrderMs = excelEngine.parseIndoDateToTimestamp(r['Tanggal Order']);
    const existing = xmlPhysicalMap.get(code);
    if (!existing || (tglOrderMs || 0) > (existing._tglOrderMs || 0)) {
      xmlPhysicalMap.set(code, { ...r, _statusBarang: status, _tglOrderMs: tglOrderMs });
    }
  });

  const targetOrders = Array.from(xmlPhysicalMap.values());
  const xmlAktif = targetOrders.filter((r) => r._statusBarang === 'AKTIF').length;
  const xmlLelang = targetOrders.filter((r) => r._statusBarang === 'LELANG').length;
  console.log(`   ✓ Terdeteksi ${targetOrders.length} unit fisik di XML (AKTIF: ${xmlAktif}, LELANG: ${xmlLelang}) dalam ${parsed.parseTimeMs} ms`);
  assert.strictEqual(targetOrders.length, 63, 'Jumlah unit fisik XML harus tepat 63!');
  assert.strictEqual(xmlAktif, 36, 'Jumlah AKTIF XML harus tepat 36!');
  assert.strictEqual(xmlLelang, 27, 'Jumlah LELANG XML harus tepat 27!');

  console.log('\n2. Mengambil data saat ini dari Supabase (gadai_units) untuk preservasi metadata...');
  const { data: currentDbRows, error: fetchErr } = await supabase.from('gadai_units').select('*');
  if (fetchErr) {
    console.error('❌ Gagal membaca Supabase:', fetchErr);
    process.exit(1);
  }
  console.log(`   ✓ Ditemukan ${currentDbRows.length} baris di Supabase saat ini.`);

  const dbByCode = new Map();
  const dbByCust = new Map();
  currentDbRows.forEach((row) => {
    dbByCode.set(row.kode_gadai, row);
    const custKey = String(row.nama_nasabah || '').trim().toUpperCase();
    if (custKey) {
      if (!dbByCust.has(custKey)) dbByCust.set(custKey, []);
      dbByCust.get(custKey).push(row);
    }
  });

  const now = Date.now();
  const cleanDbPayloads = targetOrders.map((ord) => {
    const code = String(ord['Nomer Gadai']).trim();
    const namaNasabah = String(ord['Nama Customer'] || '').trim();
    const merkSepeda = cleanMerkSepeda(ord['Nama Barang']);
    const statusBarang = ord._statusBarang;
    const tglOrderMs = ord._tglOrderMs || now;
    const jatuhTempoAt =
      excelEngine.parseIndoDateToTimestamp(ord['Tanggal Jatuh Tempo']) ||
      (tglOrderMs + 30 * 24 * 60 * 60 * 1000);

    const matchedDb = dbByCode.get(code);
    const custKey = namaNasabah.toUpperCase();
    const custDbRows = (dbByCust.get(custKey) || [])
      .filter((r) => r.kode_gadai !== code)
      .sort((a, b) => (Number(b.updated_at) || 0) - (Number(a.updated_at) || 0));

    if (matchedDb) {
      const preservedCatatan = !isAutoSyncNote(matchedDb.catatan_baterai) ? String(matchedDb.catatan_baterai).trim() : '';
      const preservedHargaLelang = Number(matchedDb.harga_lelang) > 0
        ? Number(matchedDb.harga_lelang)
        : (statusBarang === 'LELANG' ? 2500000 : 0);

      return {
        id: `unit-${code}`,
        kode_gadai: code,
        riwayat_kode_gadai: cleanHistoryArray(matchedDb.riwayat_kode_gadai, code),
        merk_sepeda: merkSepeda,
        nama_nasabah: namaNasabah,
        battery_level: Number(matchedDb.battery_level) || 100,
        status_barang: statusBarang,
        status_charger: matchedDb.status_charger || 'IDLE',
        charge_start_at: matchedDb.charge_start_at || null,
        charge_end_at: matchedDb.charge_end_at || null,
        queued_at: matchedDb.queued_at || null,
        last_charged_at: Number(matchedDb.last_charged_at) || tglOrderMs,
        jatuh_tempo_at: jatuhTempoAt,
        harga_lelang: preservedHargaLelang,
        updated_at: now,
        charge_duration_ms: Number(matchedDb.charge_duration_ms) || 10800000,
        kondisi_baterai: matchedDb.kondisi_baterai || 'PRIMA',
        catatan_baterai: preservedCatatan
      };
    }

    // Cek apakah nasabah punya akad sebelumnya (renewal) di DB lama
    const latestPrev = custDbRows[0] || null;
    if (latestPrev) {
      const prevNote = !isAutoSyncNote(latestPrev.catatan_baterai) ? String(latestPrev.catatan_baterai).trim() : '';
      const prevLastCharged = Number(latestPrev.last_charged_at) || 0;
      const lastChargedAt = prevLastCharged > tglOrderMs ? prevLastCharged : tglOrderMs;

      return {
        id: `unit-${code}`,
        kode_gadai: code,
        riwayat_kode_gadai: [
          {
            kodeGadaiLama: latestPrev.kode_gadai,
            tglPerpanjang: tglOrderMs,
            catatanLama: prevNote || 'Kondisi normal pada akad sebelumnya.',
            kondisiBateraiLama: latestPrev.kondisi_baterai || 'PRIMA',
            catatanPerpanjangan: `Perpanjangan dari nomor lama #${latestPrev.kode_gadai}`
          }
        ],
        merk_sepeda: merkSepeda,
        nama_nasabah: namaNasabah,
        battery_level: 100,
        status_barang: statusBarang,
        status_charger: 'IDLE',
        charge_start_at: null,
        charge_end_at: null,
        queued_at: null,
        last_charged_at: lastChargedAt,
        jatuh_tempo_at: jatuhTempoAt,
        harga_lelang: statusBarang === 'LELANG' ? 2500000 : 0,
        updated_at: now,
        charge_duration_ms: 10800000,
        kondisi_baterai: latestPrev.kondisi_baterai && latestPrev.kondisi_baterai !== 'PRIMA'
          ? latestPrev.kondisi_baterai
          : 'PRIMA',
        catatan_baterai: prevNote
      };
    }

    // Nasabah baru murni
    return {
      id: `unit-${code}`,
      kode_gadai: code,
      riwayat_kode_gadai: [],
      merk_sepeda: merkSepeda,
      nama_nasabah: namaNasabah,
      battery_level: 100,
      status_barang: statusBarang,
      status_charger: 'IDLE',
      charge_start_at: null,
      charge_end_at: null,
      queued_at: null,
      last_charged_at: tglOrderMs,
      jatuh_tempo_at: jatuhTempoAt,
      harga_lelang: statusBarang === 'LELANG' ? 2500000 : 0,
      updated_at: now,
      charge_duration_ms: 10800000,
      kondisi_baterai: 'PRIMA',
      catatan_baterai: ''
    };
  });

  // 3. Hapus seluruh baris yang ID-nya tidak termasuk 63 target ID deterministik
  const targetIdsSet = new Set(cleanDbPayloads.map((u) => u.id));
  const idsToDelete = currentDbRows.map((r) => r.id).filter((id) => !targetIdsSet.has(id));

  console.log(`\n3. Menghapus ${idsToDelete.length} baris kotor/usang (termasuk ID acak & akad finish) dari Supabase...`);
  if (idsToDelete.length > 0) {
    for (let i = 0; i < idsToDelete.length; i += 40) {
      const batchIds = idsToDelete.slice(i, i + 40);
      const { error: delErr } = await supabase.from('gadai_units').delete().in('id', batchIds);
      if (delErr) {
        console.error('❌ Supabase menolak operasi DELETE:', delErr);
        process.exit(1);
      }
    }
    console.log(`   ✓ ${idsToDelete.length} baris usang berhasil dihapus.`);
  }

  // 4. Upsert 63 baris bersih dalam batch 25
  console.log('\n4. Meng-upsert 63 unit bersih ke Supabase...');
  for (let i = 0; i < cleanDbPayloads.length; i += 25) {
    const batch = cleanDbPayloads.slice(i, i + 25);
    const { error: upErr } = await supabase.from('gadai_units').upsert(batch, { onConflict: 'id' });
    if (upErr) {
      console.error(`❌ Gagal upsert batch ${i}:`, upErr);
      process.exit(1);
    }
    console.log(`   ✓ Batch ${i + 1} - ${Math.min(i + 25, cleanDbPayloads.length)} tersinkron.`);
  }

  // 5. Verifikasi akhir langsung dari Supabase
  console.log('\n5. Verifikasi akhir langsung dari Supabase...');
  const { data: verifiedRows, error: verErr } = await supabase.from('gadai_units').select('*');
  if (verErr) {
    console.error('❌ Gagal verifikasi query:', verErr);
    process.exit(1);
  }

  const finalCounts = {
    total: verifiedRows.length,
    AKTIF: verifiedRows.filter((u) => u.status_barang === 'AKTIF').length,
    LELANG: verifiedRows.filter((u) => u.status_barang === 'LELANG').length,
    DITEBUS: verifiedRows.filter((u) => u.status_barang === 'DITEBUS').length,
    TERJUAL_LELANG: verifiedRows.filter((u) => u.status_barang === 'TERJUAL_LELANG').length
  };
  console.log('   📊 Komposisi Final Supabase:', finalCounts);

  assert.strictEqual(finalCounts.total, 63, 'Total baris Supabase harus tepat 63!');
  assert.strictEqual(finalCounts.AKTIF, 36, 'Total AKTIF harus tepat 36!');
  assert.strictEqual(finalCounts.LELANG, 27, 'Total LELANG harus tepat 27!');
  assert.strictEqual(finalCounts.DITEBUS, 0, 'Total DITEBUS harus 0!');

  const hadi = verifiedRows.find((u) => u.kode_gadai === '26_0032851');
  assert.ok(hadi, '#26_0032851 harus ada');
  assert.strictEqual(hadi.status_barang, 'LELANG', '#26_0032851 harus berstatus LELANG');
  assert.strictEqual(
    (hadi.riwayat_kode_gadai || []).some((r) => r.kodeGadaiLama === '26_0032851'),
    false,
    '#26_0032851 tidak boleh memiliki self-overwrite di riwayat'
  );

  const fatim = verifiedRows.find((u) => u.kode_gadai === '26_0033051');
  assert.strictEqual(fatim, undefined, '#26_0033051 (finish) tidak boleh ada di Supabase');

  const supartin = verifiedRows.find((u) => u.kode_gadai === '26_0036531');
  assert.ok(supartin, '#26_0036531 (SUPARTIN) harus ada');
  assert.strictEqual(supartin.kondisi_baterai, 'RUSAK_TOTAL', 'Metadata kondisi baterai SUPARTIN harus tetap RUSAK_TOTAL');

  const misCat = verifiedRows.find((u) => u.kode_gadai === '26_0038367');
  assert.ok(misCat, '#26_0038367 harus ada');
  assert.strictEqual(misCat.status_barang, 'AKTIF', '#26_0038367 harus AKTIF');

  // 6. Tulis ulang src/data/realUnits.js dalam format camelCase model aplikasi
  console.log('\n6. Memperbarui src/data/realUnits.js sesuai 63 unit bersih...');
  const camelUnits = verifiedRows
    .map((row) => ({
      id: row.id,
      kodeGadai: row.kode_gadai,
      riwayatKodeGadai: Array.isArray(row.riwayat_kode_gadai) ? row.riwayat_kode_gadai : [],
      merkSepeda: row.merk_sepeda,
      namaNasabah: row.nama_nasabah,
      batteryLevel: Number(row.battery_level) ?? 100,
      statusBarang: row.status_barang,
      statusCharger: row.status_charger,
      chargeStartAt: row.charge_start_at ? Number(row.charge_start_at) : null,
      chargeEndAt: row.charge_end_at ? Number(row.charge_end_at) : null,
      chargeDurationMs: row.charge_duration_ms ? Number(row.charge_duration_ms) : 10800000,
      kondisiBaterai: row.kondisi_baterai || 'PRIMA',
      catatanBaterai: row.catatan_baterai || '',
      queuedAt: row.queued_at ? Number(row.queued_at) : null,
      lastChargedAt: row.last_charged_at ? Number(row.last_charged_at) : null,
      jatuhTempoAt: row.jatuh_tempo_at ? Number(row.jatuh_tempo_at) : null,
      hargaLelang: Number(row.harga_lelang) || 0,
      updatedAt: Number(row.updated_at) || now
    }))
    .sort((a, b) => a.kodeGadai.localeCompare(b.kodeGadai));

  const fileContent =
    `// Data Real Tersinkronisasi per 02-12-2026 (63 unit: 36 Aktif, 27 Lelang)\n` +
    `export const REAL_EXCEL_UNITS = ${JSON.stringify(camelUnits, null, 2)};\n`;

  fs.writeFileSync(path.join(ROOT, 'src/data/realUnits.js'), fileContent, 'utf8');
  console.log('   ✓ src/data/realUnits.js berhasil diperbarui dengan 63 unit bersih.');
  console.log('\n🎉 SINKRONISASI SUPABASE & SEED SELESAI 100% AKURAT!');
})();
