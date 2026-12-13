# Code Audit — Dự án BoQCATHK

Tài liệu tổng hợp toàn bộ kiến trúc, vị trí mã nguồn và các hạng mục đã triển khai để phục vụ công tác **kiểm tra / duyệt code (Code Review & Audit)**.

---

## 1. Vị trí Project (Project Location)

- **Thư mục làm việc cục bộ (Local Workspace):** `G:\My Drive\Bo QCATHK 2026\BoQCATHK`
- **GitHub Repository:** `https://github.com/tranduckien2311-sudo/BoQCATHK` (nhánh `main`)
- **Bản nén dự phòng (RAR):** `G:\My Drive\Bo QCATHK 2026\BoQCATHK_Full_2026-12-12.rar` (`566.94 MB`, chụp trạng thái tới commit `55eab37`)

---

## 2. Cấu trúc File & Thành phần chính

| Thành phần | Đường dẫn | Kích thước tham khảo | Vai trò |
| :--- | :--- | :--- | :--- |
| **Giao diện Web (SPA)** | `index.html` | ~494.1 KB | Ứng dụng React 18 + Babel standalone, `UniversalPdfViewer` (PDF.js), `ManualsRichReader`, Trang chủ tìm kiếm, dịch thuật, Cache API offline |
| **Manifest Pháp quy** | `data_manifest.json` | ~0.9 KB | Danh mục 7 văn bản pháp quy & mapping tới 3 phần dữ liệu JSON |
| **Dữ liệu Pháp quy** | `data_part_1.json` .. `data_part_3.json` | ~4.2 MB/file | Toàn văn các Điều/Khoản/Phụ lục đã chuẩn hóa |
| **Phụ lục & Mẫu PDF** | `PhuLuc/` | — | Các file PDF phụ lục, biểu mẫu giữ nguyên bản gốc |
| **Indexer Quy trình (cơ bản)** | `build_manuals_index.py` | ~16.4 KB | Tạo `manuals_manifest.json` và `manuals_search_index.json` từ thư mục PDF |
| **Extractor Rich (Text + Bảng + Sơ đồ)** | `build_manuals_rich.py` | ~34.6 KB | Trích xuất 39 quy trình thành `manuals_data/*.json`, bảng cấu trúc `rows`, ảnh sơ đồ PNG và lọc header/footer/trang hành chính |
| **Manifest Quy trình** | `manuals_manifest.json` | ~1.36 MB | Metadata & cây TOC bookmark của 39 tài liệu quy trình |
| **Chỉ mục tìm kiếm Quy trình** | `manuals_search_index.json` | ~15.2 MB | Chỉ mục tìm kiếm toàn văn 9.769 trang (cấu trúc gọn `d/p/c/t/s`) |
| **Dữ liệu đọc từng Quy trình** | `manuals_data/*.json` | 39 files | Dữ liệu lazy-load cho `ManualsRichReader` theo từng tài liệu |
| **PDF & Sơ đồ Quy trình** | `Manuals/{Engineering,SSQA,SOP}/*.pdf`, `Manuals/Diagrams/*.png` | 39 PDF, 833 PNG | PDF gốc để đối chiếu và ảnh sơ đồ cắt riêng |
| **Tự động đồng bộ OneDrive** | `auto_sync_manuals.py`, `sync_config.json`, `sync_manuals.bat` | ~7.7 KB | Quét OneDrive nguồn, tự build lại index khi có thay đổi, commit/push Git và thông báo Windows |

---

## 3. Lịch sử Công việc & Thay đổi Kỹ thuật (theo Commit)

### Nhóm A — Sửa lỗi cốt lõi & Chuẩn hóa dữ liệu Pháp quy
1. **`81c1f18` — Sửa dịch thuật, gắn link, tên biểu mẫu & ND221:**
   - Sửa hàm `quickGoogleTranslate` trong `index.html` để xử lý dịch câu/thuật ngữ chuẩn hơn.
   - Sửa logic regex và điều hướng trong `renderTextWithHyperlinks` & `handleHyperlinkJump` để gắn link đúng tới Điều/Mẫu và tránh bắt nhầm số hiệu.
   - Cập nhật đầy đủ 37 tiêu đề Form/Phụ lục trong `data_part_1..3.json`.
   - Sửa mapping biểu mẫu Nghị định 221 (`ND221`): thay `Mẫu 10`, `Mẫu 11` bằng `Mẫu 06A`, `Mẫu 06B` khớp với file PDF thực tế.
