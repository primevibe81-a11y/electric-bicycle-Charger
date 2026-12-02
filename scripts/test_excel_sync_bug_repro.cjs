/**
 * Skrip Reproduksi Bug Upload / Auto-Sinkronisasi Excel & Perhitungan Status Unit
 * Menggunakan KODE PRODUKSI ASLI (src/services/excelSyncEngine.js & src/services/storage.js)
 * yang di-bundle ke memori dengan esbuild, localStorage mock in-memory, dan 0 koneksi Supabase.
 *
 * TIDAK mengubah kode fitur maupun data live di Supabase.
 */

const assert = require('assert');
const path = require('path');
const fs = require('fs');
const esbuild = require('esbuild');
const XLSX = require('xlsx');

const ROOT = path.resolve(__dirname, '..');

// 1. Setup In-Memory Mock Environment (Terisolasi 100%, tanpa network/Supabase)
const mockStore = {};
global.localStorage = {
  getItem: (k) => (Object.prototype.hasOwnProperty.call(mockStore, k) ? mockStore[k] : null),
  setItem: (k, v) => { mockStore[k] = String(v); },
  removeItem: (k) => { delete mockStore[k]; },
  clear: () => { Object.keys(mockStore).forEach((k) => delete mockStore[k]); }
};
global.window = undefined;
global.navigator = { onLine: false };

function resetStorageWith(units) {
  global.localStorage.clear();
  if (units && units.length > 0) {
    global.localStorage.setItem('ebike_gadai_units_real_v4', JSON.stringify(units));
  } else {
    // Anchor TERJUAL_LELANG agar getStoredUnits() tidak fallback ke SEED_UNITS (66 unit)
    global.localStorage.setItem('ebike_gadai_units_real_v4', JSON.stringify([
      {
        id: 'anchor-empty',
        kodeGadai: 'ANCHOR_000',
        riwayatKodeGadai: [],
        merkSepeda: 'ANCHOR',
        namaNasabah: 'ANCHOR',
        batteryLevel: 100,
        statusBarang: 'TERJUAL_LELANG',
        statusCharger: 'IDLE',
        updatedAt: Date.now()
      }
    ]));
  }
}

// 2. Bundle kode produksi asli ke memori menggunakan esbuild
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
  const code = result.outputFiles[0].text;
  const mod = { exports: {} };
  const fn = new Function('require', 'module', 'exports', '__filename', '__dirname', code);
  fn(require, mod, mod.exports, path.join(ROOT, entryRelPath), path.dirname(path.join(ROOT, entryRelPath)));
  return mod.exports;
}

const excelEngine = loadProdModule('src/services/excelSyncEngine.js');
const storageSvc = loadProdModule('src/services/storage.js');

// Helper KPI persis seperti src/views/LaporanView.jsx baris 114-122
function computeLaporanKpi(units) {
  const realUnits = units.filter((u) => u.id !== 'anchor-empty');
  const aktif = realUnits.filter((u) => u.statusBarang === 'AKTIF').length;
  const lelang = realUnits.filter((u) => u.statusBarang === 'LELANG').length;
  const ditebus = realUnits.filter((u) => u.statusBarang === 'DITEBUS').length;
  const terjual = realUnits.filter((u) => u.statusBarang === 'TERJUAL_LELANG').length;
  return {
    semua: realUnits.length,
    fisikGudang: aktif + lelang,
    aktif,
    lelang,
    ditebus,
    terjual
  };
}

// Helper membuat Workbook ArrayBuffer in-memory
function buildWorkbookArrayBuffer(sheetsSpec) {
  const wb = XLSX.utils.book_new();
  sheetsSpec.forEach(({ name, aoa, json }) => {
    const ws = aoa ? XLSX.utils.aoa_to_sheet(aoa) : XLSX.utils.json_to_sheet(json);
    XLSX.utils.book_append_sheet(wb, ws, name);
  });
  const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
  return buf;
}

