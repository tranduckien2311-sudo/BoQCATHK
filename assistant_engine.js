/*
 * assistant_engine.js — Trợ lý tra cứu BoQCATHK (extractive, 1 tầng, không API)
 * Vanilla JS, không thư viện ngoài. Nhúng trực tiếp vào index.html:
 *   <script src="assistant_engine.js"></script>
 *   BoQCATHKAssistant.init({ GLOBAL_DOCS_STORE: GLOBAL_DOCS_STORE, manualsPages: manualsPages });
 *   var result = BoQCATHKAssistant.search("ADD CAT B gia hạn tối đa bao lâu?");
 *   // result.legal[] / result.manuals[] (mỗi nhóm tối đa 3), result.directHits[]
 *   var tables = await BoQCATHKAssistant.extractTablesSecondPass(
 *     query, result.manuals, loadManualRich, { queryToken: result.queryToken });
 *   // tables = { queryToken, stale, tables: [{docId, sectionTitle, page, header, rows, score}] }
 *
 * Nguyên tắc: chỉ trích nguyên văn kèm trích dẫn, không suy diễn.
 * Intent/alias chỉ boost (trừ direct hit mã/Điều/Mục/Mẫu/Phụ lục rõ ràng),
 * không hard-filter để tránh mất đáp án đúng khi phân loại sai.
 */