2. **`b8d7300` — Làm sạch cuối Điều:**
   - Cắt bỏ 187 tiêu đề Chương/Phần/Mục bị dính ở phần cuối của các Điều trong `data_part_1..3.json`.

### Nhóm B — Trang chủ Tìm kiếm & Điều hướng Giao diện
3. **`277311c`, `9f0b26d`, `bbc1154` — Trang chủ độc lập & Bỏ thanh tab trên:**
   - Tạo Trang chủ tìm kiếm hợp nhất (`tab === 'home'`) nằm tách biệt ở cấp cao nhất ngoài các tài liệu.
   - Cho phép tìm kiếm tất cả tài liệu hoặc lọc riêng theo tài liệu; bấm kết quả nhảy thẳng tới Điều/Mục tương ứng và có nút quay lại Trang chủ.
   - Loại bỏ dải tab tài liệu dài phía trên header để giao diện gọn trên cả desktop và mobile.
4. **`242cd0f` — Thay thế dropdown Mục lục:**
   - Thay thẻ `<select>` mặc định (bị nhảy popup sang màn hình phụ trên hệ thống đa màn hình) bằng popover tìm kiếm có giới hạn kích thước.

### Nhóm C — Tích hợp 39 Quy trình (Manuals) & `ManualsRichReader`
5. **`d2efd39`, `2619271` — Tích hợp 39 PDF quy trình & Tải Offline:**
   - Tích hợp 39 tài liệu quy trình (9.769 trang) thuộc 3 nhóm `Engineering`, `SSQA`, `SOP` (loại bỏ AIB, Sample Form, VJ Policy, Obsoleted).
   - Triển khai `UniversalPdfViewer` (PDF.js lazy-render từng trang) + 2 nút tải Offline (Pháp quy & 39 Quy trình) lưu vào Cache API của trình duyệt.
   - Sửa lỗi kẹt trạng thái `manualsIndexLoading` trong `useEffect` (`2619271`).
6. **`9588283` — Ra mắt `ManualsRichReader` (Text + Bảng + Sơ đồ):**
   - Chuyển sang đọc dạng văn bản nhẹ theo từng quy trình (`manuals_data/<doc_id>.json` nạp lười khi mở), bảng trích xuất bằng PyMuPDF `find_tables()` thành mảng `rows` (render `<table>` cuộn ngang, escape an toàn), và cắt PNG riêng cho vùng sơ đồ (kèm lightbox phóng to).
   - Giữ toàn bộ text vector bên trong sơ đồ và text trong bảng vào `manuals_search_index.json` để tìm kiếm không bị sót.
7. **`aacb7d9`, `9da8a01`, `9b93a15`, `55eab37` — Tinh chỉnh chất lượng trích xuất & Sửa lỗi hiển thị:**
   - **`aacb7d9`:** Lọc bỏ trang hành chính (Approval, List of Change/Revision, List of Effective Pages, TOC) và loại bỏ bảng header/footer lặp lại trên từng trang.
   - **`9da8a01`:** Ghép các dòng bị ngắt cứng theo lề PDF thành đoạn văn hoàn chỉnh trên `ManualsRichReader` (khắc phục lỗi chữ bị dọc, xuống dòng vụn trên mobile) và dọn tiêu đề trang lặp.
   - **`86514a3`:** Sửa lỗi **Minified React error #310** trên điện thoại bằng cách di chuyển `useMemo(displayBlocks)` lên trước mọi câu lệnh `return` có điều kiện trong `ManualsRichReader`.
   - **`9b93a15`:** Siết điều kiện nhận diện sơ đồ để khôi phục 395 trang văn bản thuần (nằm trong khung viền) bị nhận nhầm thành ảnh sơ đồ, đồng thời lọc bỏ các dòng header chứa tên tổ chức/ngày ban hành.
   - **`55eab37`:** Sửa logic ghép các mục danh sách (số La Mã `i.`, `ii.`, mục `a)`, `1)` và dòng nối tiếp bị ngắt giữa chừng) trong `ManualsRichReader`.
8. **Bản vá mới nhất trên `build_manuals_rich.py` (đang đồng bộ toàn bộ 39 file):**
   - Nâng vùng kiểm tra header/footer lặp lại (`HEADER_BAND`) từ `0.08` lên `0.14` (chỉ loại dòng lặp ở `>= 30%` số trang) và lưu `skipped_header_rects` để loại bỏ triệt để text nằm bên trong các bảng header đã bị bỏ qua (ví dụ header `LINE MAINTENANCE PROCEDURE / Iss02/Rev10` ở `LMM`).