function makeOrderRow({
  kode,
  nama,
  barang = 'SEPEDA LISTRIK UWINFLY MERAH',
  status = 'active',
  tglOrder = '01-11-2026 10:00',
  jatuhTempo = '01-12-2026 00:00',
  tglPelunasan = '-',
  pinjaman = 1500000
}) {
  return {
    'Nama Cabang': 'MBG Pasuruan Kota',
    'Nomer Gadai': kode,
    'Nama Customer': nama,
    'Kategori': 'KENDARAAN',
    'Sub Kategori': 'SEPEDA LISTRIK',
    'Nama Barang': barang,
    'Jumlah Pinjaman': pinjaman,
    'Tanggal Order': tglOrder,
    'Tanggal Jatuh Tempo': jatuhTempo,
    'Tanggal Pelunasan': tglPelunasan,
    'Status': status
  };
}

function makeBukuBesarHeaderAoa(fbrRows = []) {
  const aoa = [
    ['PT Makmur Bersama Gadai'],
    ['Cabang : Pasuruan Kota'],
    ['Buku Besar'],
    ['Perk'],
    ['Periode : 01-11-2026 - 30-11-2026'],
    ['11110004', 'Kas PASURUAN', 2026],
    ['Tanggal', 'Nama Customer', 'No Jurnal', 'Ref No', 'Deskripsi', 'Debit', 'Credit', 'Saldo']
  ];
  fbrRows.forEach((f) => {
    aoa.push([
      f.tanggal || '2026-11-10 00:00:00.0',
      f.nama,
      f.noJurnal,
      f.refNo,
      f.deskripsi,
      f.debit || 1000000,
      0,
      70000000
    ]);
  });
  return aoa;
}

function build63CleanOrders() {
  const orders = [];
  for (let i = 1; i <= 36; i++) {
    orders.push(makeOrderRow({
      kode: `26_100${String(i).padStart(3, '0')}`,
      nama: `NASABAH AKTIF ${i}`,
      barang: `SEPEDA LISTRIK UWINFLY TIPE ${i}`,
      status: 'active',
      tglOrder: '15-10-2026 09:00',
      jatuhTempo: '15-11-2026 00:00'
    }));
  }
  orders.push(makeOrderRow({
    kode: '26_0032851',
    nama: 'HADI SUPRIYANTO',
    barang: 'SEPEDA LISTRIK GODA WARNA HIJAU TOSCA',
    status: 'lelang',
    tglOrder: '29-07-2026 15:11',
    jatuhTempo: '28-08-2026 00:00'
  }));
  for (let i = 2; i <= 27; i++) {
    orders.push(makeOrderRow({
      kode: `26_200${String(i).padStart(3, '0')}`,
      nama: `NASABAH LELANG ${i}`,
      barang: `SEPEDA LISTRIK EXOTIC LELANG ${i}`,
      status: 'lelang',
      tglOrder: '01-08-2026 10:00',
      jatuhTempo: '31-08-2026 00:00'
    }));
  }
  return orders;
}