(function (global) {
  'use strict';

  /* ============================== Hằng số ============================== */
  var SYNONYM_WEIGHT = 0.6;        // trọng số từ mở rộng đồng nghĩa
  var DIACRITIC_BONUS_CAP = 0.15;  // bonus khớp đúng dấu tối đa +15% điểm đoạn
  var MAX_PER_GROUP = 3;
  var MAX_TABLE_DOCS = 2;
  var MAX_TABLE_ROWS = 8;
  var MIN_TABLE_ROWS = 5;

  /* ==================== Bảng alias tài liệu ====================
   * Khớp longest-match theo ranh giới từ trên bản không dấu.
   * group: 'legal' (Pháp quy) | 'manual' (Quy trình nội bộ).
   * Lưu ý SOP: docId dưới đây dùng chính mã SOP; nếu docId thật trong
   * manuals_manifest.json khác, cơ chế boost vẫn khớp qua mã/tiêu đề
   * xuất hiện trong trang (xem scoreChunk: title/code match).
   */
  var DOC_ALIASES = [
    /* ---- 7 văn bản Pháp quy ---- */
    { docId: 'main', group: 'legal', title: 'Bộ Quy chế An toàn Hàng không (VARs)',
      aliases: ['bo quy che an toan hang khong', 'bo qcathk', 'qcathk', 'vars', 'var', 'bo quy che', 'banhanh'] },
    { docId: 'doc_1788320579247', group: 'legal', title: 'Nghị định 221/2026/NĐ-CP',
      aliases: ['nghi dinh 221', 'nd 221', '221/2026/nd-cp', '221/2026', 'nghi dinh so 221'] },
    { docId: 'doc_1788324137431', group: 'legal', title: 'Nghị định 223/2026/NĐ-CP',
      aliases: ['nghi dinh 223', 'nd 223', '223/2026/nd-cp', '223/2026', 'nghi dinh so 223'] },
    { docId: 'doc_1788324187763', group: 'legal', title: 'MME (bản Word, Iss05 Rev12)',
      aliases: ['mme ban word', 'mme docx', 'mme iss05rev12'] },
    { docId: 'doc_1788363998678', group: 'legal', title: 'Luật Hàng không dân dụng 130/2025/QH15',
      aliases: ['luat hang khong dan dung', 'luat hang khong', 'luat 130', '130/2025/qh15', '130/2025'] },
    { docId: 'doc_1788364015441', group: 'legal', title: 'IOSA ISM MNT',
      aliases: ['iosa ism mnt', 'ism mnt', 'ism-mnt', 'iosa mnt'] },
    { docId: 'doc_1788366867788', group: 'legal', title: 'IOSA ISM ORG',
      aliases: ['iosa ism org', 'ism org', 'ism-org', 'iosa org'] },

    /* ---- 39 Quy trình nội bộ ---- */
    { docId: 'engineering-lmm-iss02rev16-03jun2026', group: 'manual', title: 'LMM',
      aliases: ['lmm', 'line maintenance manual'] },
    { docId: 'engineering-mme-iss05rev13-tr02-01dec2026', group: 'manual', title: 'MME',
      aliases: ['mme', 'maintenance management exposition'] },
    { docId: 'engineering-mopm-iss04rev08-tr03-08jun2026', group: 'manual', title: 'MOPM',
      aliases: ['mopm', 'maintenance organisation procedures manual', 'maintenance organization procedures manual'] },
    { docId: 'engineering-dap-iss02rev02-29apr2026', group: 'manual', title: 'DAP',
      aliases: ['dap'] },
    { docId: 'engineering-tpm-iss04rev05-26sep2025', group: 'manual', title: 'TPM',
      aliases: ['tpm'] },
    { docId: 'engineering-etlb-manual-iss01rev02-07may2026', group: 'manual', title: 'ETLB',
      aliases: ['etlb', 'electronic technical logbook', 'so nhat ky ky thuat dien tu'] },
    { docId: 'engineering-rcpm-iss02rev05-15nov2025', group: 'manual', title: 'RCPM',
      aliases: ['rcpm'] },
    { docId: 'engineering-amo-sms-iss01rev02-10aug2026', group: 'manual', title: 'AMO SMS',
      aliases: ['amo sms', 'sms amo'] },
    { docId: 'engineering-amcp-iss01rev01-29may2023', group: 'manual', title: 'AMCP',
      aliases: ['amcp'] },
    { docId: 'engineering-coc-iss01rev00-15oct2026', group: 'manual', title: 'COC',
      aliases: ['coc'] },
    { docId: 'engineering-lsw-iss01rev07-28oct2026', group: 'manual', title: 'LSW',
      aliases: ['lsw'] },
    { docId: 'engineering-spo-iss01rev00-01jan2027', group: 'manual', title: 'SPO',
      aliases: ['spo'] },
    { docId: 'engineering-emk-fak-storage-usage-iss04rev01-15nov2025', group: 'manual', title: 'EMK/FAK',
      aliases: ['emk', 'fak', 'emk/fak', 'emergency medical kit', 'first aid kit'] },
    { docId: 'engineering-a320f-amp-iss04rev42-01-oct-2026', group: 'manual', title: 'A320F AMP',
      aliases: ['a320f amp', 'a320 amp', 'amp a320', 'amp a320f'] },
    { docId: 'engineering-a330f-amp-iss01rev12-04may2026', group: 'manual', title: 'A330F AMP',
      aliases: ['a330f amp', 'a330 amp', 'amp a330', 'amp a330f'] },
    { docId: 'engineering-a320f-mel-16-oct-2026-temp-08dec26', group: 'manual', title: 'A320F MEL',
      aliases: ['a320f mel', 'a320 mel', 'mel a320', 'mel a320f'] },
    { docId: 'engineering-a330-mel-15sep2026', group: 'manual', title: 'A330 MEL',
      aliases: ['a330 mel', 'mel a330'] },
    { docId: 'engineering-a320f-seasonal-aircraft-maintenance-program-iss01rev00-01oct2024', group: 'manual',
      title: 'A320F Seasonal Aircraft Maintenance Program',
      aliases: ['seasonal maintenance', 'seasonal aircraft maintenance program', 'bao duong theo mua'] },
    { docId: 'engineering-preventionandcontroloffloodsandstormsprocedure-iss01rev00-jul2015', group: 'manual',
      title: 'Prevention and Control of Floods and Storms Procedure',
      aliases: ['floods and storms', 'phong chong bao lu', 'bao lu', 'storm procedure'] },
    { docId: 'ssqa-qm-iss06rev05-22sep2026', group: 'manual', title: 'QM (SSQA)',
      aliases: ['qm', 'quality manual', 'so tay chat luong'] },
    { docId: 'ssqa-smsm-iss04rev07-29apr2026', group: 'manual', title: 'SMSM (SSQA)',
      aliases: ['smsm', 'safety management system manual', 'so tay quan ly an toan'] },
    { docId: 'ssqa-ehms-iss01rev02-01aug2026', group: 'manual', title: 'EHMS (SSQA)',
      aliases: ['ehms'] },
    /* 16 SOP */
    { docId: 'sop-vjc-amo-sop-001-line-maintenance-sop-iss01rev05-28jul2026', group: 'manual', title: 'VJC-AMO-SOP-001', aliases: ['vjc-amo-sop-001', 'amo sop 001', 'amo-sop-001'] },
    { docId: 'sop-vjc-amo-sop-002-workshop-sop-iss01rev03-20jul2026', group: 'manual', title: 'VJC-AMO-SOP-002', aliases: ['vjc-amo-sop-002', 'amo sop 002', 'amo-sop-002'] },
    { docId: 'sop-vjc-amo-sop-005-store-sop-iss03rev00-20nov2026', group: 'manual', title: 'VJC-AMO-SOP-005', aliases: ['vjc-amo-sop-005', 'amo sop 005', 'amo-sop-005'] },
    { docId: 'sop-vjc-amo-sop-006-ndt-sop-iss03rev03-11may2026', group: 'manual', title: 'VJC-AMO-SOP-006', aliases: ['vjc-amo-sop-006', 'amo sop 006', 'amo-sop-006'] },
    { docId: 'sop-vjc-amo-sop-008-trainingworkorderissuanceprocedure-iss01rev02-20oct2025', group: 'manual', title: 'VJC-AMO-SOP-008', aliases: ['vjc-amo-sop-008', 'amo sop 008', 'amo-sop-008'] },
    { docId: 'sop-vjc-amo-sop-009-base-maintenance-sop-iss02rev02-30apr2026', group: 'manual', title: 'VJC-AMO-SOP-009', aliases: ['vjc-amo-sop-009', 'amo sop 009', 'amo-sop-009'] },
    { docId: 'sop-vjc-amo-sop-010-disciplinary-action-procedure-iss01rev00-20may2025', group: 'manual', title: 'VJC-AMO-SOP-010', aliases: ['vjc-amo-sop-010', 'amo sop 010', 'amo-sop-010'] },
    { docId: 'sop-vjc-eng-sop-006-interface-procedure-iss02rev01-31jan2023', group: 'manual', title: 'VJC-ENG-SOP-006', aliases: ['vjc-eng-sop-006', 'eng sop 006', 'eng-sop-006'] },
    { docId: 'sop-vjc-eng-sop-007-engineeringsop-iss05rev13-18nov2026', group: 'manual', title: 'VJC-ENG-SOP-007', aliases: ['vjc-eng-sop-007', 'eng sop 007', 'eng-sop-007'] },
    { docId: 'sop-vjc-eng-sop-014-technicalprojectprocedure-iss02rev04-10oct2026', group: 'manual', title: 'VJC-ENG-SOP-014', aliases: ['vjc-eng-sop-014', 'eng sop 014', 'eng-sop-014'] },
    { docId: 'sop-vjc-eng-sop-015-parking-storage-maintenance-procedure-iss02rev00-06feb2024', group: 'manual', title: 'VJC-ENG-SOP-015', aliases: ['vjc-eng-sop-015', 'eng sop 015', 'eng-sop-015'] },
    { docId: 'sop-vjc-eng-sop-016-supply-procedure-iss03rev00-18nov2026', group: 'manual', title: 'VJC-ENG-SOP-016', aliases: ['vjc-eng-sop-016', 'eng sop 016', 'eng-sop-016'] },
    { docId: 'sop-vjc-eng-sop-018-moc-procedure-iss01rev04-tr02-20may2026', group: 'manual', title: 'VJC-ENG-SOP-018', aliases: ['vjc-eng-sop-018', 'eng sop 018', 'eng-sop-018'] },
    { docId: 'sop-vjc-eng-sop-019-maintenancewatchsop-iss01rev00-11oct2022', group: 'manual', title: 'VJC-ENG-SOP-019', aliases: ['vjc-eng-sop-019', 'eng sop 019', 'eng-sop-019'] },
    { docId: 'sop-vjc-eng-sop-020-amos-procedure-iss02rev01-01jul2026', group: 'manual', title: 'VJC-ENG-SOP-020', aliases: ['vjc-eng-sop-020', 'eng sop 020', 'eng-sop-020'] },
    { docId: 'sop-vjc-eng-sop-022-miss-airbus-sop-iss01rev00-24oct2025', group: 'manual', title: 'VJC-ENG-SOP-022', aliases: ['vjc-eng-sop-022', 'eng sop 022', 'eng-sop-022'] }
  ];

  /* ================= Đồng nghĩa Việt–Anh chuyên ngành =================
   * Cụm đồng nghĩa (không phải cặp 1-1), khớp nguyên từ/cụm theo ranh
   * giới từ, từ mở rộng trọng số 0.6. Viết có dấu cho dễ bảo trì;
   * khi dùng sẽ fold về không dấu.
   */
  var SYNONYM_GROUPS = [
    ['bảo dưỡng', 'maintenance', 'maintain'],
    ['khai thác', 'operation', 'operations', 'operational'],
    ['phê duyệt', 'approve', 'approval', 'approved'],
    ['gia hạn', 'extension', 'extend', 'extended'],
    ['hồ sơ', 'record', 'records'],
    ['kiểm tra', 'inspection', 'check', 'inspect'],
    ['khắc phục', 'rectification', 'rectify', 'corrective action'],
    ['khuyết tật', 'defect', 'defects'],
    ['chậm chuyến', 'delay', 'delayed'],
    ['tàu bay', 'aircraft', 'aeroplane', 'airplane'],
    ['thợ máy', 'mechanic', 'technician'],
    ['chứng chỉ', 'certificate', 'certification'],
    ['đào tạo', 'training', 'train'],
    ['đánh giá', 'audit', 'assessment', 'evaluate', 'evaluation'],
    ['nhà cung cấp', 'supplier', 'vendor'],
    ['phụ tùng', 'spare part', 'spare parts', 'component', 'components'],
    ['thời hạn', 'deadline', 'interval', 'period'],
    ['lưu trữ', 'retention', 'retain', 'archive', 'storage'],
    ['trách nhiệm', 'responsibility', 'responsible'],
    ['quy trình', 'procedure', 'procedures', 'process'],
    ['điều kiện', 'condition', 'conditions', 'requirement', 'requirements'],
    ['ngoại lệ', 'exception', 'exemption', 'exempt'],
    ['sự cố', 'incident', 'occurrence'],
    ['an toàn', 'safety'],
    ['chất lượng', 'quality'],
    ['nhân viên', 'personnel', 'staff'],
    ['thiết bị', 'equipment', 'tool', 'tooling'],
    ['vật tư', 'material', 'materials'],
    ['hiệu chuẩn', 'calibration', 'calibrate'],
    ['sửa chữa', 'repair', 'overhaul'],
    ['thay thế', 'replacement', 'replace'],
    ['kiểm định', 'test', 'testing'],
    ['báo cáo', 'report', 'reports', 'reporting'],
    ['phê chuẩn', 'authorisation', 'authorization', 'authorised', 'authorized'],
    ['chứng nhận', 'certified', 'certify'],
    ['động cơ', 'engine'],
    ['cánh', 'wing'],
    ['thân tàu', 'fuselage'],
    ['càng đáp', 'landing gear'],
    ['nhiên liệu', 'fuel'],
    ['dầu', 'oil'],
    ['điện', 'electrical', 'electric'],
    ['thủy lực', 'hydraulic'],
    ['khí nén', 'pneumatic'],
    ['hạng mục', 'item', 'items'],
    ['định kỳ', 'periodic', 'periodically', 'scheduled'],
    ['không định kỳ', 'unscheduled', 'non-routine'],
    ['hỏng hóc', 'failure', 'fault', 'malfunction'],
    ['hư hỏng', 'damage', 'damaged'],
    ['mòn', 'wear'],
    ['nứt', 'crack', 'cracking'],
    ['ăn mòn', 'corrosion'],
    ['rò rỉ', 'leak', 'leakage'],
    ['quá hạn', 'overdue', 'expired', 'expiry'],
    ['hiệu lực', 'valid', 'validity', 'effective'],
    ['tạm dừng', 'suspend', 'suspension'],
    ['thu hồi', 'revoke', 'revocation', 'withdraw'],
    ['cấp lại', 'reissue', 'renewal', 'renew'],
    ['mẫu biểu', 'form', 'forms'],
    ['phụ lục', 'appendix', 'annex', 'attachment'],
    ['điều khoản', 'article', 'clause', 'provision'],
    ['mục', 'section', 'paragraph', 'chapter'],
    ['chương', 'chapter'],
    ['phần', 'part', 'chapter'],
    ['quy định', 'regulation', 'regulations', 'requirement'],
    ['tiêu chuẩn', 'standard', 'standards'],
    ['hướng dẫn', 'guidance', 'instruction', 'instructions'],
    ['sổ tay', 'manual', 'handbook'],
    ['tài liệu', 'document', 'documentation'],
    ['bản sửa đổi', 'revision', 'amendment'],
    ['ấn bản', 'issue', 'edition'],
    ['trang', 'page'],
    ['bảng', 'table'],
    ['danh mục', 'list', 'catalogue', 'catalog'],
    ['phân loại', 'category', 'classification', 'categorisation'],
    ['mức độ', 'level'],
    ['tối đa', 'maximum', 'max'],
    ['tối thiểu', 'minimum', 'min'],
    ['không quá', 'not exceed', 'no more than'],
    ['trong vòng', 'within'],
    ['trước khi', 'before', 'prior to'],
    ['sau khi', 'after', 'following'],
    ['ngay lập tức', 'immediately'],
    ['chuyến bay', 'flight'],
    ['sân bay', 'airport', 'aerodrome'],
    ['nhà chứa', 'hangar'],
    ['xưởng', 'workshop', 'shop'],
    ['tuyến', 'line'],
    ['căn cứ', 'base'],
    ['ca trực', 'shift'],
    ['bàn giao', 'handover', 'hand over'],
    ['tiếp nhận', 'receiving', 'receipt', 'acceptance'],
    ['xuất kho', 'issue', 'issuing'],
    ['nhập kho', 'receiving', 'goods receipt'],
    ['kho', 'store', 'warehouse', 'stores'],
    ['kiểm kê', 'stocktaking', 'inventory'],
    ['đóng gói', 'packing', 'packaging'],
    ['vận chuyển', 'transport', 'transportation', 'shipment'],
    ['nguy hiểm', 'dangerous', 'hazard', 'hazardous'],
    ['hàng nguy hiểm', 'dangerous goods'],
    ['cháy', 'fire'],
    ['cứu hộ', 'rescue'],
    ['khẩn cấp', 'emergency'],
    ['sơ tán', 'evacuation'],
    ['môi trường', 'environment', 'environmental'],
    ['sức khỏe', 'health'],
    ['lao động', 'labour', 'labor', 'occupational'],
    ['bảo hộ', 'protective', 'protection'],
    ['rủi ro', 'risk'],
    ['mối nguy', 'hazard'],
    ['giảm thiểu', 'mitigation', 'mitigate'],
    ['điều tra', 'investigation', 'investigate'],
    ['nguyên nhân gốc', 'root cause'],
    ['hành động khắc phục', 'corrective action'],
    ['hành động phòng ngừa', 'preventive action'],
    ['không phù hợp', 'non-conformance', 'nonconformance', 'finding'],
    ['phát hiện', 'finding', 'observation'],
    ['tuân thủ', 'compliance', 'comply', 'compliant'],
    ['giám sát', 'oversight', 'monitoring', 'supervision'],
    ['cơ quan thẩm quyền', 'competent authority', 'authority'],
    ['cục hàng không', 'caa', 'civil aviation authority'],
    ['tổ chức bảo dưỡng', 'maintenance organisation', 'maintenance organization', 'amo'],
    ['người chịu trách nhiệm', 'accountable manager'],
    ['giám đốc', 'director', 'manager'],
    ['trưởng phòng', 'head of department', 'manager'],
    ['ký', 'sign', 'signature', 'signed'],
    ['đóng dấu', 'stamp'],
    ['xác nhận', 'confirm', 'confirmation', 'verify', 'verification'],
    ['thử nghiệm', 'test', 'trial'],
    ['đo lường', 'measurement', 'measure'],
    ['giới hạn', 'limit', 'limitation', 'limits'],
    ['dung sai', 'tolerance'],
    ['áp suất', 'pressure'],
    ['nhiệt độ', 'temperature'],
    ['tốc độ', 'speed', 'velocity'],
    ['trọng lượng', 'weight'],
    ['tải trọng', 'load'],
    ['chu kỳ', 'cycle', 'cycles'],
    ['giờ bay', 'flight hours', 'flying hours'],
    ['lần hạ cánh', 'landing', 'landings'],
    ['cất cánh', 'take-off', 'takeoff'],
    ['hạ cánh', 'landing'],
    ['đỗ', 'parking', 'parked'],
    ['kéo đẩy', 'towing', 'pushback'],
    ['nạp nhiên liệu', 'nạp dầu', 'tiếp nhiên liệu', 'tra nạp nhiên liệu', 'tra nạp dầu', 'refuelling', 'refueling', 'fueling', 'fuelling', 'fuel servicing', 'defuelling', 'defueling'],
    ['vệ sinh', 'cleaning'],
    ['sơn', 'paint', 'painting'],
    ['rửa', 'wash', 'washing'],
    ['bôi trơn', 'lubrication', 'lubricate'],
    ['siết chặt', 'torque', 'tighten'],
    ['tháo', 'remove', 'removal'],
    ['lắp', 'install', 'installation', 'fit'],
    ['điều chỉnh', 'adjust', 'adjustment'],
    ['căn chỉnh', 'alignment', 'align'],
    ['hiệu chỉnh', 'adjustment', 'calibration'],
    /* ---- Bổ sung thuật ngữ chuẩn VAR mới (TT 51/2026) · MME · ICAO ---- */
    ['thay đổi thiết kế lớn', 'thay đổi lớn', 'major modification', 'major mod', 'cải tiến lớn'],
    ['thay đổi thiết kế nhỏ', 'thay đổi nhỏ', 'minor modification', 'minor mod', 'cải tiến nhỏ'],
    ['thay đổi thiết kế', 'cải tiến', 'modification', 'mod'],
    ['sửa chữa lớn', 'major repair'],
    ['sửa chữa nhỏ', 'minor repair'],
    ['chỉ lệnh đủ điều kiện bay', 'airworthiness directive', 'chỉ lệnh kỹ thuật'],
    ['thông báo kỹ thuật', 'service bulletin', 'sb'],
    ['lệnh kỹ thuật', 'engineering order', 'eo'],
    ['giấy chứng nhận loại', 'type certificate', 'tc'],
    ['bảng dữ liệu giấy chứng nhận loại', 'type certificate data sheet', 'tcds'],
    ['giấy chứng nhận loại bổ sung', 'supplemental type certificate', 'stc'],
    ['giấy chứng nhận đủ điều kiện bay', 'certificate of airworthiness', 'coa', 'c of a'],
    ['giấy chứng nhận xác nhận đủ điều kiện bay', 'airworthiness review certificate', 'arc'],
    ['giấy chứng nhận người khai thác tàu bay', 'air operator certificate', 'aoc'],
    ['tài liệu phạm vi khai thác', 'operations specifications', 'opspecs'],
    ['giấy phép bay', 'permit to fly', 'ferry flight', 'bay vận chuyển tàu bay'],
    ['duy trì đủ điều kiện bay liên tục', 'duy trì đủ điều kiện bay', 'continuing airworthiness', 'caw', 'camo'],
    ['đủ điều kiện bay', 'airworthiness', 'airworthy'],
    ['giấy phép nhân viên kỹ thuật tàu bay', 'giấy phép nhân viên bảo dưỡng', 'aircraft maintenance license', 'aml'],
    ['nhân viên xác nhận hoàn thành bảo dưỡng', 'nhân viên xác nhận', 'certifying staff'],
    ['giấy chứng nhận cho phép đưa tàu bay vào khai thác', 'xác nhận hoàn thành bảo dưỡng', 'cho phép đưa tàu bay vào khai thác', 'certificate of release to service', 'crs', 'release to service'],
    ['giấy chứng nhận cho phép khai thác', 'chứng chỉ xuất xưởng', 'authorized release certificate', 'authorised release certificate', 'form 1', 'easa form 1', '8130-3'],
    ['thiết bị có thọ mệnh', 'chi tiết giới hạn tuổi thọ', 'life limited part', 'life-limited part', 'llp'],
    ['hỏng hóc được phép trì hoãn', 'hỏng hóc trì hoãn', 'acceptable deferred defect', 'deferred defect', 'add'],
    ['hỏng hóc cấu trúc chính', 'primary structural defect'],
    ['danh mục thiết bị tối thiểu', 'minimum equipment list', 'mel', 'mmel'],
    ['danh mục sai lệch cấu hình', 'configuration deviation list', 'cdl'],
    ['nhật ký kỹ thuật', 'technical log', 'technical logbook', 'tech log', 'techlog', 'tech-log', 'etlb', 'atlb', 'tlb', 'tlp', 'tlop'],
    ['kiểm tra không phá hủy', 'non-destructive testing', 'ndt'],
    ['yếu tố con người', 'human factors'],
    ['hệ thống quản lý an toàn', 'safety management system', 'sms'],
    ['chương trình an toàn quốc gia', 'state safety programme', 'ssp'],
    ['chỉ số thực hiện an toàn', 'safety performance indicator', 'spi'],
    ['báo cáo bắt buộc', 'mandatory occurrence report', 'mor'],
    ['vụ việc', 'occurrence'],
    ['sự cố nghiêm trọng', 'serious incident'],
    ['phân tích dữ liệu bay', 'theo dõi dữ liệu bay', 'flight data analysis', 'flight data monitoring', 'fda', 'fdm'],
    ['hệ thống quản lý rủi ro mệt mỏi', 'fatigue risk management system', 'frms'],
    ['hàng hóa nguy hiểm', 'dangerous goods', 'dg'],
    ['hàng hóa comat', 'company material', 'comat'],
    ['chương trình độ tin cậy', 'reliability programme', 'reliability'],
    ['cân bằng trọng tâm', 'trọng lượng và cân bằng', 'weight and balance', 'mass and balance'],
    ['hạng mục phải kiểm tra tăng cường', 'hạng mục kiểm tra bắt buộc', 'required inspection item', 'rii'],
    ['kiểm tra kép', 'kiểm tra độc lập', 'duplicate inspection', 'independent inspection', 'di'],
    ['công việc trọng yếu', 'nhiệm vụ bảo dưỡng trọng yếu', 'critical task', 'critical tasks', 'critical maintenance task', 'critical maintenance tasks'],
    ['kiểm tra trước chuyến bay', 'pre-flight inspection'],
    ['bảo dưỡng ngoại trường', 'line maintenance'],
    ['bảo dưỡng nội trường', 'base maintenance'],
    ['bảo dưỡng phòng ngừa', 'preventive maintenance'],
    ['bảo dưỡng chuyên dụng', 'specialised maintenance'],
    ['phụ tùng nghi ngờ nguồn gốc', 'suspected unapproved part', 'sup'],
    ['tháo phụ tùng từ tàu bay khác', 'cannibalisation', 'cannibalization', 'robbery'],
    ['tàu bay dừng khai thác', 'tàu bay nằm đất', 'aircraft on ground', 'aog'],
    ['khai thác tầm bay mở rộng', 'kéo dài thời gian chuyển hướng', 'extended diversion time operations', 'edto', 'etops'],
    ['giảm phân cách cao độ tối thiểu', 'phân cách cao tối thiểu', 'rvsm'],
    ['dẫn đường theo tính năng', 'performance-based navigation', 'pbn'],
    ['dẫn đường khu vực', 'area navigation', 'rnav'],
    ['tính năng dẫn đường yêu cầu', 'required navigation performance', 'rnp'],
    ['khai thác trong điều kiện tầm nhìn hạn chế', 'low visibility operations', 'lvo', 'lvto'],
    ['tài liệu bay điện tử', 'electronic flight bag', 'efb'],
    ['hướng dẫn duy trì đủ điều kiện bay', 'instructions for continued airworthiness', 'ica'],
    ['phương pháp tuân thủ thay thế', 'alternative method of compliance', 'amoc'],
    ['tài liệu hoạch định bảo dưỡng', 'maintenance planning document', 'mpd'],
    ['tài liệu kiểm soát bảo dưỡng', 'maintenance control manual', 'mcm'],
    ['chương trình bảo dưỡng tàu bay', 'aircraft maintenance programme', 'amp'],
    ['giám đốc điều hành', 'accountable manager', 'am'],
    ['người phụ trách chính', 'nominated person', 'post holder'],
    ['giám sát viên an toàn', 'aviation safety inspector'],
    ['tổ chức thiết kế được phê chuẩn', 'design organisation approval', 'doa'],
    ['tổ chức sản xuất được phê chuẩn', 'production organisation approval', 'poa'],
    ['miễn trừ', 'exemption'],
    ['cho phép ngoại lệ', 'sai lệch', 'concession', 'variation'],
    ['quản lý thay đổi', 'management of change', 'moc'],
    ['trung tâm kiểm soát khai thác bảo dưỡng', 'maintenance operations control'],
    ['yêu cầu hành động khắc phục', 'corrective action request', 'car'],
    ['kế hoạch hành động khắc phục', 'corrective action plan', 'cap'],
    ['không tuân thủ', 'non-compliance'],
    ['giám sát tuân thủ', 'compliance monitoring'],
    ['bay kiểm tra', 'check flight', 'functional check flight'],
    ['bay chứng minh', 'proving flight'],
    ['phê chuẩn', 'approve', 'approval'],
    ['chấp thuận', 'accept', 'acceptance'],
    ['phê duyệt', 'approve', 'approval'],
    /* ---- Thuật ngữ cấu kiện / bộ phận tàu bay cho tra cứu MEL & AMP ---- */
    ['tấm sàn', 'sàn khoang hàng', 'sàn tàu bay', 'floor panel', 'floor panels', 'cargo floor', 'floor', 'flooring', 'lining panel'],
    ['khoang hàng', 'cargo compartment', 'cargo hold', 'cargo'],
    ['cửa khoang hàng', 'cargo door'],
    ['tấm ốp', 'vách ngăn', 'lining', 'liner', 'panel', 'panels'],
    ['ghế hành khách', 'ghế ngồi', 'ghế', 'passenger seat', 'seat', 'seats'],
    ['đèn', 'chiếu sáng', 'light', 'lights', 'lighting'],
    ['van', 'valve', 'valves'],
    ['bơm', 'pump', 'pumps'],
    ['cảm biến', 'đầu báo', 'sensor', 'detector', 'smoke detector'],
    ['phanh', 'brake', 'brakes'],
    ['lốp', 'bánh xe', 'tire', 'tyre', 'wheel'],
    ['kính chắn gió', 'cửa sổ', 'windshield', 'window'],
    ['điều hòa', 'air conditioning', 'pack'],
    ['nhà vệ sinh', 'buồng vệ sinh', 'lavatory'],
    ['bếp', 'khu vực bếp', 'galley'],
    ['ô xy', 'oxy', 'oxygen'],
    ['bình chữa cháy', 'chữa cháy', 'fire extinguisher', 'fire extinguishing'],
    ['cửa thoát hiểm', 'emergency exit', 'slide'],
    ['cửa tàu bay', 'passenger door', 'door'],
    ['dây an toàn', 'seat belt', 'seatbelt'],
    ['hệ thống liên lạc', 'interphone', 'pa system', 'vhf', 'hf'],
    ['c-duct', 'c duct', 'thrust reverser cowl'],
    /* ---- Trích từ CASR-VN Song ngữ Anh-Việt (Phụ lục I & II) ---- */
    ['bác sĩ khám sức khỏe nhân viên hàng không', 'aviation medical examiner'],
    ['bản tóm tắt thỏa thuận', 'summary of the agreement'],
    ['bằng chứng tuân thủ', 'evidence of compliance'],
    ['bao bì', 'packaging'],
    ['bao bì ngoài', 'overpack'],
    ['bảo dưỡng edto kép (edto dual maintenance)', 'edto dual maintenance'],
    ['bay biển đường dài', 'extended over-water flight'],
    ['bộ quần áo sinh tồn tích hợp', 'integrated survival suit'],
    ['các chất kích thích thần kinh gồm', 'psychoactive substances, comprising'],
    ['các yêu cầu đủ điều kiện bay thích hợp', 'appropriate airworthiness requirements'],
    ['căn cứ chính của thành viên tổ bay', 'home base of a crew member'],
    ['cánh quạt', 'propeller'],
    ['chỉ lệnh dừng bay', 'grounding order'],
    ['chỉ số thực hiện an toàn (spi)', 'safety performance indicator (spi)'],
    ['chịu lửa', 'fireproof'],
    ['chống cháy', 'fire resistant'],
    ['chủng loại tàu bay', 'category of aircraft'],
    ['chuỗi các chuyến bay', 'series of flights'],
    ['chuyến bay ifr', 'ifr flight'],
    ['chuyến bay vfr', 'vfr flight'],
    ['chuyển sân', 'positioning'],
    ['cơ quan ats có thẩm quyền', 'appropriate ats authority'],
    ['cự ly hạ cánh khả dụng (lda)', 'landing distance available (lda)'],
    ['cự ly tăng tốc - dừng khả dụng (asda)', 'accelerate-stop distance available (asda)'],
    ['đặc tính dẫn đường', 'navigation specification'],
    ['đặc tính tính năng giám sát theo yêu cầu (rsp)', 'required surveillance performance (rsp) specification'],
    ['đặc tính tính năng liên lạc theo yêu cầu (rcp)', 'required communication performance (rcp) specification'],
    ['đại tu', 'overhaul'],
    ['dẫn đường khu vực (rnav)', 'area navigation (rnav)'],
    ['dẫn đường theo tính năng (pbn)', 'performance-based navigation (pbn)'],
    ['danh mục sai lệch cấu hình tàu bay (cdl)', 'configuration deviation list (cdl)'],
    ['danh mục thiết bị tối thiểu (mel)', 'minimum equipment list (mel)'],
    ['danh mục thiết bị tối thiểu gốc (mmel)', 'master minimum equipment list (mmel)'],
    ['đêm', 'night'],
    ['đêm theo giờ địa phương', 'local night'],
    ['dịch vụ mặt đất', 'ground handling services'],
    ['điểm không thể quay lại (pnr)', 'point of no return (pnr)'],
    ['điểm quyết định cất cánh', 'take-off decision point'],
    ['điểm quyết định hạ cánh (ldp)', 'landing decision point (ldp)'],
    ['điểm xác định sau cất cánh (dpato)', 'defined point after take-off (dpato)'],
    ['điểm xác định trước hạ cánh (dpbl)', 'defined point before landing (dpbl)'],
    ['điều kiện khí tượng bay bằng mắt (vmc)', 'visual meteorological conditions (vmc)'],
    ['điều kiện khí tượng bay bằng thiết bị (imc)', 'instrument meteorological conditions (imc)'],
    ['độ cao khí áp', 'pressure altitude'],
    ['độ cao quyết định (da/h)', 'decision altitude/height (da/h)'],
    ['động cơ trọng yếu', 'critical engine'],
    ['dữ liệu đủ điều kiện bay', 'airworthiness data'],
    ['đường cất hạ cánh bị nhiễm bẩn', 'contaminated runway'],
    ['đường cất hạ cánh khô', 'dry runway'],
    ['đường cất hạ cánh ướt', 'wet runway'],
    ['elt tự động triển khai (elt(ad))', 'automatic deployable elt (elt(ad))'],
    ['giai đoạn cất cánh và bay lấy độ cao ban đầu', 'take-off and initial climb phase'],
    ['giai đoạn tiếp cận và hạ cánh - đối với trực thăng', 'approach and landing phase — for helicopters'],
    ['giám sát theo tính năng (pbs)', 'performance-based surveillance (pbs)'],
    ['giám sát viên an toàn lĩnh vực y tế hàng không', 'aeromedical safety inspector'],
    ['giấy chứng nhận sức khỏe nhân viên hàng không', 'aviation personnel medical certificate'],
    ['giờ tham chiếu', 'reference time'],
    ['hàng hóa', 'cargo'],
    ['hành lý', 'baggage'],
    ['hành vi can thiệp bất hợp pháp', 'act of unlawful interference'],
    ['hành vi có thể quan sát được (ob)', 'observable behaviour (ob)'],
    ['hệ thống bảo dưỡng tương đương', 'equivalent maintenance system'],
    ['hệ thống hiển thị hình ảnh kết hợp (cvs)', 'combined vision system (cvs)'],
    ['hệ thống quan sát tăng cường (evs)', 'enhanced vision system (evs)'],
    ['hệ thống quan sát tổng hợp (svs)', 'synthetic vision system (svs)'],
    ['hệ thống tài liệu an toàn bay', 'flight safety documents system'],
    ['hệ thống trọng yếu khai thác edto', 'edto significant system'],
    ['hồ sơ đủ điều kiện bay liên tục', 'continuing airworthiness records'],
    ['hồ sơ xác nhận hoàn thành bảo dưỡng', 'certificate of release to service'],
    ['hoạt động khai thác trong điều kiện tầm nhìn hạn chế (lvo)', 'low visibility operations (lvo)'],
    ['hỏng hóc cấu trúc chính', 'primary structural failure'],
    ['hỏng hóc nguồn tách rời (discrete source damage)', 'discrete source damage'],
    ['huấn luyện được phê chuẩn', 'approved training'],
    ['huấn luyện và đánh giá dựa trên năng lực', 'competency-based training and assessment'],
    ['kế hoạch bay hiện hành (cpl)', 'current flight plan (cpl)'],
    ['kế hoạch bay khai thác', 'operational flight plan'],
    ['kế hoạch bay không lưu', 'ats flight plan'],
    ['kế hoạch bay sơ bộ (pfp)', 'preliminary flight plan (pfp)'],
    ['kết luận y khoa được công nhận', 'accredited medical conclusion'],
    ['khai thác ngoài khơi', 'offshore operations'],
    ['khai thác tầm bay mở rộng (edto)', 'extended diversion time operations (edto)'],
    ['khoảng thời gian bay đối với máy bay', 'flight time — aeroplanes'],
    ['khoảng thời gian bay đối với trực thăng', 'flight time — helicopters'],
    ['khoảng thời gian thực hiện nhiệm vụ bay', 'flight duty period'],
    ['không áp dụng', 'not applicable'],
    ['không tương hợp', 'incompatible'],
    ['khu vực đông dân cư', 'congested area'],
    ['khu vực tiếp cận và cất cánh cuối cùng (fato)', 'final approach and take-off area (fato)'],
    ['khung giờ trũng sinh học', 'window of circadian low'],
    ['kiểm soát khai thác', 'operational control'],
    ['kiện hàng', 'package'],
    ['kỹ năng người lái tàu bay', 'airmanship'],
    ['lịch bay gián đoạn', 'disruptive schedule'],
    ['liên lạc theo tính năng (pbc)', 'performance-based communication (pbc)'],
    ['lô hàng', 'consignment'],
    ['loại tàu bay', 'aircraft type'],
    ['lỗi', 'error'],
    ['màn hình hiển thị thị trường trước (hud)', 'head-up display (hud)'],
    ['máy bay lớn', 'large aeroplane'],
    ['máy bay nhỏ', 'small aeroplane'],
    ['máy bay tiêu chuẩn tính năng hạng a', 'performance class a aeroplane'],
    ['máy bay tiêu chuẩn tính năng hạng b', 'performance class b aeroplane'],
    ['máy bay tiêu chuẩn tính năng hạng c', 'performance class c aeroplane'],
    ['máy phát định vị khẩn cấp (elt)', 'emergency locator transmitter (elt)'],
    ['mệt mỏi', 'fatigue'],
    ['mô hình năng lực điều chỉnh', 'adapted competency model'],
    ['môi trường khắc nghiệt ngoài khu vực đông dân cư', 'hostile environment outside a congested area'],
    ['môi trường khắc nghiệt trong khu vực đông dân cư', 'hostile environment within a congested area'],
    ['môi trường không khắc nghiệt trong hoạt động của trực thăng', 'non-hostile environment in helicopter operations'],
    ['mực bay bằng', 'cruising level'],
    ['mức mục tiêu an toàn (tls)', 'target level of safety (tls)'],
    ['năm theo lịch', 'calendar year'],
    ['năng định', 'rating'],
    ['năng lực', 'competency'],
    ['năng lực con người', 'human performance'],
    ['ngày miễn hoàn toàn khỏi mọi nhiệm vụ', 'day free of all duty'],
    ['ngày theo giờ địa phương', 'local day'],
    ['ngày theo lịch', 'calendar day'],
    ['người chỉ huy tàu bay dưới sự giám sát', 'pilot-in-command under supervision'],
    ['người lái thay thế khi bay bằng', 'cruise relief pilot'],
    ['ngưỡng thời gian bay', 'threshold time'],
    ['nhà khai thác bưu chính được chỉ định', 'designated postal operator'],
    ['nhân viên điều độ khai thác bay/nhân viên điều phối chuyến bay', 'flight operations officer/flight dispatcher'],
    ['nhiệm vụ', 'duty'],
    ['nhiệm vụ đêm', 'night duty'],
    ['nhiệm vụ dự bị', 'standby duty'],
    ['nhiệm vụ dự bị khác', 'other standby'],
    ['nhiệm vụ dự bị tại sân bay', 'airport standby'],
    ['nhiệm vụ dự phòng', 'reserve duty'],
    ['nhiệm vụ ngắt quãng', 'split duty'],
    ['nhiệm vụ quay vòng', 'rotation'],
    ['nhiên liệu trọng yếu khai thác edto', 'edto critical fuel'],
    ['nơi nghỉ', 'accommodation'],
    ['nơi nghỉ phù hợp', 'suitable accommodation'],
    ['nơi ở thích hợp', 'suitable lodging'],
    ['phân đoạn tiếp cận cuối (fas)', 'final approach segment (fas)'],
    ['phân loại tải trọng trực thăng', 'helicopter class of external load'],
    ['phê chuẩn (khi liên quan tới hàng hóa nguy hiểm)', 'approval (in relation to dangerous goods)'],
    ['phương thức tiếp cận bằng thiết bị (iap)', 'instrument approach procedure (iap)'],
    ['phương thức tiếp cận có chỉ dẫn theo phương thẳng đứng (apv)', 'approach procedure with vertical guidance (apv)'],
    ['phương thức tiếp cận không chính xác (npa)', 'non-precision approach (npa) procedure'],
    ['quản lý lỗi', 'error management'],
    ['quản lý mối đe dọa', 'threat management'],
    ['quản lý sai lỗi', 'error management'],
    ['quốc gia của người khai thác', 'state of the operator'],
    ['quốc gia của sân bay', 'state of the aerodrome'],
    ['quốc gia đến', 'state of destination'],
    ['quốc gia xuất phát', 'state of origin'],
    ['sai số đồng hồ đo độ cao (ase)', 'altimetry system error (ase)'],
    ['sai số thẳng đứng tổng (tve)', 'total vertical error (tve)'],
    ['sân bay biệt lập', 'isolated aerodrome'],
    ['sân bay trực thăng trên cao', 'elevated heliport'],
    ['sân bay, bãi cất hạ cánh trực thăng dự bị', 'alternate heliport/helideck'],
    ['số un', 'un number'],
    ['sự cố do hàng hóa nguy hiểm', 'dangerous goods incident'],
    ['sự phụ thuộc vào chất kích thích', 'substance dependence'],
    ['tài liệu bay điện tử (efb)', 'electronic flight bag (efb)'],
    ['tài liệu hướng dẫn khai thác', 'operations manual'],
    ['tài liệu hướng dẫn kỹ thuật', 'technical instructions'],
    ['tài liệu khai thác tàu bay', 'aircraft operating manual'],
    ['tai nạn do hàng hóa nguy hiểm', 'dangerous goods accident'],
    ['tạm nghỉ', 'break'],
    ['tầm nhìn đường cất hạ cánh (rvr)', 'runway visual range (rvr)'],
    ['tàu bay bắt buộc khai thác với lái phụ', 'aircraft required to be operated with a co-pilot'],
    ['tàu bay chở hàng', 'cargo aircraft'],
    ['tàu bay chở khách', 'passenger aircraft'],
    ['tàu bay cơ bản', 'basic aircraft'],
    ['tàu bay động lực phức tạp (complex motor-powered aircraft)', 'complex motor-powered aircraft'],
    ['tàu bay được phê chuẩn khai thác một người lái', 'aircraft approved for single-pilot operation'],
    ['tàu bay tiên tiến', 'advanced aircraft'],
    ['tháng theo lịch', 'calendar month'],
    ['thành viên tổ bay dự phòng', 'reserve crew member'],
    ['thay đổi thiết kế nhỏ', 'minor design change'],
    ['thẻ nhận dạng phê chuẩn đủ điều kiện bay', 'airworthiness approval tag'],
    ['theo dõi tàu bay', 'aircraft tracking'],
    ['thiết bị chất xếp', 'unit load device'],
    ['thiết bị chất xếp hàng hóa', 'cargo unit load device'],
    ['thiết bị ghi chuyến bay', 'flight recorder'],
    ['thiết bị ghi chuyến bay tự động kích hoạt (adfr)', 'automatic deployable flight recorder (adfr)'],
    ['thiết bị tàu bay', 'aircraft equipment'],
    ['thời gian bay', 'flight time'],
    ['thời gian bay bằng thiết bị', 'instrument flight time'],
    ['thời gian bay chuyển hướng tối đa', 'maximum diversion time'],
    ['thời gian bay đơn', 'solo flight time'],
    ['thời gian bay đường dài', 'cross-country flight time'],
    ['thời gian có mặt nhận nhiệm vụ', 'reporting time'],
    ['thời gian huấn luyện có giáo viên bay kèm', 'dual instruction flight time'],
    ['thời gian làm nhiệm vụ', 'duty period'],
    ['thời gian làm nhiệm vụ', 'duty period'],
    ['thời gian làm nhiệm vụ bay (fdp)', 'flight duty period (fdp)'],
    ['thời gian nghỉ ngơi', 'rest period'],
    ['thời gian thiết bị', 'instrument time'],
    ['thời gian thông báo', 'notification time'],
    ['thời gian thực hành thiết bị trên mặt đất', 'instrument ground time'],
    ['thời gian trực dự bị', 'standby time'],
    ['thông tin khí tượng', 'meteorological information'],
    ['thử nghiệm trên không', 'flight test'],
    ['thùng (bộ phận) cẩu hàng của trực thăng', 'helicopter external cargo unit'],
    ['tiếp cận cuối giảm độ cao liên tục (cdfa)', 'continuous descent final approach (cdfa)'],
    ['tiêu chí thực hiện', 'performance criteria'],
    ['tiêu chuẩn khai thác tối thiểu của sân bay', 'aerodrome operating minima'],
    ['tiêu chuẩn năng lực', 'competency standard'],
    ['tín chỉ khai thác', 'operational credit'],
    ['tính năng hoạt động - trực thăng', 'performance — helicopters'],
    ['tổ lái tăng cường', 'augmented flight crew'],
    ['trạng thái đã đồng bộ nhịp sinh học', 'acclimatised'],
    ['trọng lượng tối đa', 'maximum mass'],
    ['vật liệu chịu lửa', 'fireproof material'],
    ['vật tư', 'materiel'],
    ['vtoss', 'vtoss'],
    ['tổ chức huấn luyện', 'training organisation'],
    ['người đề nghị', 'applicant'],
    ['rnp tiên tiến (advanced rnp)', 'advanced rnp', 'a-rnp'],
    ['hệ thống tăng cường trên tàu bay', 'aircraft-based augmentation system', 'abas'],
    ['hệ thống tránh va chạm trên không', 'airborne collision avoidance system', 'acas'],
    ['giám sát tự động phụ thuộc', 'automatic dependent surveillance', 'ads'],
    ['hệ thống điều khiển bay tự động', 'automatic flight control system', 'afcs'],
    ['tài liệu hướng dẫn bay', 'aircraft flight manual', 'afm'],
    ['tập thông báo tin tức hàng không', 'aeronautical information publication', 'aip'],
    ['chu kỳ cập nhật dữ liệu hàng không', 'aeronautical information regulation and control', 'airac'],
    ['tổ chức bảo dưỡng phê chuẩn', 'approved maintenance organisation', 'amo'],
    ['giấy chứng nhận người khai thác', 'air operator certificate', 'aoc'],
    ['sai số đồng hồ đo độ cao', 'altimetry system error', 'ase'],
    ['kiểm soát không lưu', 'air traffic control', 'atc'],
    ['dịch vụ không lưu', 'air traffic services', 'ats'],
    ['dẫn đường thẳng đứng khí áp', 'barometric vertical navigation', 'baro-vnav'],
    ['tiếp cận bằng thiết bị loại i', 'category i instrument approach', 'cat i'],
    ['tiếp cận bằng thiết bị loại ii', 'category ii instrument approach', 'cat ii'],
    ['tiếp cận bằng thiết bị loại iii', 'category iii instrument approach', 'cat iii'],
    ['danh mục sai lệch cấu hình tàu bay', 'configuration deviation list', 'cdl'],
    ['tài liệu cấu hình, bảo dưỡng và quy trình edto', 'edto configuration, maintenance and procedures document', 'cmp'],
    ['liên lạc dữ liệu giữa người lái và kiểm soát viên không lưu', 'controller-pilot data link communications', 'cpdlc'],
    ['tiêu chuẩn kỹ thuật chứng nhận', 'certification specifications', 'cs'],
    ['tiêu chuẩn kỹ thuật chứng nhận đối với trực thăng nhỏ', 'certification specifications for small rotorcraft', 'cs-27'],
    ['tiêu chuẩn kỹ thuật chứng nhận đối với trực thăng lớn', 'certification specifications for large rotorcraft', 'cs-29'],
    ['hệ thống kết hợp hình ảnh', 'combined vision system', 'cvs'],
    ['độ cao ra quyết định', 'decision altitude', 'da'],
    ['chiều cao quyết định', 'decision height', 'dh'],
    ['thiết bị đo cự ly', 'distance measuring equipment', 'dme'],
    ['khai thác kéo dài thời gian bay chuyển hướng', 'extended diversion time operations', 'edto'],
    ['hệ thống hỗ trợ tầm nhìn tăng cường', 'enhanced flight vision system', 'efvs'],
    ['hệ thống hỗ trợ tầm nhìn tăng cường đến hạ cánh', 'enhanced flight vision system to landing', 'efvs-a'],
    ['hệ thống hỗ trợ tầm nhìn tăng cường đến độ cao quyết định', 'enhanced flight vision system to decision height', 'efvs-l'],
    ['máy phát định vị khẩn nguy', 'emergency locator transmitter', 'elt'],
    ['elt tự động kích hoạt', 'automatic deployable elt', 'elt (ad)'],
    ['elt tự động cố định', 'automatic fixed elt', 'elt (af)'],
    ['elt tự động xách tay', 'automatic portable elt', 'elt (ap)'],
    ['elt cứu nạn', 'survival elt', 'elt (s)'],
    ['tiêu chuẩn kỹ thuật tối thiểu châu âu', 'european technical standard order', 'etso'],
    ['hệ thống hỗ trợ tầm nhìn tăng cường', 'enhanced vision system', 'evs'],
    ['quy định của cục hàng không liên bang hoa kỳ', 'federal aviation regulations of the united states', 'far'],
    ['khu vực tiếp cận và cất cánh cuối cùng', 'final approach and take-off area', 'fato'],
    ['mực bay', 'flight level', 'fl'],
    ['hệ thống quản lý chuyến bay', 'flight management system', 'fms'],
    ['đánh giá an toàn khai thác bay', 'flight operational safety assessment', 'fosa'],
    ['thiết bị huấn luyện giả định', 'flight simulation training device', 'fstd'],
    ['sai số kỹ thuật bay', 'flight technical error', 'fte'],
    ['tính năng hệ thống tăng cường tín hiệu mặt đất loại d', 'gbas approach service type d', 'gast d'],
    ['hệ thống tăng cường tín hiệu mặt đất', 'ground-based augmentation system', 'gbas'],
    ['hệ thống hạ cánh dẫn đường vệ tinh', 'gbas landing system', 'gls'],
    ['hệ thống vệ tinh dẫn đường toàn cầu', 'global navigation satellite system', 'gnss'],
    ['dịch vụ y tế khẩn nguy bằng trực thăng', 'helicopter emergency medical service', 'hems'],
    ['khai thác cẩu tời bằng trực thăng', 'helicopter hoist operations', 'hho'],
    ['khai thác trực thăng ngoài khơi', 'helicopter offshore operations', 'hofo'],
    ['hệ thống cảnh báo và nhận biết địa hình cho trực thăng', 'helicopter terrain awareness and warning system', 'htaws'],
    ['hệ thống hiển thị thông tin trên kính lái', 'head-up display', 'hud'],
    ['hệ thống hiển thị thông tin trên kính lái đến điểm chạm bánh', 'head-up display landing system (head-up display to touchdown)', 'hudls'],
    ['quy tắc bay bằng thiết bị', 'instrument flight rules', 'ifr'],
    ['hệ thống hạ cánh bằng thiết bị', 'instrument landing system', 'ils'],
    ['điều kiện khí tượng bay bằng thiết bị', 'instrument meteorological conditions', 'imc'],
    ['hệ thống dẫn đường quán tính', 'inertial navigation system', 'ins'],
    ['hệ thống dẫn đường quán tính hoặc hệ thống tham chiếu', 'inertial navigation system or inertial reference system', 'ins/irs/iru'],
    ['hệ thống tham chiếu quán tính', 'inertial reference system', 'irs'],
    ['lô-gram', 'kilogram', 'kg'],
    ['knot', 'kt'],
    ['thời điểm quyết định hạ cánh', 'landing decision point', 'ldp'],
    ['bay khai thác dưới sự giám sát', 'line flying under supervision', 'lifus'],
    ['lít', 'litre'],
    ['dẫn đường theo phương ngang', 'lateral navigation', 'lnav'],
    ['giá trị tiếp cận lp', 'lp approach minima', 'lp'],
    ['giá trị tiếp cận lpv', 'lpv approach minima', 'lpv'],
    ['cất cánh trong điều kiện tầm nhìn hạn chế', 'low visibility take-off', 'lvto'],
    ['độ cao giảm thấp tối thiểu', 'minimum descent altitude', 'mda'],
    ['chiều cao giảm thấp tối thiểu', 'minimum descent height', 'mdh'],
    ['độ cao giảm thấp tối thiểu/chiều cao giảm thấp tối thiểu', 'minimum descent altitude/minimum descent height', 'mda/h'],
    ['hệ thống hạ cánh vi ba', 'microwave landing system', 'mls'],
    ['danh mục thiết bị tối thiểu gốc', 'master minimum equipment list', 'mmel'],
    ['tiêu chuẩn tính năng dẫn đường tối thiểu', 'minimum navigation performance specifications', 'mnps'],
    ['vùng trời mực bay cao bắc đại tây dương', 'north atlantic high level airspace', 'nat hla'],
    ['thiết bị dẫn đường', 'navigation aid', 'navaid'],
    ['hải lý', 'nautical mile', 'nm'],
    ['thông báo hàng không', 'notice to airmen', 'notam'],
    ['sai số hệ thống dẫn đường', 'navigation system error', 'nse'],
    ['độ cao hết chướng ngại vật', 'obstacle clearance altitude', 'oca'],
    ['độ cao vượt chướng ngại vật hoặc chiều cao vượt chướng', 'obstacle clearance altitude or obstacle clearance height', 'oca/h'],
    ['chiều cao hết chướng ngại vật', 'obstacle clearance height', 'och'],
    ['một động cơ không hoạt động', 'one engine inoperative', 'oei'],
    ['sai số xác định đường bay', 'path definition error', 'pde'],
    ['thiết bị đo độ cao vô tuyến', 'radio altimeter', 'ra'],
    ['giám sát tính toàn vẹn độc lập bằng máy thu', 'receiver autonomous integrity monitoring', 'raim'],
    ['trung tâm hiệp đồng chỉ huy cứu nạn', 'rescue coordination centre', 'rcc'],
    ['tính năng giám sát theo yêu cầu', 'required surveillance performance [as printed in the source]', 'rbs'],
    ['tính năng liên lạc theo yêu cầu', 'required communication performance', 'rcp'],
    ['bay theo cung đến điểm xác định', 'radius to fix', 'rf'],
    ['kế hoạch bay lặp lại', 'repetitive flight plan', 'rpl'],
    ['trung tâm cứu nạn phụ', 'rescue sub-centre', 'rsc'],
    ['chỉ số giám sát theo tính năng', 'required surveillance performance specification', 'rsp'],
    ['tầm nhìn đường cất hạ cánh', 'runway visual range', 'rvr'],
    ['giảm phân cách cao độ tối thiểu', 'reduced vertical separation minimum', 'rvsm'],
    ['tiếp cận bằng thiết bị loại i áp dụng tín chỉ khai thác', 'category i instrument approach with operational credit', 'sa cat i'],
    ['tiếp cận bằng thiết bị loại ii áp dụng tín chỉ khai thác', 'category ii instrument approach with operational credit', 'sa cat ii'],
    ['hệ thống tăng cường dựa trên vệ tinh', 'satellite-based augmentation system', 'sbas'],
    ['khai thác máy bay một động cơ tuabin trong điều kiện khí', 'single-engine turbine-powered aeroplane operations in instrument', 'set-imc'],
    ['phương thức khởi hành tiêu chuẩn bằng thiết bị', 'standard instrument departure', 'sid'],
    ['khu vực tìm kiếm cứu nạn', 'search and rescue region', 'srr'],
    ['phương thức đến tiêu chuẩn bằng thiết bị', 'standard instrument arrival', 'star'],
    ['hệ thống tạo ảnh tổng hợp', 'synthetic vision system', 'svs'],
    ['hệ thống cảnh báo địa hình', 'terrain awareness and warning system', 'taws'],
    ['sai số hệ thống tổng hợp', 'total system error', 'tse'],
    ['tiêu chuẩn kỹ thuật tối thiểu', 'technical standard order', 'tso'],
    ['lỗi thẳng đứng hoàn toàn', 'total vertical error', 'tve'],
    ['quy tắc bay bằng mắt', 'visual flight rules', 'vfr'],
    ['hệ thống theo dõi tình trạng rung', 'vibration health monitoring', 'vhm'],
    ['dẫn đường theo phương thẳng đứng', 'vertical navigation', 'vnav'],
    ['đài dẫn đường vô tuyến vhf đa hướng', 'vhf omnidirectional radio range', 'vor'],
    ['khung giờ nhịp sinh học thấp', 'window of circadian low', 'wocl'],
    ['là các loại tàu bay hạng nhẹ có người lái như máy bay cánh', 'ela1'],
    ['là các loại tàu bay hạng nhẹ có người lái như máy bay cánh', 'ela2']
  ];

  var STOPWORDS = {};
  ('la va cua cho trong tren duoi voi cac nhung mot nhung nay do kia thi ma de duoc co khong ' +
   'the a an and or of to in on for with by at from as is are be shall should may must will ' +
   'khi neu ve theo tai tu den sau truoc giua moi tat ca cac nao ai gi sao the nao bao nhieu ' +
   'toi ban minh chung ta ho no hay hoac cung da dang se bi duoc lam ra vao len xuong qua lai ' +
   'cach nen chon muon hoi biet ngon nha mai hom dau nhi nhe ha vay chua roi giup xem tim viet ko')
    .split(' ').forEach(function (w) { STOPWORDS[w] = true; });

  /* ========================= Chuẩn hóa ========================= */
  function foldText(s) {
    if (s == null) return '';
    s = String(s).toLowerCase();
    // đ không tách được bằng NFD nên xử lý riêng trước.
    s = s.replace(/đ/g, 'd');
    if (s.normalize) {
      s = s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    }
    return s;
  }
  function hasDiacritics(s) {
    return /[àáảãạăắằẳẵặâấầẩẫậèéẻẽẹêếềểễệìíỉĩịòóỏõọôốồổỗộơớờởỡợùúủũụưứừửữựỳýỷỹỵđ]/i.test(String(s || ''));
  }
  function tokenize(folded) {
    return folded.match(/[a-z0-9]+(?:[.\-/][a-z0-9]+)*/g) || [];
  }
  function contentTokens(folded) {
    return tokenize(folded).filter(function (t) {
      return t.length > 1 && !STOPWORDS[t];
    });
  }
  function escapeRegExp(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
  // Khớp cụm nguyên từ theo ranh giới từ trên bản không dấu.
  function phraseInText(phraseFold, textFold) {
    if (!phraseFold || !textFold) return false;
    var re = new RegExp('(^|[^a-z0-9])' + escapeRegExp(phraseFold) + '([^a-z0-9]|$)');
    return re.test(textFold);
  }

  /* ========================= Intent ========================= */
  var INTENT_RULES = [
    ['deadline', ['bao lau', 'thoi han', 'trong vong', 'han chot', 'truoc khi', 'sau khi',
      'ngay', 'thang', 'nam', 'gio', 'tuan', 'dinh ky', 'chu ky', 'gia han', 'het han', 'qua han']],
    ['responsibility', ['ai ', 'ai?', 'trach nhiem', 'phu trach', 'phe duyet', 'ky ', 'chiu trach nhiem',
      'tham quyen', 'nguoi nao', 'bo phan nao', 'phong nao']],
    ['procedure', ['quy trinh', 'cac buoc', 'trinh tu', 'thuc hien the nao', 'cach ', 'huong dan',
      'buoc nao', 'lam the nao', 'thu tuc']],
    ['condition', ['dieu kien', 'truong hop', 'ngoai le', 'khi nao', 'neu ', 'tru khi',
      'mien', 'khong ap dung', 'chi khi', 'duoc phep', 'co duoc']],
    ['definition', ['la gi', 'dinh nghia', 'duoc hieu', 'khai niem', 'nghia la', 'viet tat']],
    ['lookup', ['dieu ', 'muc ', 'mau ', 'phu luc', 'so hieu', 'ma so', 'trang ']]
  ];
  function detectIntents(queryFold) {
    var q = ' ' + foldText(queryFold) + ' ';
    var out = [];
    INTENT_RULES.forEach(function (rule) {
      var hit = rule[1].some(function (sig) { return q.indexOf(sig) !== -1; });
      if (hit) out.push(rule[0]);
    });
    // Mã tài liệu / số hiệu rõ ràng => lookup.
    if (/\b(vjc[- ](amo|eng)[- ]sop[- ]\d+|\d{3}\/\d{4}|nd[- ]?\d{3}|sop[- ]\d+)\b/.test(q) &&
        out.indexOf('lookup') === -1) out.push('lookup');
    return out;
  }

  // Tín hiệu intent trong câu trích (bản không dấu).
  var INTENT_SENTENCE_SIGNALS = {
    deadline: /\b\d+\s*(ngay|thang|nam|gio|tuan|phut|days?|months?|years?|hours?|weeks?)\b|trong vong|khong qua|toi thieu|toi da|within|not exceed|maximum|minimum/,
    responsibility: /chiu trach nhiem|phe duyet|ky\b|giam doc|truong phong|accountable manager|qa manager|quality manager|responsible|approve|signed by/,
    procedure: /^\s*(\d+[.)]|[-•])|buoc|trinh tu|thuc hien|step|procedure/,
    condition: /tru truong hop|ngoai tru|chi khi|neu\b|khong ap dung|mien\b|except|unless|only if|not applicable|exempt/,
    definition: /\bla\b|duoc hieu la|nghia la|means|defined as|refers to/,
    lookup: /\b(dieu|muc|mau|phu luc|article|section|appendix|form)\s+[0-9ivx]/
  };
  var EXCEPTION_RE = /tru truong hop|ngoai tru|ngoai le|khong ap dung|chi khi|except|unless|not applicable|exempt/;

  /* ==================== Nhận diện tài liệu đích ==================== */
  // Trả về [{docId, group, title, alias, aliasLength}] longest-match trước;
  // alias ngắn bị alias dài của cùng/khác tài liệu "nuốt" sẽ bị loại.
  function detectTargetDocs(queryFold, rawQuery) {
    var q = foldText(queryFold);
    var raw = rawQuery != null ? String(rawQuery) : null;
    var matches = [];
    DOC_ALIASES.forEach(function (doc) {
      doc.aliases.forEach(function (alias) {
        var a = foldText(alias);
        if (phraseInText(a, q)) {
          // Alias viet tat ngan (<=4 chu cai ASCII nhu "dap", "coc", "var"):
          // doi chieu tren ban goc co dau de "càng đáp" KHONG khop nham "DAP".
          if (raw && a.length <= 4 && /^[a-z]+$/.test(a)) {
            var rawRe = new RegExp('(?:^|[^A-Za-zÀ-ỹ0-9đĐ])' + escapeRegExp(a) + '(?:$|[^A-Za-zÀ-ỹ0-9đĐ])', 'i');
            if (!rawRe.test(raw)) return;
          }
          matches.push({ docId: doc.docId, group: doc.group, title: doc.title,
                         alias: a, aliasLength: a.length });
        }
      });
    });
    matches.sort(function (x, y) { return y.aliasLength - x.aliasLength; });
    var kept = [], seenDoc = {};
    matches.forEach(function (m) {
      if (seenDoc[m.docId]) return; // giữ alias dài nhất cho mỗi tài liệu
      // Bỏ alias ngắn nằm trọn trong alias dài đã giữ của tài liệu khác
      // (vd "mopm" trong "caat mopm" -> chỉ giữ CAAT MOPM).
      var swallowed = kept.some(function (k) {
        return k.alias !== m.alias && phraseInText(m.alias, k.alias);
      });
      if (swallowed) return;
      seenDoc[m.docId] = true;
      kept.push(m);
    });
    return kept;
  }

  /* ==================== Mở rộng đồng nghĩa ==================== */
  var SYNONYM_INDEX = null; // folded phrase -> [folded phrases cùng nhóm]
  function buildSynonymIndex() {
    SYNONYM_INDEX = {};
    SYNONYM_GROUPS.forEach(function (group) {
      var folded = group.map(foldText);
      folded.forEach(function (term) {
        SYNONYM_INDEX[term] = folded.filter(function (t) { return t !== term; });
      });
    });
  }
  buildSynonymIndex();

  var GENERIC_FRAME_PHRASES = {
    'quy trinh': 1, 'quy dinh': 1, 'huong dan': 1, 'noi dung': 1,
    'yeu cau': 1, 'tieu chuan': 1, 'thu tuc': 1, 'tai lieu': 1
  };
  var GENERIC_FRAME_TOKENS = {
    quy: 1, trinh: 1, dinh: 1, huong: 1, dan: 1, noi: 1, dung: 1,
    yeu: 1, cau: 1, tieu: 1, chuan: 1, thu: 1, tuc: 1, tai: 1, lieu: 1
  };

  // Trả về [{term, weight, expanded}] — gốc 1.0, mở rộng 0.6, khớp nguyên cụm.
  function expandQuery(queryFold, scope) {
    var q = foldText(queryFold);
    var out = [], seen = {};
    var qTokens = contentTokens(q);
    var scopeGeneric = scope === 'mel'
      ? { mel: 1 }
      : (scope === 'amp' ? { amp: 1, task: 1, card: 1, taskcard: 1, taskcards: 1 } : {});
    var hasDomainToken = qTokens.some(function (t) { return !GENERIC_FRAME_TOKENS[t] && !scopeGeneric[t]; });
    function add(term, weight, expanded, origin) {
      if (!term || seen[term]) return;
      seen[term] = true;
      out.push({ term: term, weight: weight, expanded: !!expanded, origin: origin || term });
    }
    // Ghep cum 1 chu cai + tu (vd "c duct" -> "c-duct", "c check" -> "c-check", "o ring" -> "o-ring")
    var singleLetterRe = /(?:^|[^a-z0-9])([a-z])\s+([a-z]{2,})(?=$|[^a-z0-9])/g;
    var slm;
    while ((slm = singleLetterRe.exec(q)) !== null) {
      var hyph = slm[1] + '-' + slm[2];
      var spaced = slm[1] + ' ' + slm[2];
      add(hyph, 1.4, false, spaced);
      add(spaced, 1.2, false, spaced);
    }
    // Cụm đồng nghĩa dài khớp trước (longest-match), rồi mới tới từ đơn.
    var phrases = Object.keys(SYNONYM_INDEX)
      .filter(function (p) { return p.indexOf(' ') !== -1 && phraseInText(p, q); })
      .sort(function (a, b) { return b.length - a.length; });
    phrases.forEach(function (p) {
      if (hasDomainToken && (GENERIC_FRAME_PHRASES[p] || scopeGeneric[p])) {
        add(p, 0.12, false, p);
        return; // khong mo rong "quy trinh"/"mel" khi da co tu khoa chuyen nganh
      }
      add(p, 1.0, false, p);
      SYNONYM_INDEX[p].forEach(function (syn) { add(syn, SYNONYM_WEIGHT, true, p); });
    });
    qTokens.forEach(function (tok) {
      if (hasDomainToken && (GENERIC_FRAME_TOKENS[tok] || scopeGeneric[tok])) {
        add(tok, 0.12, false, tok);
        return;
      }
      add(tok, 1.0, false, tok);
      if (SYNONYM_INDEX[tok]) {
        SYNONYM_INDEX[tok].forEach(function (syn) { add(syn, SYNONYM_WEIGHT, true, tok); });
      }
    });
    // Token 1 ký tự (vd "B" trong "CAT B", số mục đơn) không vào chỉ mục
    // đảo nhưng cần cho khớp hàng bảng/trích câu, nơi hàng chỉ ghi "B".
    tokenize(q).forEach(function (tok) {
      if (tok.length === 1) add(tok, 1.0, false);
    });
    return out;
  }

  /* ========================= Chỉ mục đảo =========================
   * buildIndex({ GLOBAL_DOCS_STORE, manualsPages }) — cũng chấp nhận
   * { legalDocs, manualPages } hoặc buildIndex(globalDocsStore, manualsPages).
   * Chunk: pháp quy = từng article/appendix; quy trình = từng trang.
   * Chỉ mục: term -> Map(chunkId -> {tf, positions[] tối đa 8 vị trí đầu})
   * phục vụ IDF + proximity mà không quét lại toàn bộ text mỗi câu hỏi.
   */
  var state = {
    chunks: [], index: new Map(), docFreq: new Map(),
    avgLen: 1, built: false, queryToken: 0, tableCache: {}
  };

  function addChunk(chunk) {
    chunk.id = state.chunks.length;
    chunk.fold = chunk.fold || foldText(chunk.text);
    // Overlay tieng Viet (muse-4): chi vao chi muc/tieu de de tim kiem,
    // chunk.text giu nguyen van goc de trich snippet/trich dan.
    if (chunk.viText) chunk.fold += ' ' + foldText(chunk.viText);
    chunk.titleFold = foldText((chunk.code || '') + ' ' + (chunk.title || '') +
      ' ' + (chunk.titleVi || ''));
    var tokens = contentTokens(chunk.fold);
    chunk.length = Math.max(tokens.length, 1);
    var perTerm = {};
    tokens.forEach(function (tok, pos) {
      if (!perTerm[tok]) perTerm[tok] = { tf: 0, positions: [] };
      perTerm[tok].tf += 1;
      if (perTerm[tok].positions.length < 8) perTerm[tok].positions.push(pos);
    });
    Object.keys(perTerm).forEach(function (term) {
      if (!state.index.has(term)) state.index.set(term, new Map());
      state.index.get(term).set(chunk.id, perTerm[term]);
      state.docFreq.set(term, (state.docFreq.get(term) || 0) + 1);
    });
    state.chunks.push(chunk);
  }

  function buildIndex(a, b) {
    var globalDocs = null, manualsPages = null, viOverlay = null;
    if (a && (a.GLOBAL_DOCS_STORE || a.legalDocs || a.manualsPages || a.manualPages)) {
      globalDocs = a.GLOBAL_DOCS_STORE || a.legalDocs || {};
      manualsPages = a.manualsPages || a.manualPages || [];
      viOverlay = a.viOverlay || a.manualsViOverlay || null;
    } else {
      globalDocs = a || {};
      manualsPages = b || [];
    }
    state.chunks = []; state.index = new Map(); state.docFreq = new Map();
    state.tableCache = {};

    Object.keys(globalDocs || {}).forEach(function (docId) {
      var doc = globalDocs[docId] || {};
      ['articles', 'appendices'].forEach(function (kind) {
        var map = doc[kind] || {};
        Object.keys(map).forEach(function (id) {
          var item = map[id] || {};
          if (!item.plainText && !item.title) return;
          addChunk({
            docId: docId, group: 'legal', kind: kind === 'articles' ? 'article' : 'appendix',
            itemId: item.id || id, code: item.code || '', title: item.title || '',
            text: item.plainText || '', page: null, sectionId: item.id || id
          });
        });
      });
    });

    var viDocs = (viOverlay && viOverlay.docs) || {};
    (manualsPages || []).forEach(function (pg) {
      if (!pg || (!pg.t && !pg.c)) return;
      var viDoc = viDocs[pg.d] || {};
      var viSec = (viDoc.sections || {})[pg.s] || {};
      var viPageKw = (viDoc.pages || {})[String(pg.p)] || [];
      var viKeywords = [].concat(viSec.keywords_vi || [], viPageKw);
      addChunk({
        docId: pg.d, group: 'manual', kind: 'page',
        itemId: pg.s || null, code: pg.s || '', title: pg.c || '',
        titleVi: viSec.title_vi || '',
        viKeywords: viKeywords,
        viText: [viSec.title_vi || ''].concat(viKeywords).join(' '),
        text: pg.t || '', fold: pg._f || null,
        page: (pg.p != null ? pg.p : null), sectionId: pg.s || null
      });
    });

    var total = state.chunks.reduce(function (s, c) { return s + c.length; }, 0);
    state.avgLen = state.chunks.length ? total / state.chunks.length : 1;
    state.built = true;
    return { chunks: state.chunks.length, terms: state.index.size };
  }

  function idf(term) {
    var df = state.docFreq.get(term) || 0;
    var n = state.chunks.length || 1;
    return Math.log(1 + (n - df + 0.5) / (df + 0.5)) + 0.1;
  }

  /* ========================= Trích câu ========================= */
  function splitSentences(text) {
    if (!text) return [];
    var parts = String(text).replace(/\s+/g, ' ')
      .match(/[^.!?;\n]+[.!?;]?/g) || [];
    return parts.map(function (s) { return s.trim(); })
      .filter(function (s) { return s.length > 2; });
  }

  // Chấm từng câu: từ khóa (gốc > mở rộng) + intent-signal; giữ câu
  // ngoại lệ; nối câu rời bằng [...], câu kề nhau nối bằng khoảng trắng.
  function extractSnippet(chunk, expandedTerms, intents, maxSentences) {
    maxSentences = maxSentences || 3;
    var sentences = splitSentences(chunk.text);
    if (!sentences.length) return { snippet: '', sentences: [] };
    var scored = sentences.map(function (sent, idx) {
      var f = foldText(sent);
      var score = 0, matched = 0;
      expandedTerms.forEach(function (et) {
        if (phraseInText(et.term, f)) { score += et.weight; matched += 1; }
      });
      intents.forEach(function (intent) {
        var re = INTENT_SENTENCE_SIGNALS[intent];
        if (re && re.test(f)) score += 0.8;
      });
      return { idx: idx, text: sent, fold: f, score: score, matched: matched,
               exception: EXCEPTION_RE.test(f) };
    });
    var picked = scored.filter(function (s) { return s.score > 0; })
      .sort(function (x, y) { return y.score - x.score; })
      .slice(0, maxSentences);
    // Luôn giữ câu ngoại lệ (tối đa +2) dù điểm thấp.
    scored.forEach(function (s) {
      if (s.exception && picked.indexOf(s) === -1 && picked.length < maxSentences + 2) {
        picked.push(s);
      }
    });
    if (!picked.length) picked = [scored[0]];
    picked.sort(function (x, y) { return x.idx - y.idx; });
    var snippet = '';
    picked.forEach(function (s, i) {
      if (i === 0) snippet = s.text;
      else snippet += (s.idx === picked[i - 1].idx + 1 ? ' ' : ' [...] ') + s.text;
    });
    return { snippet: snippet, sentences: picked.map(function (s) { return s.text; }) };
  }

  /* ========================= Direct hit =========================
   * Số hiệu / Điều / Mục / Mẫu / Phụ lục rõ ràng đi đường tắt.
   * Phân biệt rõ "Mẫu" (form) và "Phụ lục" (appendix): Mẫu X chỉ khớp
   * code/title chứa "mẫu X/form X", Phụ lục X chỉ khớp appendix.
   */
  function parseDirectQuery(queryFold) {
    var q = foldText(queryFold);
    var out = { article: null, section: null, form: null, appendix: null, code: null };
    var m;
    if ((m = q.match(/\bdieu\s+(\d+[a-z]?)\b/))) out.article = m[1];
    if ((m = q.match(/\bmuc\s+(\d+(?:\.\d+)*)\b/))) out.section = m[1];
    if ((m = q.match(/\bmau\s+(?:so\s+)?([a-z0-9][a-z0-9.\/-]*)/))) out.form = m[1];
    if ((m = q.match(/\bphu luc\s+([a-z0-9][a-z0-9.\/-]*)/))) out.appendix = m[1];
    if ((m = q.match(/\b(vjc[- ](amo|eng)[- ]sop[- ]\d+)\b/))) {
      out.code = m[1].replace(/\s+/g, '-').toUpperCase();
    }
    return out;
  }

  function findDirectHits(query, targetDocs) {
    var d = parseDirectQuery(query);
    if (!d.article && !d.section && !d.form && !d.appendix && !d.code) return [];
    var targetIds = {};
    (targetDocs || []).forEach(function (t) { targetIds[t.docId] = true; });
    var hasTarget = Object.keys(targetIds).length > 0;
    var hits = [];
    state.chunks.forEach(function (chunk) {
      var codeFold = foldText(chunk.code || '');
      var titleFold = chunk.titleFold;
      var matched = null;
      if (d.code && (chunk.docId === d.code || phraseInText(foldText(d.code), titleFold) ||
                     phraseInText(foldText(d.code), chunk.fold.slice(0, 2000)))) {
        matched = 'code';
      } else if (d.appendix && chunk.kind === 'appendix' &&
                 (codeFold === d.appendix || phraseInText('phu luc ' + d.appendix, titleFold) ||
                  phraseInText('appendix ' + d.appendix, titleFold))) {
        matched = 'appendix';
      } else if (d.form && chunk.kind !== 'appendix' &&
                 (phraseInText('mau ' + d.form, titleFold) ||
                  phraseInText('mau so ' + d.form, titleFold) ||
                  phraseInText('form ' + d.form, titleFold) ||
                  codeFold === 'mau ' + d.form)) {
        matched = 'form';
      } else if (d.article && chunk.kind === 'article' &&
                 (codeFold === d.article || codeFold === 'dieu ' + d.article ||
                  phraseInText('dieu ' + d.article, titleFold))) {
        matched = 'article';
      } else if (d.section &&
                 (codeFold === d.section || phraseInText('muc ' + d.section, titleFold) ||
                  phraseInText('section ' + d.section, titleFold))) {
        matched = 'section';
      }
      if (!matched) return;
      // Nếu đã nhận diện tài liệu đích, direct hit ngoài tài liệu đó
      // chỉ giữ khi không có hit nào trong tài liệu đích (xử lý ở dưới).
      hits.push({ chunk: chunk, matched: matched,
                  inTarget: !!targetIds[chunk.docId] });
    });
    if (hasTarget && hits.some(function (h) { return h.inTarget; })) {
      hits = hits.filter(function (h) { return h.inTarget; });
    }
    return hits.slice(0, 6).map(function (h) {
      return toHit(h.chunk, 999, [], [], { direct: true, matched: h.matched });
    });
  }

  /* ========================= Chấm điểm ========================= */
  function proximityBonus(positionsByTerm) {
    var terms = Object.keys(positionsByTerm);
    if (terms.length < 2) return 0;
    var all = [];
    terms.forEach(function (t) {
      positionsByTerm[t].forEach(function (p) { all.push({ term: t, pos: p }); });
    });
    all.sort(function (x, y) { return x.pos - y.pos; });
    var need = Math.min(terms.length, 4);
    var best = Infinity;
    for (var i = 0; i < all.length; i++) {
      var seen = {}, count = 0;
      for (var j = i; j < all.length && all[j].pos - all[i].pos <= 60; j++) {
        if (!seen[all[j].term]) { seen[all[j].term] = true; count += 1; }
        if (count >= need) { best = Math.min(best, all[j].pos - all[i].pos); break; }
      }
    }
    if (best === Infinity) return 0;
    if (best <= 8) return 0.35;    // cùng câu / rất gần
    if (best <= 25) return 0.2;
    if (best <= 60) return 0.1;
    return 0;
  }

  function toHit(chunk, score, expandedTerms, intents, extra) {
    var snip = extractSnippet(chunk, expandedTerms, intents, 3);
    var hit = {
      docId: chunk.docId, group: chunk.group, kind: chunk.kind,
      itemId: chunk.itemId, code: chunk.code, title: chunk.title,
      sectionTitle: chunk.title, sectionTitleVi: chunk.titleVi || '',
      titleVi: chunk.titleVi || '', viKeywords: chunk.viKeywords || [],
      sectionId: chunk.sectionId, page: chunk.page,
      score: Math.round(score * 1000) / 1000,
      snippet: snip.snippet, sentences: snip.sentences,
      citation: {
        docId: chunk.docId, itemId: chunk.itemId, code: chunk.code,
        title: chunk.title, page: chunk.page, sectionId: chunk.sectionId
      }
    };
    if (extra) Object.keys(extra).forEach(function (k) { hit[k] = extra[k]; });
    return hit;
  }

  function getManualBucket(docId) {
    var id = String(docId || '').toLowerCase();
    if (/(?:^|[-_])mel(?:$|[-_])/.test(id)) return 'mel';
    if (/(?:^|[-_])amp(?:$|[-_])|seasonal-aircraft-maintenance-program/.test(id)) return 'amp';
    return 'procedures';
  }

  var MISSING_DOC_PATTERNS = [
    { label: 'OM (OM-A/B/C/D — Flight Operations)', re: /(?:^|[^a-z0-9])(?:om(?:[\s\-]?[abcd])?|om\s+part\s+[abcd]|operations\s+manual)(?:$|[^a-z0-9])/i }
  ];

  function search(query, options) {
    options = options || {};
    var scope = options.scope || 'all';
    state.queryToken += 1;
    var queryToken = state.queryToken;
    var queryFold = foldText(query);
    var intents = detectIntents(queryFold);

    // Nhan dien tai lieu nguoi dung mention tren TOAN BO 46 tai lieu (bat ke dang o tab nao).
    var targetDocs = detectTargetDocs(queryFold, query);
    var targetIds = {};
    targetDocs.forEach(function (t) { targetIds[t.docId] = t; });

    // Neu nguoi dung mention tai lieu chua duoc nap (VD: OM / OM-A/B/C/D) -> bao ro, khong tra rac.
    if (!targetDocs.length) {
      for (var mi = 0; mi < MISSING_DOC_PATTERNS.length; mi++) {
        if (MISSING_DOC_PATTERNS[mi].re.test(queryFold)) {
          return {
            query: query, queryToken: queryToken, intents: intents,
            targetDocs: [], directHits: [], legal: [], manuals: [],
            missingDocLabel: MISSING_DOC_PATTERNS[mi].label,
            groups: [
              { key: 'legal', label: 'Pháp quy', hits: [] },
              { key: 'manual', label: 'Quy trình nội bộ', hits: [] }
            ],
            found: false
          };
        }
      }
    }

    function inScope(chunk) {
      // Khi nguoi dung mention dich danh tai lieu -> CHI tim trong tai lieu do.
      if (targetDocs.length > 0) return Boolean(targetIds[chunk.docId]);
      if (scope === 'all') return true;
      if (scope === 'legal') return chunk.group === 'legal';
      if (scope === 'procedures' || scope === 'mel' || scope === 'amp') {
        return chunk.group === 'manual' && getManualBucket(chunk.docId) === scope;
      }
      return true;
    }

    var effectiveScope = targetDocs.length > 0 ? 'all' : scope;
    var expanded = expandQuery(queryFold, effectiveScope);
    // Ha trong so chinh ten tai lieu da mention de khong lan at tu khoa noi dung ben trong tai lieu do.
    if (targetDocs.length > 0) {
      var aliasTokens = {};
      targetDocs.forEach(function (td) {
        contentTokens(td.alias).forEach(function (t) { aliasTokens[t] = true; });
      });
      var hasNonAlias = expanded.some(function (et) {
        return !et.expanded && et.weight >= 0.5 && !aliasTokens[et.term] &&
          !targetDocs.some(function (td) { return td.alias === et.term; });
      });
      if (hasNonAlias) {
        expanded = expanded.map(function (et) {
          if (aliasTokens[et.term] || targetDocs.some(function (td) { return td.alias === et.term; })) {
            return { term: et.term, weight: 0.1, expanded: et.expanded, origin: et.origin };
          }
          return et;
        });
      }
    }

    var directHits = state.built
      ? findDirectHits(query, targetDocs).filter(function (h) { return inScope(h); })
      : [];

    // Ứng viên từ chỉ mục đảo: chỉ chạm chunk chứa từ khóa và đúng tab scope.
    var candidates = {}; // chunkId -> {score, positionsByTerm, matchedTerms}
    expanded.forEach(function (et) {
      // Cụm nhiều từ: chấm qua từng token thành phần, cộng bonus cụm ở dưới.
      var tokens = contentTokens(et.term);
      if (!tokens.length) tokens = [et.term];
      var isMultiSyn = et.expanded && tokens.length >= 2;
      tokens.forEach(function (tok) {
        var postings = state.index.get(tok);
        if (!postings) return;
        var w = idf(tok) * et.weight / tokens.length;
        postings.forEach(function (posting, chunkId) {
          var chunk = state.chunks[chunkId];
          if (!inScope(chunk)) return;
          if (isMultiSyn && !phraseInText(et.term, chunk.fold)) return;
          var c = candidates[chunkId] ||
            (candidates[chunkId] = { score: 0, positionsByTerm: {}, matched: {}, matchedOrigins: {} });
          // BM25-lite: tf bão hòa + chuẩn hóa độ dài (chặn trang quá ngắn chiếm top).
          var lenRatio = Math.max(0.55, chunk.length / state.avgLen);
          var tfNorm = posting.tf / (posting.tf + 1.2 * (0.25 + 0.75 * lenRatio));
          c.score += w * (0.4 + tfNorm);
          c.positionsByTerm[tok] = posting.positions;
          if (et.origin) {
            c.matchedOrigins[et.origin] = true;
            if (et.origin.indexOf(' ') !== -1) {
              et.origin.split(' ').forEach(function (ot) { if (ot) c.matchedOrigins[ot] = true; });
            }
          }
          if (!et.expanded) c.matched[tok] = true;
          else c.synMatched = (c.synMatched || 0) + 1;
        });
      });
    });

    var queryHasDiacritics = hasDiacritics(query);
    var queryExactTokens = queryHasDiacritics
      ? contentTokens(String(query).toLowerCase()) : [];

    var origTokList = contentTokens(queryFold);
    var maxOrigIdf = 0;
    origTokList.forEach(function (t) {
      var v = idf(t);
      if (v > maxOrigIdf) maxOrigIdf = v;
    });
    var coreOrigTokens = maxOrigIdf > 0
      ? origTokList.filter(function (t) { return idf(t) >= maxOrigIdf * 0.72; })
      : [];

    var scored = Object.keys(candidates).map(function (id) {
      var chunk = state.chunks[Number(id)];
      var c = candidates[id];
      var score = c.score;
      if (coreOrigTokens.length && !targetIds[chunk.docId]) {
        var hitCore = coreOrigTokens.some(function (t) { return c.matched[t] || c.matchedOrigins[t]; });
        if (!hitCore) score *= 0.22;
      }
      // Bonus cụm nguyên văn (gốc + mở rộng) và khớp tiêu đề mục/Điều.
      var titleHit = false;
      expanded.forEach(function (et) {
        if (et.term.indexOf(' ') !== -1 && phraseInText(et.term, chunk.fold)) {
          score += 1.2 * et.weight;
        }
        // Khớp tiêu đề/mã của từ khóa chuyên ngành: boost mạnh để đúng mục đứng #1.
        if (et.weight >= 0.5 && phraseInText(et.term, chunk.titleFold)) {
          score += 6.5 * et.weight;
          titleHit = true;
        }
      });
      if (titleHit) score *= 1.45;
      // Tài liệu đích từ alias: boost mạnh nhưng không lọc cứng.
      if (targetIds[chunk.docId]) score *= 4.5;
      else if (targetDocs.some(function (t) {
        return phraseInText(t.alias, chunk.titleFold);
      })) score *= 2.5; // docId thật khác bảng alias (vd SOP) nhưng mã khớp tiêu đề
      // Rieng tab MEL: ha diem trang Preamble/Definitions/TOC/General Info, uu tien trang MEL item that.
      if (scope === 'mel' && intents.indexOf('definition') === -1) {
        var head260 = chunk.fold.slice(0, 280);
        var isMelBoilerplate = /\b00\s*-\s*preamble\b|\b00-07\s*-\s*definitions\b|\bpreliminary pages\b|\btable of contents\b|\bgeneral information\b|\babbreviation\s+term\b/.test(head260);
        if (isMelBoilerplate) {
          score *= 0.15;
        } else if (/\b\d{2}-\d{2}-\d{2}[a-z]?\b/.test(chunk.fold) && /\b(?:dispatch|repair interval|number installed|remarks or exceptions|inoperative)\b/.test(chunk.fold)) {
          score *= 1.45;
        }
      }
      // Proximity (cap trong hàm).
      var prox = proximityBonus(c.positionsByTerm);
      score += score * prox;
      // Bonus đúng dấu, cap +15%, chỉ khi người dùng gõ có dấu.
      if (queryExactTokens.length) {
        var lower = String(chunk.text).toLowerCase();
        var exact = queryExactTokens.filter(function (t) {
          return lower.indexOf(t) !== -1;
        }).length;
        score *= 1 + DIACRITIC_BONUS_CAP * (exact / queryExactTokens.length);
      }
      // Intent-signal ở cấp câu: cộng nhẹ nếu đoạn có câu chứa tín hiệu.
      var foldSample = chunk.fold;
      intents.forEach(function (intent) {
        var re = INTENT_SENTENCE_SIGNALS[intent];
        if (re && re.test(foldSample)) score *= 1.08;
      });
      return {
        chunk: chunk,
        score: score,
        prox: prox,
        matchedCount: Object.keys(c.matched).length,
        synCount: c.synMatched || 0
      };
    }).filter(function (s) {
      if (s.score <= 0) return false;
      var origTokCount = contentTokens(queryFold).length;
      if (!targetDocs.length && !directHits.length && origTokCount >= 2) {
        var needCov = origTokCount >= 3 ? Math.max(2, Math.ceil(origTokCount * 0.55)) : 2;
        if (s.matchedCount + (s.synCount > 0 ? 1 : 0) < needCov) return false;
        if (origTokCount >= 3 && s.synCount === 0 && s.prox === 0 && s.matchedCount < origTokCount) {
          return false;
        }
      }
      return s.score >= 3.2 || Boolean(targetIds[s.chunk.docId]);
    }).sort(function (x, y) { return y.score - x.score; });

    // Chỉ chấm sâu/trích câu cho ứng viên đầu mỗi nhóm.
    var topScore = scored.length ? scored[0].score : 0;
    var threshold = Math.max(topScore * 0.18, 3.2);
    var perGroupLimit = (scope === 'all' && !targetDocs.length) ? MAX_PER_GROUP : 4;
    function pickGroup(group) {
      var list = scored.filter(function (s) {
        return s.chunk.group === group && s.score >= threshold;
      });
      // Da dang hoa theo tai lieu: khi khong mention dich danh 1 tai lieu,
      // uu tien toi da 1-2 ket qua/tai lieu de khong bi 1 cuon chiem het 4 cho.
      if (!targetDocs.length) {
        var picked = [];
        var perDoc = {};
        for (var i = 0; i < list.length && picked.length < perGroupLimit; i++) {
          var did = list[i].chunk.docId;
          if (!perDoc[did]) {
            perDoc[did] = 1;
            picked.push(list[i]);
          }
        }
        for (var j = 0; j < list.length && picked.length < perGroupLimit; j++) {
          if (picked.indexOf(list[j]) === -1) picked.push(list[j]);
        }
        list = picked;
      } else {
        list = list.slice(0, perGroupLimit);
      }
      return list.map(function (s) { return toHit(s.chunk, s.score, expanded, intents); });
    }
    var legal = (targetDocs.length > 0 || scope === 'all' || scope === 'legal') ? pickGroup('legal') : [];
    var manuals = (targetDocs.length > 0 || scope !== 'legal') ? pickGroup('manual') : [];
    // Quota tối thiểu 1 cho nhóm còn lại nếu đạt ngưỡng: vì hai nhóm
    // xếp hạng tách biệt, quota tự thỏa khi nhóm đó có kết quả đạt
    // ngưỡng; nếu ngưỡng tương đối loại hết một nhóm mà vẫn có ứng
    // viên khớp >=2 từ gốc, giữ lại 1 kết quả tốt nhất của nhóm đó.
    if (scope === 'all') {
      [['legal', legal], ['manual', manuals]].forEach(function (pair) {
        if (pair[1].length) return;
        var fallback = scored.filter(function (s) {
          return s.chunk.group === pair[0] && s.matchedCount >= 2;
        })[0];
        if (fallback) {
          pair[1].push(toHit(fallback.chunk, fallback.score, expanded, intents));
        }
      });
    }

    return {
      query: query, queryToken: queryToken, intents: intents,
      targetDocs: targetDocs, directHits: directHits,
      legal: legal, manuals: manuals,
      groups: [
        { key: 'legal', label: 'Pháp quy', hits: legal },
        { key: 'manual', label: 'Quy trình nội bộ', hits: manuals }
      ],
      found: !!(directHits.length || legal.length || manuals.length)
    };
  }

  /* ================= Second pass bảng biểu =================
   * extractTablesSecondPass(query, manualHits, loadManualRichFn, options?)
   * - Tối đa 2 quy trình top đầu (unique docId), tải song song, cache Promise.
   * - Luôn giữ rows[0] làm header; lọc 5–8 hàng đạt ngưỡng (nếu ít hơn
   *   5 hàng đạt ngưỡng thì lấy đúng số đạt ngưỡng, không lấy hàng rác).
   * - queryToken chống race: nếu đã có câu hỏi mới hơn (search() tăng
   *   token) hoặc options.isCurrent() trả false -> {stale:true, tables:[]}.
   */
  function scoreTableRow(rowFold, expanded, intents) {
    var score = 0;
    expanded.forEach(function (et) {
      if (phraseInText(et.term, rowFold)) score += et.weight;
    });
    intents.forEach(function (intent) {
      var re = INTENT_SENTENCE_SIGNALS[intent];
      if (re && re.test(rowFold)) score += 0.8;
    });
    return score;
  }

  function extractTablesSecondPass(query, manualHits, loadManualRichFn, options) {
    options = options || {};
    var token = (options.queryToken != null) ? options.queryToken : state.queryToken;
    function isStale() {
      if (typeof options.isCurrent === 'function' && !options.isCurrent()) return true;
      return token < state.queryToken;
    }
    if (typeof loadManualRichFn !== 'function' || !manualHits || !manualHits.length) {
      return Promise.resolve({ queryToken: token, stale: false, tables: [] });
    }
    var docIds = [];
    manualHits.forEach(function (h) {
      var id = h && (h.docId || h.d);
      if (id && docIds.indexOf(id) === -1 && docIds.length < MAX_TABLE_DOCS) {
        docIds.push(id);
      }
    });
    var expanded = expandQuery(foldText(query));
    var intents = detectIntents(foldText(query));

    var jobs = docIds.map(function (docId) {
      if (!state.tableCache[docId]) {
        // Cache Promise: gọi trùng không tải lại; lỗi thì xóa cache để thử lại sau.
        state.tableCache[docId] = Promise.resolve()
          .then(function () { return loadManualRichFn(docId); })
          .catch(function (err) { delete state.tableCache[docId]; throw err; });
      }
      return state.tableCache[docId].then(function (rich) {
        var tables = [];
        ((rich && rich.sections) || []).forEach(function (section) {
          ((section && section.blocks) || []).forEach(function (block) {
            if (!block || block.type !== 'table' || !block.rows || block.rows.length < 2) return;
            var header = block.rows[0];
            var headerFold = foldText(header.join(' '));
            var headerScore = 0.3 * scoreTableRow(headerFold, expanded, []);
            var scoredRows = block.rows.slice(1).map(function (row, i) {
              var rowFold = foldText((row || []).join(' '));
              var rowScore = scoreTableRow(rowFold, expanded, intents);
              // Header chỉ cộng điểm phụ cho hàng tự nó đã khớp; nếu
              // không, mọi hàng đều đạt ngưỡng chỉ nhờ tiêu đề bảng.
              return { row: row, index: i + 1, rowScore: rowScore,
                       score: rowScore > 0 ? rowScore + headerScore : 0 };
            }).filter(function (r) { return r.rowScore >= 0.6; })
              .sort(function (x, y) { return y.score - x.score; })
              .slice(0, MAX_TABLE_ROWS);
            if (!scoredRows.length) return;
            // Trình bày theo thứ tự gốc trong bảng, header luôn đi kèm.
            var rows = scoredRows.slice()
              .sort(function (x, y) { return x.index - y.index; })
              .map(function (r) { return r.row; });
            tables.push({
              docId: docId, docTitle: (rich && rich.title) || '',
              sectionId: section.id || null, sectionTitle: section.title || '',
              page: (block.page != null ? block.page : (section.pageStart || null)),
              header: header, rows: rows,
              score: Math.round(scoredRows.reduce(function (s, r) {
                return s + r.score;
              }, 0) * 1000) / 1000
            });
          });
        });
        return tables;
      }).catch(function () { return []; }); // lỗi tải bảng không phá kết quả chữ
    });

    return Promise.all(jobs).then(function (perDoc) {
      if (isStale()) return { queryToken: token, stale: true, tables: [] };
      var tables = [];
      perDoc.forEach(function (list) { tables = tables.concat(list); });
      tables.sort(function (x, y) { return y.score - x.score; });
      return { queryToken: token, stale: false, tables: tables.slice(0, 4) };
    });
  }

  /* ================= Tóm tắt mục =================
   * summarizeSection(title, rawText, options?) -> chuỗi trích nguyên văn:
   * giữ câu chứa số liệu / điều kiện / ngoại lệ / trách nhiệm, tối đa
   * options.maxSentences (mặc định 5), nối câu rời bằng [...].
   * Cần cấu trúc thì dùng summarizeSectionDetailed().
   */
  function summarizeSectionDetailed(title, rawText, options) {
    options = options || {};
    var maxSentences = options.maxSentences || 5;
    var sentences = splitSentences(rawText);
    var titleTokens = contentTokens(foldText(title || ''));
    var scored = sentences.map(function (sent, idx) {
      var f = foldText(sent);
      var score = 0, reasons = [];
      if (/\d/.test(sent)) { score += 2; reasons.push('so-lieu'); }
      if (INTENT_SENTENCE_SIGNALS.deadline.test(f)) { score += 2; reasons.push('thoi-han'); }
      if (INTENT_SENTENCE_SIGNALS.condition.test(f)) { score += 2; reasons.push('dieu-kien'); }
      if (EXCEPTION_RE.test(f)) { score += 3; reasons.push('ngoai-le'); }
      if (INTENT_SENTENCE_SIGNALS.responsibility.test(f)) { score += 1.5; reasons.push('trach-nhiem'); }
      titleTokens.forEach(function (t) {
        if (phraseInText(t, f)) score += 0.5;
      });
      if (idx === 0) score += 0.5; // câu mở đầu thường là câu chủ đề
      return { idx: idx, text: sent, score: score, reasons: reasons };
    });
    var picked = scored.filter(function (s) { return s.score > 0; })
      .sort(function (x, y) { return y.score - x.score; })
      .slice(0, maxSentences)
      .sort(function (x, y) { return x.idx - y.idx; });
    if (!picked.length && sentences.length) {
      picked = [{ idx: 0, text: sentences[0], score: 0, reasons: [] }];
    }
    var summary = '';
    picked.forEach(function (s, i) {
      if (i === 0) summary = s.text;
      else summary += (s.idx === picked[i - 1].idx + 1 ? ' ' : ' [...] ') + s.text;
    });
    return { title: title || '', summary: summary,
             sentences: picked.map(function (s) {
               return { text: s.text, reasons: s.reasons };
             }) };
  }
  function summarizeSection(title, rawText, options) {
    return summarizeSectionDetailed(title, rawText, options).summary;
  }

  /* ================= Đánh giá gold set =================
   * evaluateGoldSet(goldSet) -> {total, recallAt5, mrr, details[]}
   * Đúng khi docId kỳ vọng nằm trong directHits + legal + manuals (top 5
   * theo thứ tự direct -> legal -> manuals). Câu expectedDocIds rỗng
   * (ngoài phạm vi) đúng khi found=false.
   */
  function evaluateGoldSet(goldSet) {
    var details = [], hitsAt5 = 0, rrSum = 0, counted = 0;
    (goldSet || []).forEach(function (item) {
      var t0 = Date.now();
      var res = search(item.query);
      var latency = Date.now() - t0;
      var ranked = res.directHits.concat(res.legal, res.manuals);
      var expected = item.expectedDocIds || [];
      var rank = -1;
      if (expected.length) {
        ranked.forEach(function (h, i) {
          if (rank === -1 && expected.indexOf(h.docId) !== -1) rank = i + 1;
        });
        counted += 1;
        if (rank !== -1 && rank <= 5) hitsAt5 += 1;
        if (rank !== -1) rrSum += 1 / rank;
      }
      details.push({ id: item.id, query: item.query, rank: rank,
                     found: res.found, latencyMs: latency,
                     topDocIds: ranked.map(function (h) { return h.docId; }) });
    });
    return {
      total: (goldSet || []).length, counted: counted,
      recallAt5: counted ? hitsAt5 / counted : 0,
      mrr: counted ? rrSum / counted : 0,
      details: details
    };
  }

  /* ================= API ================= */
  var api = {
    DOC_ALIASES: DOC_ALIASES,
    SYNONYM_GROUPS: SYNONYM_GROUPS,
    SYNONYM_WEIGHT: SYNONYM_WEIGHT,
    foldText: foldText,
    tokenize: tokenize,
    detectIntents: detectIntents,
    detectTargetDocs: detectTargetDocs,
    expandQuery: expandQuery,
    buildIndex: buildIndex,
    init: buildIndex,
    search: search,
    extractTablesSecondPass: extractTablesSecondPass,
    summarizeSection: summarizeSection,
    summarizeSectionDetailed: summarizeSectionDetailed,
    evaluateGoldSet: evaluateGoldSet,
    getManualBucket: getManualBucket,
    _state: state
  };
  global.BoQCATHKAssistant = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
