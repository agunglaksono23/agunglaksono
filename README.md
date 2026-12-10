# 3S Nursing Reference — Offline PWA

Aplikasi database referensi keperawatan berbasis web **offline-first Progressive Web App (PWA)** untuk menyimpan, mencari, menelusuri, dan mencadangkan data **SDKI**, **SLKI**, dan **SIKI** secara lokal di perangkat menggunakan **IndexedDB**.

## Prinsip Data (Zero-Mutation)
- Aplikasi ini **tidak menyertakan** konten buku PPNI buatan AI. Seluruh database dimulai dalam keadaan kosong sampai pemilik aplikasi mengirimkan data melalui fitur **Kelola Data -> Impor JSON**.
- Seluruh konten JSON yang diimpor (`rawRecord`, `content`, urutan indikator/tindakan, kode, angka, dan properti tambahan) disimpan apa adanya tanpa diringkas, diparafrase, atau ditimpa oleh batch lain.
- Relasi lintas SDKI ↔ SLKI ↔ SIKI hanya ditampilkan berdasarkan field `relationships` yang tersedia di data sumber.
- Aplikasi ini adalah alat bantu referensi lokal, **bukan aplikasi resmi PPNI** dan bukan pengganti buku sumber asli maupun penilaian klinis profesional.

## Cara Menggunakan & Mengisi Data JSON
1. Jalankan aplikasi melalui `HTTPS` atau `http://localhost:3000` (Service Worker tidak aktif pada `file://`).
2. Buka menu **Kelola Data**.
3. Gunakan **Pilih File JSON**, seret file ke area unggah, atau klik **Tempel JSON**.
4. Periksa **Pratinjau Impor** (total, baru, duplikat, konflik, tidak valid), lalu klik **Impor Sekarang**.
5. Apabila terdapat record dengan ID sama tetapi isi berbeda, tinjau pada bagian **Konflik Data Tertunda** (*Pertahankan Lama*, *Gunakan Baru*, atau *Simpan Alternatif*).
6. Gunakan **Ekspor Database (Backup Lengkap)** secara berkala untuk mencadangkan seluruh record, favorit, riwayat impor, dan pengaturan.

Lihat [`/public/data/README.md`](/public/data/README.md) untuk spesifikasi format kontrak JSON batch.
