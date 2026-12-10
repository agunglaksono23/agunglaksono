# Spesifikasi Format JSON Batch (Kontrak `3s-nursing-reference`)

Aplikasi menerima berkas JSON bertahap yang mengikuti kontrak di bawah ini. Seluruh properti di dalam `content` maupun atribut tambahan pada setiap objek di `records` akan dipertahankan persis tanpa modifikasi.

```json
{
  "format": "3s-nursing-reference",
  "schemaVersion": 1,
  "dataset": "3S",
  "source": {
    "publisher": "<nama penerbit sumber>",
    "book": "<SDKI | SLKI | SIKI>",
    "edition": "<edisi buku>",
    "year": "<tahun terbit>",
    "pageReference": "<rentang halaman>",
    "usageAuthorization": "<keterangan izin penggunaan>"
  },
  "batch": {
    "batchId": "<pengenal unik batch, mis. BATCH-01>",
    "sequence": 1,
    "totalBatches": null,
    "category": "<SDKI | SLKI | SIKI>"
  },
  "records": [
    {
      "id": "<ID unik record dalam kategori>",
      "category": "<SDKI | SLKI | SIKI>",
      "code": "<kode resmi dari sumber>",
      "name": "<judul atau nama resmi dari sumber>",
      "content": {
        "<Nama Bagian Sumber>": "<teks atau daftar/objek persis dari sumber>"
      },
      "relationships": {
        "sdkI": ["<opsional: daftar ID SDKI terkait>"],
        "slki": ["<opsional: daftar ID SLKI terkait>"],
        "siki": ["<opsional: daftar ID SIKI terkait>"]
      },
      "sourceReference": {
        "page": null,
        "section": "<bagian/bab sumber>"
      }
    }
  ]
}
```

## Aturan Penambahan Bertahap (Non-Destructive Merge)
- **Record baru**: ditambahkan ke store kategori (`sdki_records`, `slki_records`, atau `siki_records`) serta diindeks untuk pencarian global.
- **Duplikat identik** (`id` + `contentHash` sama): dilewati otomatis tanpa menimpa data lama.
- **Konflik** (`id` sama tetapi `contentHash` berbeda): tidak menimpa data lama; disimpan di store `conflicts` agar pemilik aplikasi memilih resolusi pada menu **Kelola Data**.