### Nhóm D — Trợ lý Tra cứu Tức thì (1 tầng, 0 API / Offline) & Tự động hóa Đồng bộ
9. **Trợ lý 1 tầng trên `index.html` (`runLocalInstantAssistant`, `extractKeySentences`, `summarizeLocalSection`):**
   - Hoạt động mặc định khi không có Gemini API Key (`⚡ Tra cứu Tức thì (0 API · Offline)`), kết hợp:
     - Nhận diện cấu trúc bằng regex (`Điều X`, `Mẫu/Phụ lục X`, mã quy trình, số mục `X.Y`) + ghi nhớ ngữ cảnh câu trước (`lastAiCtxRef`).
     - Mở rộng từ đồng nghĩa/viết tắt hàng không (`AVIATION_SYNONYM_GROUPS`: `ADD`, `MEL`, `AMO`, `CAMO`, `COA`, `TC`, `CRS`, `NDT`, `SMS`, `TLOP`...) + chuẩn hóa không dấu (`foldVietnamese`).
     - Chấm điểm BM25 trên cả 7 văn bản Pháp quy và 9.769 trang Quy trình (`manualsPages`), trích xuất 1–2 câu chứa đáp án/số liệu/điều kiện và gắn nút bấm nhảy thẳng tới đúng Điều/Mục (và trang PDF).
     - Nút `🤖 Hỏi AI` trong từng Điều/Mục tự động tóm tắt các yêu cầu/hạn định trọng tâm mà không cần API key.
10. **`2f64c3a` — Auto-Sync Script & Task Scheduler:**
   - Thêm `auto_sync_manuals.py`, `sync_config.json`, `sync_manuals.bat` và cấu hình Windows Scheduled Task `BoQCATHK_AutoSync_Manuals` để tự động phát hiện quy trình mới/cập nhật trong OneDrive cục bộ, chạy indexer, commit/push lên GitHub và gửi thông báo Windows.

---

## 4. Hướng dẫn & Checklist cho Người duyệt Code (Code Review)

### 4.1. Kiểm tra nhanh bằng lệnh
Chạy tại thư mục `G:\My Drive\Bo QCATHK 2026\BoQCATHK`:
- Kiểm tra logic bộ trích xuất Python (không cần mở PDF):
  `python build_manuals_rich.py --self-test`
- Kiểm tra đồng bộ thử không push Git (dry-run):
  `python auto_sync_manuals.py --dry-run`

### 4.2. Các điểm trọng tâm cần soi khi Audit
1. **Frontend (`index.html`):**
   - Kiểm tra **React Hooks ordering** trong `ManualsRichReader`, `UniversalPdfViewer` và component Trang chủ: đảm bảo không có Hook nào nằm sau `if (...) return ...`.
   - Kiểm tra render bảng trong `ManualsRichReader`: dữ liệu `rows` được render qua JSX text nodes (không dùng `dangerouslySetInnerHTML`), tránh rủi ro XSS.
   - Kiểm tra `handleHyperlinkJump` và `renderTextWithHyperlinks`: khớp đúng Điều/Khoản/Mẫu trên cả văn bản có dấu và không dấu.
   - Kiểm tra cơ chế Cache API offline: không tự động tải ngầm 200+ MB qua 4G; chỉ tải khi người dùng chủ động bấm nút tải Offline.
2. **Python Extractor (`build_manuals_rich.py`):**
   - Kiểm tra hàm `extract_page`: logic tách `skipped_header_rects`, `table_rects`, `diagram_rect` có bị sót bảng thật hoặc nhận nhầm khung chữ thành sơ đồ không.
   - Kiểm tra `repeated_edge_lines`: ngưỡng `>= 30%` trang với `HEADER_BAND = 0.14` có làm mất nhầm nội dung thật ở đầu/cuối trang không.
   - Kiểm tra `search_parts`: đảm bảo text thật trong bảng và trong sơ đồ vẫn được nạp vào `manuals_search_index.json`, còn header/footer lặp lại bị loại bỏ.
3. **Auto-Sync (`auto_sync_manuals.py` & `sync_config.json`):**
   - Kiểm tra quy tắc lọc file trong `sync_config.json` (loại bỏ AIB, Sample Form, VJ Policy, Obsoleted).
   - Kiểm tra xử lý lỗi khi OneDrive đang khóa file hoặc mất mạng lúc `git push`.