(async () => {
  console.log('========================================================================');
  console.log('🔬 UJI COBA REPRODUKSI BUG UPLOAD / AUTO-SINKRONISASI EXCEL');
  console.log('   Menggunakan modul asli: excelSyncEngine.js & storage.js');
  console.log('========================================================================\n');

  // ========================================================================
  // SKENARIO A: Upload File Excel Multi-Sheet (63 Unit: 36 Aktif, 27 Lelang)
  // ========================================================================
  console.log('--- [SKENARIO A] Upload Excel Multi-Sheet (Ringkasan & Chart | Transaksi Bersih | Buku Besar Bersih) ---');
  resetStorageWith([]);
  const clean63 = build63CleanOrders();

  // Case A1: Sheet 0 adalah "Ringkasan & Chart" (4 baris ringkasan), Sheet 1 "Transaksi Bersih", Sheet 2 "Buku Besar Bersih"
  const multiSheetShort = buildWorkbookArrayBuffer([
    {
      name: 'Ringkasan & Chart',
      aoa: [
        ['RINGKASAN DATA BERSIH E-BIKE'],
        ['Aktif', 36],
        ['Lelang', 27],
        ['Total Fisik', 63]
      ]
    },
    { name: 'Transaksi Bersih', json: clean63 },
    { name: 'Buku Besar Bersih', aoa: makeBukuBesarHeaderAoa([]) }
  ]);

  const resA1 = excelEngine.analyzePawnExcelFiles(multiSheetShort, multiSheetShort, []);
  console.log('  Case A1 (Ringkasan 4 baris sebagai Sheet 0):');
  console.log('    success:', resA1.success, '| error:', resA1.error, '| counts:', resA1.counts);
  assert.strictEqual(resA1.success, false, 'Bug tereproduksi: crash karena raw2[6] undefined saat Sheet 0 < 7 baris');

  // Case A2: Sheet 0 "Ringkasan & Chart" (>= 8 baris)
  const multiSheetLong = buildWorkbookArrayBuffer([
    {
      name: 'Ringkasan & Chart',
      aoa: [
        ['RINGKASAN DATA BERSIH E-BIKE'],
        ['Metrik', 'Jumlah'],
        ['Aktif', 36],
        ['Lelang', 27],
        ['Finish / Lunas', 10],
        ['Terjual', 2],
        ['Fisik Gudang', 63],
        ['Catatan', 'Data bersih hasil audit']
      ]
    },
    { name: 'Transaksi Bersih', json: clean63 },
    { name: 'Buku Besar Bersih', aoa: makeBukuBesarHeaderAoa([]) }
  ]);
  const resA2 = excelEngine.analyzePawnExcelFiles(multiSheetLong, multiSheetLong, []);
  console.log('  Case A2 (Ringkasan 8 baris sebagai Sheet 0):');
  console.log('    success:', resA2.success, '| counts:', resA2.counts, '(Ekspektasi: 63 unit; Aktual: 0 karena Sheet 1 & 2 diabaikan!)');
  assert.strictEqual(resA2.success, true);
  assert.strictEqual(resA2.counts.total, 0, 'Bug tereproduksi: 0 unit terbaca dari multi-sheet karena hanya SheetNames[0] yang dibaca');

  // ========================================================================
  // SKENARIO B: Status active, lelang, finish, barang terjual pada Sheet 0
  // ========================================================================
  console.log('\n--- [SKENARIO B] File Sheet Pertama Berisi 36 active + 27 lelang + 10 finish + 2 barang terjual ---');
  resetStorageWith([]);

  const ordersB = [...clean63];
  // Tambahkan 10 unit finish (termasuk #26_0033051 FATIMATUL AZAHRO)
  ordersB.push(makeOrderRow({
    kode: '26_0033051',
    nama: 'FATIMATUL AZAHRO',
    barang: 'SEPEDA LISTRIK EXOTIC KECIL HIJAU TOSKA',
    status: 'finish',
    tglOrder: '05-08-2026 11:00',
    jatuhTempo: '04-09-2026 00:00',
    tglPelunasan: '04-09-2026 14:20'
  }));
  for (let i = 2; i <= 10; i++) {
    ordersB.push(makeOrderRow({
      kode: `26_300${String(i).padStart(3, '0')}`,
      nama: `NASABAH FINISH ${i}`,
      barang: `SEPEDA LISTRIK SELIS FINISH ${i}`,
      status: 'finish',
      tglOrder: '01-08-2026 10:00',
      jatuhTempo: '31-08-2026 00:00',
      tglPelunasan: '28-08-2026 12:00'
    }));
  }
  // Tambahkan 2 unit barang terjual
  for (let i = 1; i <= 2; i++) {
    ordersB.push(makeOrderRow({
      kode: `26_400${String(i).padStart(3, '0')}`,
      nama: `NASABAH TERJUAL ${i}`,
      barang: `SEPEDA LISTRIK GODA TERJUAL ${i}`,
      status: 'barang terjual',
      tglOrder: '01-07-2026 10:00',
      jatuhTempo: '31-07-2026 00:00',
      tglPelunasan: '10-09-2026 15:00'
    }));
  }

  const bufTransB = buildWorkbookArrayBuffer([{ name: 'Rekap Transaksi', json: ordersB }]);
  const bufLedgerEmpty = buildWorkbookArrayBuffer([{ name: 'Buku Besar', aoa: makeBukuBesarHeaderAoa([]) }]);

  const resB = excelEngine.analyzePawnExcelFiles(bufTransB, bufLedgerEmpty, []);
  console.log('  Hasil analisis Skenario B:', resB.counts);
  assert.strictEqual(resB.counts.baru, 75, 'Bug tereproduksi: seluruh 75 baris (termasuk lelang & finish & terjual) dianggap BARU!');

  await excelEngine.applyBatchSyncMutations(resB.mutations);
  const storedAfterB = storageSvc.getStoredUnits();
  const kpiB = computeLaporanKpi(storedAfterB);

  const unitHadiB = storedAfterB.find((u) => u.kodeGadai === '26_0032851');
  const unitFatimB = storedAfterB.find((u) => u.kodeGadai === '26_0033051');

  console.log('  KPI LaporanView Setelah Apply Skenario B:', kpiB);
  console.log('    Ekspektasi -> Fisik Gudang: 63 (Aktif: 36, Lelang: 27, Ditebus: 10, Terjual: 2)');
  console.log('    Aktual     -> Fisik Gudang:', kpiB.fisikGudang, `(Aktif: ${kpiB.aktif}, Lelang: ${kpiB.lelang}, Ditebus: ${kpiB.ditebus})`);
  console.log('  Sample #26_0032851 (status Excel: lelang) -> statusBarang di app:', unitHadiB.statusBarang);
  console.log('  Sample #26_0033051 (status Excel: finish) -> statusBarang di app:', unitFatimB.statusBarang);

  // Cek apakah jatuhTempoAt sesuai Excel (28-08-2026) atau tertimpa +30 hari dari sekarang
  const expectedJtHadi = new Date(2026, 7, 28, 0, 0).getTime();
  console.log('  Sample #26_0032851 jatuhTempoAt:', new Date(unitHadiB.jatuhTempoAt).toISOString().slice(0, 10), '(Seharusnya 2026-08-28!)');

  assert.strictEqual(kpiB.fisikGudang, 75);
  assert.strictEqual(kpiB.aktif, 75);
  assert.strictEqual(kpiB.lelang, 0);
  assert.strictEqual(unitHadiB.statusBarang, 'AKTIF');
  assert.strictEqual(unitFatimB.statusBarang, 'AKTIF');
  assert.notStrictEqual(unitHadiB.jatuhTempoAt, expectedJtHadi);

  // ========================================================================
  // SKENARIO C: Upload Ulang File yang Sama, Duplikat Intra-File, & Reconcile
  // ========================================================================
  console.log('\n--- [SKENARIO C] Upload Ulang File Sama, Duplikat dalam 1 File, FBR Berulang, & Reconcile ID ---');

  // C1: Upload ulang file yang sama (tanpa FBR)
  const resC1 = excelEngine.analyzePawnExcelFiles(bufTransB, bufLedgerEmpty, storageSvc.getStoredUnits());
  console.log('  C1 (Upload ulang file Transaksi yang sama tanpa FBR): mutations =', resC1.counts.total);
  assert.strictEqual(resC1.counts.total, 0, 'Jika kodeGadai persis sama dan tanpa FBR, existingMap menahan duplikasi');

  // C2: File Excel berisi 2 baris Nomer Gadai identik
  const dupRows = [
    makeOrderRow({ kode: '26_9990001', nama: 'DUPLIKAT NASABAH', status: 'active' }),
    makeOrderRow({ kode: '26_9990001', nama: 'DUPLIKAT NASABAH', status: 'active' })
  ];
  const bufDupTrans = buildWorkbookArrayBuffer([{ name: 'Rekap Transaksi', json: dupRows }]);
  const resC2 = excelEngine.analyzePawnExcelFiles(bufDupTrans, bufLedgerEmpty, []);
  console.log('  C2 (2 baris Nomer Gadai sama dalam 1 file): counts.baru =', resC2.counts.baru, '(Ekspektasi: 1; Aktual: 2!)');
  assert.strictEqual(resC2.counts.baru, 2, 'Bug tereproduksi: tidak ada deduplikasi intra-file pada loop B (ebikeOrders)');

  // C3: Upload ulang file dengan FBR historis (tidak idempoten!)
  resetStorageWith([
    {
      id: 'unit-26_0035787',
      kodeGadai: '26_0035787',
      riwayatKodeGadai: [],
      merkSepeda: 'U WINFLY MERAH',
      namaNasabah: 'HATNA SARI',
      batteryLevel: 100,
      statusBarang: 'AKTIF',
      statusCharger: 'IDLE',
      kondisiBaterai: 'PRIMA',
      catatanBaterai: '',
      jatuhTempoAt: Date.now() + 30 * 86400000,
      updatedAt: Date.now()
    }
  ]);
  const bufTransC3 = buildWorkbookArrayBuffer([
    {
      name: 'Rekap Transaksi',
      json: [
        makeOrderRow({ kode: '26_0035787', nama: 'HATNA SARI', barang: 'SEPEDA LISTRIK U WINFLY MERAH', status: 'finish' }),
        makeOrderRow({ kode: '26_0038119', nama: 'HATNA SARI', barang: 'SEPEDA LISTRIK U WINFLY MERAH', status: 'active' })
      ]
    }
  ]);
  const bufLedgerC3 = buildWorkbookArrayBuffer([
    {
      name: 'Buku Besar',
      aoa: makeBukuBesarHeaderAoa([
        {
          nama: 'HATNA SARI',
          noJurnal: 'FBR261000050',
          refNo: '26_0031329',
          deskripsi: 'Pinjaman a/n HATNA SARI SEPEDA LISTRIK U WINFLY MERAH'
        },
        {
          nama: 'HATNA SARI',
          noJurnal: 'FBR261100100',
          refNo: '26_0035787',
          deskripsi: 'Pinjaman a/n HATNA SARI SEPEDA LISTRIK U WINFLY MERAH'
        }
      ])
    }
  ]);
  // Upload 1
  const resC3_run1 = excelEngine.analyzePawnExcelFiles(bufTransC3, bufLedgerC3, storageSvc.getStoredUnits());
  await excelEngine.applyBatchSyncMutations(resC3_run1.mutations);
  const afterRun1 = storageSvc.getStoredUnits().find((u) => u.id === 'unit-26_0035787');
  // Upload 2 (FILE YANG SAMA PERSIS!)
  const resC3_run2 = excelEngine.analyzePawnExcelFiles(bufTransC3, bufLedgerC3, storageSvc.getStoredUnits());
  await excelEngine.applyBatchSyncMutations(resC3_run2.mutations);
  const afterRun2 = storageSvc.getStoredUnits().find((u) => u.id === 'unit-26_0035787');

  console.log('  C3 (Upload ulang file FBR historis yang sama 2x berturut-turut):');
  console.log('    Upload #1 mutations:', resC3_run1.counts.total, '-> kodeGadai:', afterRun1.kodeGadai, '| riwayat len:', afterRun1.riwayatKodeGadai.length);
  console.log('    Upload #2 mutations:', resC3_run2.counts.total, '-> kodeGadai:', afterRun2.kodeGadai, '| riwayat len:', afterRun2.riwayatKodeGadai.length);
  assert.strictEqual(resC3_run2.counts.perpanjang, 1, 'Bug tereproduksi: upload kedua memicu PERPANJANG lagi (rollback & duplikasi riwayat)!');
  assert.strictEqual(afterRun2.kodeGadai, '26_0035787', 'Bug tereproduksi: kodeGadai mundur ke 26_0035787!');
  assert.strictEqual(afterRun2.riwayatKodeGadai.length, 3, 'Bug tereproduksi: riwayatKodeGadai membengkak menjadi 3 (ping-pong non-idempoten) pada upload ulang!');

  // C4: reconcileUnits memicu duplikasi kodeGadai ketika ID berbeda
  const localForRec = [
    { id: 'unit-26_0038042', kodeGadai: '26_0038042', statusBarang: 'AKTIF', namaNasabah: 'ROHMAT', updatedAt: 1000 }
  ];
  const remoteForRec = [
    { id: 'unit-1794278071000-123', kodeGadai: '26_0038042', statusBarang: 'AKTIF', namaNasabah: 'ROHMAT', updatedAt: 2000 }
  ];
  const reconciledC4 = storageSvc.reconcileUnits(localForRec, remoteForRec);
  console.log('  C4 (reconcileUnits dengan id berbeda tapi kodeGadai sama): total rows =', reconciledC4.length, '(Seharusnya: 1; Aktual: 2!)');
  assert.strictEqual(reconciledC4.length, 2, 'Bug tereproduksi: reconcileUnits hanya deduplikasi berdasar id, bukan kodeGadai!');

  // ========================================================================
  // SKENARIO D: Reproduksi Eksak Bug #26_0032851, #26_0033387, HATNA SARI, & #26_0033051
  // ========================================================================
  console.log('\n--- [SKENARIO D] Reproduksi Kasus Nyata #26_0032851 (LELANG->AKTIF), #26_0033387 (DITEBUS->AKTIF), & #26_0033051 (finish->AKTIF) ---');
  const realUnitsText = fs.readFileSync(path.join(ROOT, 'src/data/realUnits.js'), 'utf8');
  const seedUnits = JSON.parse(realUnitsText.match(/export const REAL_EXCEL_UNITS = (\[[\s\S]*\]);/)[1]);
  const targetSubset = seedUnits.filter((u) =>
    ['26_0032851', '26_0033387', '26_0038119'].includes(u.kodeGadai)
  );
  resetStorageWith(targetSubset);

  const transD = [
    // Akad aktif/lelang yang sudah ada di seed
    makeOrderRow({ kode: '26_0032851', nama: 'HADI SUPRIYANTO', barang: 'SEPEDA LISTRIK GODA WARNA HIJAU TOSCA', status: 'lelang', tglOrder: '29-07-2026 15:11', jatuhTempo: '28-08-2026 00:00' }),
    // Akad lama sebelum 26_0032851
    makeOrderRow({ kode: '26_0031067', nama: 'HADI SUPRIYANTO', barang: 'SEPEDA LISTRIK GODA WARNA HIJAU TOSCA', status: 'finish', tglOrder: '29-06-2026 10:00', jatuhTempo: '29-07-2026 00:00' }),
    // Siti Kusmawati (sudah DITEBUS di seed)
    makeOrderRow({ kode: '26_0033387', nama: 'SITI KUSMAWATI', barang: 'SEPEDA LISTRIK U-WINFLY HITAM', status: 'finish', tglOrder: '08-08-2026 10:00', jatuhTempo: '07-09-2026 00:00' }),
    // Hatna Sari akad lama (26_0035787) dan akad baru (26_0038119)
    makeOrderRow({ kode: '26_0035787', nama: 'HATNA SARI', barang: 'SEPEDA LISTRIK U WINFLY MERAH', status: 'finish', tglOrder: '23-09-2026 10:00', jatuhTempo: '23-10-2026 00:00' }),
    makeOrderRow({ kode: '26_0038119', nama: 'HATNA SARI', barang: 'SEPEDA LISTRIK U WINFLY MERAH', status: 'active', tglOrder: '03-11-2026 20:14', jatuhTempo: '04-12-2026 00:00' }),
    // Fatimatul Azahro (#26_0033051 - sudah finish lunas 04-09-2026)
    makeOrderRow({ kode: '26_0033051', nama: 'FATIMATUL AZAHRO', barang: 'SEPEDA LISTRIK EXOTIC KECIL HIJAU TOSKA', status: 'finish', tglOrder: '05-08-2026 11:00', jatuhTempo: '04-09-2026 00:00', tglPelunasan: '04-09-2026 14:20' }),
    // Kasus tambahan: akad baru dengan merk tanpa kata 'SEPEDA' di deskripsi FBR
    makeOrderRow({ kode: '26_0099999', nama: 'BUDI SANTOSO', barang: 'SEPEDA LISTRIK GODA MONKEY', status: 'active' })
  ];
  const ledgerD = makeBukuBesarHeaderAoa([
    { nama: 'HADI SUPRIYANTO', noJurnal: 'FBR260700011', refNo: '26_0031067', deskripsi: 'Pinjaman a/n HADI SUPRIYANTO SEPEDA LISTRIK GODA WARNA HIJAU TOSCA' },
    { nama: 'SITI KUSMAWATI', noJurnal: 'FBR260800022', refNo: '26_0025963', deskripsi: 'Pinjaman a/n SITI KUSMAWATI SEPEDA LISTRIK U-WINFLY HITAM' },
    { nama: 'HATNA SARI', noJurnal: 'FBR261000033', refNo: '26_0029615', deskripsi: 'Pinjaman a/n HATNA SARI SEPEDA LISTRIK U WINFLY MERAH' },
    // FBR dengan deskripsi tanpa kata "SEPEDA" (hanya "GODA MONKEY") -> bukti bug isElectricBicycle
    { nama: 'BUDI SANTOSO', noJurnal: 'FBR261100044', refNo: '26_0099999', deskripsi: 'Pinjaman a/n BUDI SANTOSO GODA MONKEY' }
  ]);

  const bufTransD = buildWorkbookArrayBuffer([{ name: 'Rekap Transaksi', json: transD }]);
  const bufLedgerD = buildWorkbookArrayBuffer([{ name: 'Buku Besar', aoa: ledgerD }]);

  const resD = excelEngine.analyzePawnExcelFiles(bufTransD, bufLedgerD, storageSvc.getStoredUnits());
  console.log('  Hasil analisis Skenario D:', resD.counts);
  await excelEngine.applyBatchSyncMutations(resD.mutations);

  const afterD = storageSvc.getStoredUnits();
  const hadiD = afterD.find((u) => u.id === 'unit-26_0032851');
  const sitiD = afterD.find((u) => u.id === 'unit-26_0033387');
  const hatnaD = afterD.find((u) => u.id === 'unit-26_0035787');
  const fatimD = afterD.find((u) => u.kodeGadai === '26_0033051');
  const budiFbrIgnored = !resD.mutations.some((m) => m.type === 'TEBUS' && m.kodeGadai === '26_0099999');

  console.log('  1) #26_0032851 (HADI SUPRIYANTO):');
  console.log('     Status awal: LELANG -> Status sesudah:', hadiD.statusBarang, '| kodeGadai:', hadiD.kodeGadai);
  console.log('     riwayatKodeGadai[0]:', JSON.stringify(hadiD.riwayatKodeGadai[0]));
  console.log('  2) #26_0033387 (SITI KUSMAWATI):');
  console.log('     Status awal: DITEBUS -> Status sesudah:', sitiD.statusBarang);
  console.log('  3) #26_0038119 (HATNA SARI):');
  console.log('     Kode awal: 26_0038119 -> Kode sesudah:', hatnaD.kodeGadai, '(MUNDUR ke akad finish lama!)');
  console.log('  4) #26_0033051 (FATIMATUL AZAHRO, status Excel: finish):');
  console.log('     Status sesudah:', fatimD.statusBarang, '| id:', fatimD.id);
  console.log('  5) FBR tanpa kata "SEPEDA" ("Pinjaman a/n BUDI SANTOSO GODA MONKEY"):');
  console.log('     Diabaikan sebagai TEBUS oleh isElectricBicycle?', budiFbrIgnored);

  assert.strictEqual(hadiD.statusBarang, 'AKTIF');
  assert.strictEqual(hadiD.riwayatKodeGadai[0].kodeGadaiLama, '26_0032851');
  assert.strictEqual(sitiD.statusBarang, 'AKTIF');
  assert.strictEqual(hatnaD.kodeGadai, '26_0035787');
  assert.strictEqual(fatimD.statusBarang, 'AKTIF');
  assert.strictEqual(budiFbrIgnored, true);

  console.log('\n========================================================================');
  console.log('✅ SEMUA SKENARIO REPRODUKSI BUG BERHASIL DIEKSEKUSI & TERBUKTI 100%!');
  console.log('========================================================================');
})();
