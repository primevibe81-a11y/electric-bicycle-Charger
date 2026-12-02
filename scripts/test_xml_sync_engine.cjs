/**
 * Automated Test Suite: XML & Excel Auto-Sync Engine + Security + Accuracy
 * Menguji modul produksi asli via esbuild:
 * - src/services/xmlReportParser.js
 * - src/services/security.js
 * - src/services/excelSyncEngine.js
 * - src/services/storage.js
 * Serta menguji langsung terhadap 2 file XML nyata di Downloads.
 */

const assert = require('assert');
const path = require('path');
const fs = require('fs');
const os = require('os');
const esbuild = require('esbuild');

const ROOT = path.resolve(__dirname, '..');

// In-memory mock environment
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
    global.localStorage.setItem('ebike_gadai_units_real_v5', JSON.stringify(units));
  } else {
    global.localStorage.setItem('ebike_gadai_units_real_v5', JSON.stringify([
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

const xmlParser = loadProdModule('src/services/xmlReportParser.js');
const securitySvc = loadProdModule('src/services/security.js');
const excelEngine = loadProdModule('src/services/excelSyncEngine.js');
const storageSvc = loadProdModule('src/services/storage.js');

let passed = 0;
let total = 0;

function test(name, fn) {
  total++;
  try {
    fn();
    console.log(`  ✅ PASS: ${name}`);
    passed++;
  } catch (err) {
    console.error(`  ❌ FAIL: ${name}`);
    console.error(`     ${err.message}`);
  }
}

async function asyncTest(name, fn) {
  total++;
  try {
    await fn();
    console.log(`  ✅ PASS: ${name}`);
    passed++;
  } catch (err) {
    console.error(`  ❌ FAIL: ${name}`);
    console.error(`     ${err.message}`);
  }
}

(async () => {
  console.log('🧪 Memulai Test Suite: XML & Excel Sync Engine...\n');

  // 1. Validasi File & XXE Security
  console.log('--- 1. Validasi Unggahan File & Perlindungan XXE ---');
  test('validateSpreadsheetFile menerima XML 20 MB dan menolak XML > 50 MB', () => {
    const okXml = securitySvc.validateSpreadsheetFile({ name: 'Transaksi.xml', size: 20 * 1024 * 1024, type: 'text/xml' });
    assert.strictEqual(okXml.valid, true);

    const okXmlApp = securitySvc.validateSpreadsheetFile({ name: 'BukuBesar.xml', size: 11 * 1024 * 1024, type: 'application/xml' });
    assert.strictEqual(okXmlApp.valid, true);

    const hugeXml = securitySvc.validateSpreadsheetFile({ name: 'Huge.xml', size: 51 * 1024 * 1024, type: 'text/xml' });
    assert.strictEqual(hugeXml.valid, false);
  });

  test('validateSpreadsheetFile tetap membatasi Excel .xlsx maks 5 MB dan menolak .exe', () => {
    const okXlsx = securitySvc.validateSpreadsheetFile({ name: 'Laporan.xlsx', size: 2 * 1024 * 1024, type: '' });
    assert.strictEqual(okXlsx.valid, true);

    const hugeXlsx = securitySvc.validateSpreadsheetFile({ name: 'Big.xlsx', size: 6 * 1024 * 1024, type: '' });
    assert.strictEqual(hugeXlsx.valid, false);

    const badExe = securitySvc.validateSpreadsheetFile({ name: 'virus.exe', size: 1024, type: '' });
    assert.strictEqual(badExe.valid, false);
  });

  test('XML Parser menolak deklarasi XXE (<!DOCTYPE / <!ENTITY)', () => {
    const xxe1 = '<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><report></report>';
    assert.throws(() => xmlParser.assertSafeXml(xxe1), /DOCTYPE\/ENTITY/);
    assert.strictEqual(securitySvc.isSafeXmlContent(xxe1), false);
    assert.strictEqual(securitySvc.isSafeXmlContent('<?xml version="1.0"?><report></report>'), true);
  });

  // 2. Parsing XML, SpreadsheetML, Entities, & Mapping Status
  console.log('\n--- 2. Parsing XML, Entities, & Pemetaan Status ---');
  test('decodeXmlEntities & parseRowCells menangani entity & kolom tidak berurutan', () => {
    const rowBody = '<cell column="1" type="string">A &amp; B&apos;s</cell><cell column="3" type="string">GODA &lt;script&gt;alert(1)&lt;/script&gt;</cell>';
    const cells = xmlParser.parseRowCells(rowBody);
    assert.strictEqual(cells[0], "A & B's");
    assert.strictEqual(cells[1], undefined);
    assert.strictEqual(cells[2], 'GODA'); // <script> dibersihkan oleh sanitizeText
  });

  test('Mendukung Excel 2003 SpreadsheetML (<Worksheet><Row><Cell><Data>)', () => {
    const sml = `<?xml version="1.0"?>
      <Workbook>
        <Worksheet ss:Name="Rekap Transaksi">
          <Table>
            <Row>
              <Cell><Data ss:Type="String">Nomer Gadai</Data></Cell>
              <Cell><Data ss:Type="String">Nama Customer</Data></Cell>
              <Cell><Data ss:Type="String">Kategori</Data></Cell>
              <Cell><Data ss:Type="String">Sub Kategori</Data></Cell>
              <Cell><Data ss:Type="String">Nama Barang</Data></Cell>
              <Cell><Data ss:Type="String">Status</Data></Cell>
            </Row>
            <Row>
              <Cell><Data ss:Type="String">26_888001</Data></Cell>
              <Cell><Data ss:Type="String">SITI</Data></Cell>
              <Cell><Data ss:Type="String">KENDARAAN</Data></Cell>
              <Cell><Data ss:Type="String">SEPEDA LISTRIK</Data></Cell>
              <Cell><Data ss:Type="String">SEPEDA LISTRIK UWINFLY</Data></Cell>
              <Cell><Data ss:Type="String">lelang</Data></Cell>
            </Row>
          </Table>
        </Worksheet>
      </Workbook>`;
    assert.strictEqual(xmlParser.isXmlContent(sml), true);
    const res = excelEngine.analyzePawnExcelFiles(sml, null, []);
    assert.strictEqual(res.success, true);
    assert.strictEqual(res.counts.baru, 1);
    assert.strictEqual(res.mutations[0].statusBarang, 'LELANG');
  });

  test('mapReportStatusToBarang memetakan semua status sumber secara akurat', () => {
    assert.strictEqual(excelEngine.mapReportStatusToBarang('active'), 'AKTIF');
    assert.strictEqual(excelEngine.mapReportStatusToBarang('Lelang'), 'LELANG');
    assert.strictEqual(excelEngine.mapReportStatusToBarang('finish'), 'DITEBUS');
    assert.strictEqual(excelEngine.mapReportStatusToBarang('barang terjual'), 'TERJUAL_LELANG');
    assert.strictEqual(excelEngine.mapReportStatusToBarang('inactive'), null);
    assert.strictEqual(excelEngine.mapReportStatusToBarang('', '04-09-2026'), 'DITEBUS');
  });

  // 3. Pengujian Langsung pada 2 File XML Nyata di Folder Downloads
  const downloadsDir = path.join(os.homedir(), 'Downloads');
  const transXmlPath = path.join(downloadsDir, 'Transaksi 01-05-2026 - 02-12-2026.xml');
  const bbXmlPath = path.join(downloadsDir, 'Buku Besar - 11110004 - 01-05-2026 02-12-2026.xml');

  if (fs.existsSync(transXmlPath) && fs.existsSync(bbXmlPath)) {
    console.log('\n--- 3. Pengujian Nyata Terhadap 2 File XML di Folder Downloads ---');
    const transXmlText = fs.readFileSync(transXmlPath, 'utf8');
    const bbXmlText = fs.readFileSync(bbXmlPath, 'utf8');

    await asyncTest('Analisis 2 file XML nyata (11.6 MB + 20.7 MB) cepat (< 2000 md) & hasilkan tepat 63 Fisik Gudang (36 AKTIF, 27 LELANG)', async () => {
      resetStorageWith([]);
      const res = excelEngine.analyzePawnExcelFiles(transXmlText, bbXmlText, [], {
        transaksiFileName: path.basename(transXmlPath),
        bukuBesarFileName: path.basename(bbXmlPath)
      });

      console.log(`     ⚡ Format: ${res.meta.formatTransaksi}/${res.meta.formatBukuBesar} | Rows scanned: ${res.meta.transaksiRowsScanned} + ${res.meta.bukuBesarRowsScanned} | Time: ${res.meta.parseTimeMs} ms`);
      assert.strictEqual(res.success, true);
      assert.strictEqual(res.meta.formatTransaksi, 'XML');
      assert.strictEqual(res.meta.formatBukuBesar, 'XML');
      assert.ok(res.meta.parseTimeMs < 2000, `Waktu parse terlalu lambat: ${res.meta.parseTimeMs} ms`);
      assert.strictEqual(res.counts.baru, 63);

      await excelEngine.applyBatchSyncMutations(res.mutations);
      const stored = storageSvc.getStoredUnits().filter((u) => u.id !== 'anchor-empty');

      const aktif = stored.filter((u) => u.statusBarang === 'AKTIF').length;
      const lelang = stored.filter((u) => u.statusBarang === 'LELANG').length;
      const ditebus = stored.filter((u) => u.statusBarang === 'DITEBUS').length;
      const fisikGudang = aktif + lelang;

      console.log(`     📊 Hasil Sinkronisasi: Fisik Gudang=${fisikGudang} (Aktif=${aktif}, Lelang=${lelang}, Ditebus=${ditebus})`);
      assert.strictEqual(fisikGudang, 63);
      assert.strictEqual(aktif, 36);
      assert.strictEqual(lelang, 27);
      assert.strictEqual(ditebus, 0);

      const uHadi = stored.find((u) => u.kodeGadai === '26_0032851');
      assert.ok(uHadi, '#26_0032851 harus ada');
      assert.strictEqual(uHadi.statusBarang, 'LELANG');

      const uFatim = stored.find((u) => u.kodeGadai === '26_0033051');
      assert.strictEqual(uFatim, undefined, '#26_0033051 (status finish) tidak boleh masuk sebagai unit aktif');

      const uMisCat = stored.find((u) => u.kodeGadai === '26_0038367');
      assert.ok(uMisCat, '#26_0038367 (Sub Kategori HANDPHONE tapi Barang SEPEDA LISTRIK) harus tertangkap');
      assert.strictEqual(uMisCat.statusBarang, 'AKTIF');

      // Cek idempotensi: upload ulang 2 file XML yang sama harus menghasilkan 0 mutasi
      const reuploadRes = excelEngine.analyzePawnExcelFiles(transXmlText, bbXmlText, storageSvc.getStoredUnits(), {
        transaksiFileName: path.basename(transXmlPath),
        bukuBesarFileName: path.basename(bbXmlPath)
      });
      assert.strictEqual(reuploadRes.counts.total, 0, 'Upload ulang XML yang sama harus 100% idempoten (0 mutasi)');
    });

    await asyncTest('Koreksi status dari state kotor (#26_0032851 salah jadi AKTIF, #26_0033051 salah jadi AKTIF)', async () => {
      resetStorageWith([
        {
          id: 'unit-26_0032851',
          kodeGadai: '26_0032851',
          riwayatKodeGadai: [],
          merkSepeda: 'GODA WARNA HIJAU TOSCA',
          namaNasabah: 'HADI SUPRIYANTO',
          batteryLevel: 100,
          statusBarang: 'AKTIF',
          statusCharger: 'IDLE',
          updatedAt: Date.now()
        },
        {
          id: 'unit-1794278071556-262',
          kodeGadai: '26_0033051',
          riwayatKodeGadai: [],
          merkSepeda: 'SEPEDA LISTRIK EXOTIC KECIL HIJAU TOSKA',
          namaNasabah: 'FATIMATUL AZAHRO',
          batteryLevel: 100,
          statusBarang: 'AKTIF',
          statusCharger: 'WAITING',
          updatedAt: Date.now()
        }
      ]);

      const res = excelEngine.analyzePawnExcelFiles(transXmlText, bbXmlText, storageSvc.getStoredUnits(), {
        transaksiFileName: path.basename(transXmlPath),
        bukuBesarFileName: path.basename(bbXmlPath)
      });

      const fixHadi = res.mutations.find((m) => m.type === 'UPDATE_STATUS' && m.kodeGadai === '26_0032851');
      const fixFatim = res.mutations.find(
        (m) => m.kodeGadai === '26_0033051' && (m.type === 'TEBUS' || (m.type === 'UPDATE_STATUS' && m.toStatus === 'DITEBUS'))
      );
      assert.ok(fixHadi, 'Harus mendeteksi UPDATE_STATUS untuk #26_0032851');
      assert.strictEqual(fixHadi.toStatus, 'LELANG');
      assert.ok(fixFatim, 'Harus mendeteksi TEBUS / UPDATE_STATUS -> DITEBUS untuk #26_0033051');

      // Cek juga mode 1 file (Transaksi XML saja): #26_0033051 harus terdeteksi via UPDATE_STATUS -> DITEBUS
      const resTransOnly = excelEngine.analyzePawnExcelFiles(transXmlText, null, storageSvc.getStoredUnits(), {
        transaksiFileName: path.basename(transXmlPath)
      });
      const fixFatimSingle = resTransOnly.mutations.find((m) => m.type === 'UPDATE_STATUS' && m.kodeGadai === '26_0033051');
      assert.ok(fixFatimSingle, 'Mode 1 file harus mendeteksi UPDATE_STATUS untuk #26_0033051');
      assert.strictEqual(fixFatimSingle.toStatus, 'DITEBUS');

      await excelEngine.applyBatchSyncMutations(res.mutations);
      const after = storageSvc.getStoredUnits();
      assert.strictEqual(after.find((u) => u.kodeGadai === '26_0032851').statusBarang, 'LELANG');
      const fatimAfter = after.find((u) => u.kodeGadai === '26_0033051');
      assert.strictEqual(fatimAfter.statusBarang, 'DITEBUS');
      assert.strictEqual(fatimAfter.statusCharger, 'IDLE');
    });

    await asyncTest('Sinkronisasi 1 file saja (Transaksi XML tanpa Buku Besar) tetap bekerja normal', async () => {
      resetStorageWith([]);
      const resSingle = excelEngine.analyzePawnExcelFiles(transXmlText, null, [], {
        transaksiFileName: path.basename(transXmlPath)
      });
      assert.strictEqual(resSingle.success, true);
      assert.strictEqual(resSingle.meta.formatBukuBesar, 'NONE');
      assert.strictEqual(resSingle.counts.baru, 63);
    });
  } else {
    console.log('\n⚠️  Melewati tes file XML Downloads karena file tidak ditemukan.');
  }

  console.log(`\n========================================`);
  console.log(`📊 Hasil Test XML Sync Engine: ${passed} / ${total} LULUS`);
  console.log(`========================================`);

  if (passed !== total) {
    process.exit(1);
  }
})();
