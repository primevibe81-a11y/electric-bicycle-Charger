import React, { useState, useRef } from 'react';
import {
  X,
  UploadCloud,
  FileSpreadsheet,
  FileCode2,
  CheckCircle2,
  ArrowRight,
  Sparkles,
  Check,
  ShieldCheck,
  Loader2,
  Zap
} from 'lucide-react';
import { analyzePawnExcelFiles, applyBatchSyncMutations } from '../services/excelSyncEngine';
import { validateSpreadsheetFile } from '../services/security';

export default function ExcelSyncModal({ isOpen, onClose, units = [], onNotify }) {
  const [fileTransaksi, setFileTransaksi] = useState(null);
  const [fileBukuBesar, setFileBukuBesar] = useState(null);
  const [isDraggingTransaksi, setIsDraggingTransaksi] = useState(false);
  const [isDraggingBukuBesar, setIsDraggingBukuBesar] = useState(false);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [analysisResult, setAnalysisResult] = useState(null);
  const [isApplying, setIsApplying] = useState(false);

  const inputTransaksiRef = useRef(null);
  const inputBukuBesarRef = useRef(null);

  if (!isOpen) return null;

  const isXmlFile = (file) => String(file?.name || '').toLowerCase().endsWith('.xml');

  const formatFileSize = (bytes) => {
    if (!bytes) return '0 KB';
    if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
    return `${(bytes / 1024).toFixed(1)} KB`;
  };

  const handleDrop = (e, setFile, setDragging) => {
    e.preventDefault();
    setDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      const file = e.dataTransfer.files[0];
      const validation = validateSpreadsheetFile(file);
      if (!validation.valid) {
        onNotify({
          title: "File Ditolak",
          message: validation.message,
          type: "warning"
        });
        return;
      }
      setFile(file);
      setAnalysisResult(null);
    }
  };

  const handleFileChange = (e, setFile) => {
    if (e.target.files && e.target.files.length > 0) {
      const file = e.target.files[0];
      const validation = validateSpreadsheetFile(file);
      if (!validation.valid) {
        e.target.value = "";
        onNotify({
          title: "File Ditolak",
          message: validation.message,
          type: "warning"
        });
        return;
      }
      setFile(file);
      setAnalysisResult(null);
    }
  };

  const readBuffer = (file) => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = (e) => resolve(e.target.result);
      reader.onerror = (err) => reject(err);
      reader.readAsArrayBuffer(file);
    });
  };

  const readReportInput = (file) => {
    if (!file) return Promise.resolve(null);
    if (isXmlFile(file) && typeof file.text === 'function') {
      return file.text();
    }
    return readBuffer(file);
  };

  const handleAnalyze = async () => {
    if (!fileTransaksi) {
      onNotify({
        title: "File Transaksi Diperlukan",
        message: "Silakan upload File Transaksi (.xml atau .xlsx) terlebih dahulu.",
        type: "warning"
      });
      return;
    }

    const valTransaksi = validateSpreadsheetFile(fileTransaksi);
    if (!valTransaksi.valid) {
      onNotify({
        title: "File Transaksi Ditolak",
        message: valTransaksi.message,
        type: "warning"
      });
      return;
    }

    if (fileBukuBesar) {
      const valBukuBesar = validateSpreadsheetFile(fileBukuBesar);
      if (!valBukuBesar.valid) {
        onNotify({
          title: "File Buku Besar Ditolak",
          message: valBukuBesar.message,
          type: "warning"
        });
        return;
      }
    }

    setIsAnalyzing(true);
    try {
      const [inputTransaksi, inputBukuBesar] = await Promise.all([
        readReportInput(fileTransaksi),
        readReportInput(fileBukuBesar)
      ]);

      const res = analyzePawnExcelFiles(inputTransaksi, inputBukuBesar, units, {
        transaksiFileName: fileTransaksi.name,
        bukuBesarFileName: fileBukuBesar?.name || ''
      });

      if (res.success) {
        setAnalysisResult(res);
        if (res.mutations.length === 0) {
          onNotify({
            title: "Data Sudah Sesuai",
            message: "Tidak ditemukan mutasi atau perbedaan status sepeda listrik.",
            type: "info"
          });
        } else {
          onNotify({
            title: "Analisis Selesai ⚡",
            message: `Ditemukan ${res.counts.total} mutasi dalam ${res.meta?.parseTimeMs ?? 0} md.`,
            type: "success"
          });
        }
      } else {
        onNotify({
          title: "Gagal Menganalisis",
          message: res.error || "Format kolom laporan tidak sesuai template gadai.",
          type: "warning"
        });
      }
    } catch (err) {
      console.error(err);
      onNotify({
        title: "Kesalahan Pembacaan File",
        message: "Gagal memproses file laporan: " + (err.message || String(err)),
        type: "warning"
      });
    } finally {
      setIsAnalyzing(false);
    }
  };

  const handleApplyMutations = async () => {
    if (!analysisResult || analysisResult.mutations.length === 0) return;

    setIsApplying(true);
    try {
      const res = await applyBatchSyncMutations(analysisResult.mutations);
      if (res.success) {
        onNotify({
          title: "Sinkronisasi Berhasil! 🎉",
          message: res.message,
          type: "success"
        });
        onClose();
      } else {
        onNotify({
          title: "Sinkronisasi Gagal",
          message: res.message || "Gagal menerapkan perubahan mutasi.",
          type: "warning"
        });
      }
    } catch (err) {
      onNotify({
        title: "Kesalahan Sinkronisasi",
        message: err.message || String(err),
        type: "warning"
      });
    } finally {
      setIsApplying(false);
    }
  };

  const resetAll = () => {
    setFileTransaksi(null);
    setFileBukuBesar(null);
    setAnalysisResult(null);
  };

  const getBadgeStyle = (type) => {
    if (type === 'PERPANJANG') {
      return 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300';
    }
    if (type === 'TEBUS') {
      return 'bg-blue-100 dark:bg-blue-950/60 text-blue-800 dark:text-blue-300';
    }
    if (type === 'UPDATE_STATUS') {
      return 'bg-violet-100 dark:bg-violet-950/60 text-violet-800 dark:text-violet-300';
    }
    return 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300';
  };

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-3 bg-slate-950/75 animate-in fade-in duration-150">
      <div className="w-full max-w-md bg-white dark:bg-[#151C28] text-slate-900 dark:text-slate-100 rounded-3xl shadow-2xl border border-sky-100 dark:border-slate-700 flex flex-col max-h-[92vh] overflow-hidden">
        {/* Header Modal */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100 dark:border-slate-800 bg-gradient-to-r from-sky-50 to-white dark:from-[#1E293B] dark:to-[#151C28]">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-2xl bg-sky-500 text-white flex items-center justify-center shadow-md shadow-sky-500/20">
              <FileCode2 className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm font-extrabold text-slate-800 dark:text-white leading-tight">
                Auto-Sinkronisasi XML / Excel
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Pembacaan Ringan &amp; Validasi Status Akurat
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-500 dark:text-slate-400 flex items-center justify-center transition-colors"
            aria-label="Tutup Modal Sinkronisasi"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Content Scrollable */}
        <div className="p-4 overflow-y-auto space-y-4">
          {/* Instruksi Singkat */}
          <div className="p-3 bg-sky-50/80 dark:bg-sky-950/40 border border-sky-100 dark:border-sky-900/50 rounded-2xl text-[11px] text-sky-900 dark:text-sky-200 leading-relaxed">
            <span className="font-bold flex items-center gap-1.5 mb-1 text-sky-800 dark:text-sky-300">
              <Sparkles className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
              Mendukung XML (Disarankan) &amp; Excel:
            </span>
            Upload <span className="font-bold">File Transaksi (*.xml / *.xlsx)</span> untuk sinkronisasi unit aktif, lelang, dan pelunasan.{' '}
            <span className="font-bold">File Buku Besar</span> bersifat opsional untuk verifikasi jurnal FBR/PJR.
          </div>

          {/* DROPZONE FILE 1: TRANSAKSI */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-xs font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                <span className="w-4 h-4 rounded-full bg-sky-600 text-white text-[10px] flex items-center justify-center font-black">
                  1
                </span>
                File Transaksi (*.xml / *.xlsx)
              </label>
              {fileTransaksi && (
                <span className="text-[10px] text-emerald-600 dark:text-emerald-400 font-bold flex items-center gap-1">
                  <CheckCircle2 className="w-3 h-3" /> {isXmlFile(fileTransaksi) ? 'XML Siap' : 'Siap'}
                </span>
              )}
            </div>

            <div
              onDragOver={(e) => { e.preventDefault(); setIsDraggingTransaksi(true); }}
              onDragLeave={() => setIsDraggingTransaksi(false)}
              onDrop={(e) => handleDrop(e, setFileTransaksi, setIsDraggingTransaksi)}
              onClick={() => inputTransaksiRef.current?.click()}
              className={`border-2 border-dashed rounded-2xl p-3.5 text-center cursor-pointer transition-all ${
                fileTransaksi
                  ? 'bg-emerald-50/60 dark:bg-emerald-950/30 border-emerald-300 dark:border-emerald-600'
                  : isDraggingTransaksi
                  ? 'bg-sky-100 dark:bg-sky-900/40 border-sky-500 scale-[1.01]'
                  : 'bg-slate-50 dark:bg-[#111722] border-slate-200 dark:border-slate-700 hover:border-sky-400 dark:hover:border-sky-500 hover:bg-sky-50/40 dark:hover:bg-sky-950/20'
              }`}
            >
              <input
                ref={inputTransaksiRef}
                type="file"
                accept=".xml,.xlsx,.xls,text/xml,application/xml"
                className="hidden"
                onChange={(e) => handleFileChange(e, setFileTransaksi)}
              />
              {fileTransaksi ? (
                <div className="flex items-center justify-between text-left">
                  <div className="flex items-center gap-2 overflow-hidden">
                    {isXmlFile(fileTransaksi) ? (
                      <FileCode2 className="w-6 h-6 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    ) : (
                      <FileSpreadsheet className="w-6 h-6 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    )}
                    <div className="truncate">
                      <p className="text-xs font-bold text-slate-800 dark:text-slate-100 truncate">{fileTransaksi.name}</p>
                      <p className="text-[10px] text-slate-400 dark:text-slate-500">
                        {formatFileSize(fileTransaksi.size)} • Klik untuk ganti
                      </p>
                    </div>
                  </div>
                  <Check className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                </div>
              ) : (
                <div className="py-2">
                  <UploadCloud className="w-7 h-7 text-sky-500 mx-auto mb-1 opacity-80" />
                  <p className="text-xs font-bold text-slate-700 dark:text-slate-200">Tarik &amp; Lepas File Transaksi</p>
                  <p className="text-[10px] text-slate-400 dark:text-slate-500 mt-0.5">Transaksi_*.xml atau Transaksi_*.xlsx</p>
                </div>
              )}
            </div>
          </div>

          {/* DROPZONE FILE 2: BUKU BESAR (OPSIONAL) */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-xs font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                <span className="w-4 h-4 rounded-full bg-slate-500 text-white text-[10px] flex items-center justify-center font-black">
                  2
                </span>
                File Buku Besar (Opsional)
              </label>
              {fileBukuBesar && (
                <span className="text-[10px] text-emerald-600 dark:text-emerald-400 font-bold flex items-center gap-1">
                  <CheckCircle2 className="w-3 h-3" /> {isXmlFile(fileBukuBesar) ? 'XML Siap' : 'Siap'}
                </span>
              )}
            </div>

            <div
              onDragOver={(e) => { e.preventDefault(); setIsDraggingBukuBesar(true); }}
              onDragLeave={() => setIsDraggingBukuBesar(false)}
              onDrop={(e) => handleDrop(e, setFileBukuBesar, setIsDraggingBukuBesar)}
              onClick={() => inputBukuBesarRef.current?.click()}
              className={`border-2 border-dashed rounded-2xl p-3.5 text-center cursor-pointer transition-all ${
                fileBukuBesar
                  ? 'bg-emerald-50/60 dark:bg-emerald-950/30 border-emerald-300 dark:border-emerald-600'
                  : isDraggingBukuBesar
                  ? 'bg-sky-100 dark:bg-sky-900/40 border-sky-500 scale-[1.01]'
                  : 'bg-slate-50 dark:bg-[#111722] border-slate-200 dark:border-slate-700 hover:border-sky-400 dark:hover:border-sky-500 hover:bg-sky-50/40 dark:hover:bg-sky-950/20'
              }`}
            >
              <input
                ref={inputBukuBesarRef}
                type="file"
                accept=".xml,.xlsx,.xls,text/xml,application/xml"
                className="hidden"
                onChange={(e) => handleFileChange(e, setFileBukuBesar)}
              />
              {fileBukuBesar ? (
                <div className="flex items-center justify-between text-left">
                  <div className="flex items-center gap-2 overflow-hidden">
                    {isXmlFile(fileBukuBesar) ? (
                      <FileCode2 className="w-6 h-6 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    ) : (
                      <FileSpreadsheet className="w-6 h-6 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    )}
                    <div className="truncate">
                      <p className="text-xs font-bold text-slate-800 dark:text-slate-100 truncate">{fileBukuBesar.name}</p>
                      <p className="text-[10px] text-slate-400 dark:text-slate-500">
                        {formatFileSize(fileBukuBesar.size)} • Klik untuk ganti
                      </p>
                    </div>
                  </div>
                  <Check className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                </div>
              ) : (
                <div className="py-2">
                  <UploadCloud className="w-7 h-7 text-slate-400 dark:text-slate-500 mx-auto mb-1 opacity-80" />
                  <p className="text-xs font-bold text-slate-700 dark:text-slate-200">Tarik &amp; Lepas Buku Besar (Opsional)</p>
                  <p className="text-[10px] text-slate-400 dark:text-slate-500 mt-0.5">Buku_Besar_*.xml atau *.xlsx</p>
                </div>
              )}
            </div>
          </div>

          {/* Tombol Analisis */}
          {!analysisResult && (
            <button
              onClick={handleAnalyze}
              disabled={!fileTransaksi || isAnalyzing}
              className={`w-full py-3 rounded-2xl font-bold text-xs flex items-center justify-center gap-2 shadow-md transition-all active:scale-95 ${
                fileTransaksi && !isAnalyzing
                  ? 'bg-gradient-to-r from-sky-500 to-blue-600 text-white shadow-sky-500/25 hover:from-sky-600 hover:to-blue-700'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-400 dark:text-slate-500 cursor-not-allowed shadow-none'
              }`}
            >
              {isAnalyzing ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Memindai &amp; Memvalidasi Mutasi...</span>
                </>
              ) : (
                <>
                  <Sparkles className="w-4 h-4" />
                  <span>Mulai Analisis &amp; Validasi Mutasi</span>
                </>
              )}
            </button>
          )}

          {/* HASIL ANALISIS MUTASI */}
          {analysisResult && (
            <div className="space-y-3 pt-2 border-t border-slate-100 dark:border-slate-800 animate-in fade-in duration-200">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-extrabold text-slate-800 dark:text-white">
                  Hasil Deteksi Mutasi ({analysisResult.counts.total})
                </span>
                <button
                  onClick={resetAll}
                  className="text-[11px] text-slate-400 hover:text-slate-600 dark:text-slate-400 dark:hover:text-slate-200 underline font-medium shrink-0"
                >
                  Upload Ulang
                </button>
              </div>

              {/* Meta Performa Scanner Ringan */}
              {analysisResult.meta && (
                <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-[#111722] px-2.5 py-1.5 rounded-xl border border-slate-200/80 dark:border-slate-800">
                  <Zap className="w-3 h-3 text-amber-500 shrink-0" />
                  <span className="font-bold text-slate-700 dark:text-slate-200">
                    {analysisResult.meta.formatTransaksi}
                  </span>
                  <span>•</span>
                  <span>
                    {(analysisResult.meta.transaksiRowsScanned + analysisResult.meta.bukuBesarRowsScanned).toLocaleString('id-ID')} baris dipindai
                  </span>
                  <span>•</span>
                  <span>{analysisResult.meta.parseTimeMs} md</span>
                </div>
              )}

              {/* Counters Summary (Grid 2x2 rapi di 390px) */}
              <div className="grid grid-cols-2 gap-2">
                <div className="p-2 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900/50 text-center">
                  <p className="text-[10px] font-bold text-amber-700 dark:text-amber-400 uppercase">Perpanjangan</p>
                  <p className="text-base font-black text-amber-800 dark:text-amber-300 tabular-nums">{analysisResult.counts.perpanjang}</p>
                </div>
                <div className="p-2 rounded-xl bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-900/50 text-center">
                  <p className="text-[10px] font-bold text-blue-700 dark:text-blue-400 uppercase">Ditebus</p>
                  <p className="text-base font-black text-blue-800 dark:text-blue-300 tabular-nums">{analysisResult.counts.tebus}</p>
                </div>
                <div className="p-2 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900/50 text-center">
                  <p className="text-[10px] font-bold text-emerald-700 dark:text-emerald-400 uppercase">Unit Baru</p>
                  <p className="text-base font-black text-emerald-800 dark:text-emerald-300 tabular-nums">{analysisResult.counts.baru}</p>
                </div>
                <div className="p-2 rounded-xl bg-violet-50 dark:bg-violet-950/40 border border-violet-200 dark:border-violet-900/50 text-center">
                  <p className="text-[10px] font-bold text-violet-700 dark:text-violet-400 uppercase">Update Status</p>
                  <p className="text-base font-black text-violet-800 dark:text-violet-300 tabular-nums">{analysisResult.counts.updateStatus || 0}</p>
                </div>
              </div>

              {/* Mutasi List Cards */}
              <div className="max-h-56 overflow-y-auto space-y-2 pr-0.5">
                {analysisResult.mutations.length === 0 ? (
                  <div className="p-4 text-center rounded-2xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 text-xs">
                    Semua transaksi di laporan sudah sinkron dengan database.
                  </div>
                ) : (
                  analysisResult.mutations.map((m, idx) => (
                    <div
                      key={idx}
                      className="p-3 bg-white dark:bg-[#111722] rounded-xl border border-slate-200 dark:border-slate-800 shadow-xs space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className={`text-[9.5px] font-extrabold px-2 py-0.5 rounded-md ${getBadgeStyle(m.type)}`}>
                          {m.label}
                        </span>
                        <span className="text-[10px] font-semibold text-slate-400 dark:text-slate-500 shrink-0">
                          {m.type === 'PERPANJANG'
                            ? `JT: ${m.jatuhTempoBaru || '-'}`
                            : m.statusBarang
                            ? m.statusBarang
                            : m.toStatus || ''}
                        </span>
                      </div>

                      <div className="text-xs font-bold text-slate-800 dark:text-slate-100 flex items-center gap-1.5 pt-0.5">
                        {m.type === 'PERPANJANG' ? (
                          <>
                            <span className="text-slate-400 dark:text-slate-500 line-through">#{m.oldKodeGadai}</span>
                            <ArrowRight className="w-3 h-3 text-amber-600 dark:text-amber-400 shrink-0" />
                            <span className="text-amber-700 dark:text-amber-400 shrink-0">#{m.newKodeGadai}</span>
                          </>
                        ) : (
                          <span className="shrink-0">#{m.kodeGadai}</span>
                        )}
                        <span className="text-slate-500 dark:text-slate-400 font-normal truncate">• {m.merkSepeda}</span>
                      </div>

                      <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                        Nasabah: <span className="font-semibold text-slate-700 dark:text-slate-300">{m.namaNasabah}</span>
                      </div>
                    </div>
                  ))
                )}
              </div>

              {/* Action Terapkan */}
              {analysisResult.mutations.length > 0 && (
                <button
                  onClick={handleApplyMutations}
                  disabled={isApplying}
                  className="w-full py-3 bg-gradient-to-r from-emerald-600 to-teal-600 text-white rounded-2xl font-bold text-xs flex items-center justify-center gap-2 shadow-lg shadow-emerald-600/25 active:scale-95 transition-all hover:from-emerald-700 hover:to-teal-700"
                >
                  {isApplying ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Menerapkan ke Database &amp; Storage...</span>
                    </>
                  ) : (
                    <>
                      <ShieldCheck className="w-4 h-4" />
                      <span>Konfirmasi &amp; Terapkan ({analysisResult.mutations.length} Mutasi)</span>
                    </>
                  )}
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
