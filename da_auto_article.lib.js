// ==UserScript==
// @name         Portal Duc An - Tự động tạo bài viết từ PDF/Word
// @namespace    http://tampermonkey.net/
// @version      1.0.0
// @description  Kéo thả PDF/Word, cắt ảnh bìa 16:9, phân tích Gemini AI, tự động upload và điền form bài viết.
// @author       DA Assistant
// @match        https://ducan.lamdong.gov.vn/admin/*
// @match        https://ducan.lamdong.gov.vn/Admin/*
// @match        https://*.lamdong.gov.vn/admin/*
// @match        https://*.lamdong.gov.vn/Admin/*
// @grant        unsafeWindow
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_xmlhttpRequest
// @grant        GM_addStyle
// @connect      generativelanguage.googleapis.com
// @connect      *
// @require      https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js
// ==/UserScript==

(function () {
    'use strict';

    // Chỉ chạy ở cửa sổ cha (Main.aspx), tránh chạy trùng lặp trong các iframe con
    if (window.top !== window.self) return;
    if (window.__DUCAN_AUTO_ARTICLE_INITIALIZED__) return;
    window.__DUCAN_AUTO_ARTICLE_INITIALIZED__ = true;

    const pageWin = (typeof unsafeWindow !== 'undefined' ? unsafeWindow : window);

    // ==========================================
    // 0. CẤU HÌNH BẬT / TẮT & ĐỒNG BỘ STORAGE
    // ==========================================
    const CODE_CONFIG_PLUS_ONE_DAY = true;
    let isPlusOneDayForPublishDate = CODE_CONFIG_PLUS_ONE_DAY;

    function gmGet(key, defVal) {
        try {
            if (typeof GM_getValue !== 'undefined') return GM_getValue(key, defVal);
            const raw = localStorage.getItem('DUCAN_AA_' + key);
            return raw !== null ? JSON.parse(raw) : defVal;
        } catch (e) {
            return defVal;
        }
    }

    function gmSet(key, val) {
        try {
            if (typeof GM_setValue !== 'undefined') {
                GM_setValue(key, val);
            } else {
                localStorage.setItem('DUCAN_AA_' + key, JSON.stringify(val));
            }
        } catch (e) { }
    }

    const lastCodeVal = gmGet('CODE_CONFIG_PLUS_ONE_DAY_LAST', null);
    if (lastCodeVal !== CODE_CONFIG_PLUS_ONE_DAY) {
        isPlusOneDayForPublishDate = CODE_CONFIG_PLUS_ONE_DAY;
        gmSet('CODE_CONFIG_PLUS_ONE_DAY_LAST', CODE_CONFIG_PLUS_ONE_DAY);
        gmSet('IS_PLUS_ONE_DAY_FOR_PUBLISH_DATE', CODE_CONFIG_PLUS_ONE_DAY);
    } else {
        const savedToggle = gmGet('IS_PLUS_ONE_DAY_FOR_PUBLISH_DATE', null);
        if (savedToggle !== null) isPlusOneDayForPublishDate = Boolean(savedToggle);
    }

    // Cấu hình PDF.js worker
    if (typeof window.pdfjsLib !== 'undefined' && window.pdfjsLib.GlobalWorkerOptions) {
        window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
    }

    // ==========================================
    // 1. CÁC PROMPT MẪU THEO CHUYÊN MỤC
    // ==========================================
    const PROMPT_LABELS = {
        'default': 'Mặc định (Tự động nhận diện văn bản)',
        'tin-hoat-dong': 'Tin hoạt động của Xã',
        'thong-bao-ubnd': 'Thông báo của UBND',
        'cong-bo-danh-muc-tthc': 'Công bố danh mục TTHC',
        'cong-khai-ngan-sach': 'Công khai ngân sách',
        'cai-cach-hanh-chinh': 'Cải cách hành chính (CCHC)'
    };

    const DEFAULT_PROMPTS = {
        'default': `Bạn là chuyên viên quản trị Cổng thông tin điện tử UBND xã Đức An, tỉnh Lâm Đồng.
Nhiệm vụ: Đọc toàn bộ nội dung văn bản dưới đây (trích xuất từ file: "{filename}") và tạo bài viết đăng lên Cổng thông tin điện tử.

Nội dung trích xuất:
"""
{extractedText}
"""

Danh sách chuyên mục hiện có trên Cổng:
{availableCategories}

QUY TẮC TIÊU ĐỀ BẮT BUỘC:
- KHÔNG viết IN HOA toàn bộ tiêu đề! Phải dùng chữ thường chuẩn (Sentence case: chỉ viết hoa chữ cái đầu câu, tên riêng, địa danh và từ viết tắt như UBND, HĐND, CNTT, TTHC...).
- Ví dụ đúng: "Thông báo về việc tổ chức đánh giá khả năng ứng dụng công nghệ thông tin đối với..."

YÊU CẦU ĐẦU RA (JSON thuần, không bọc markdown):
{
  "documentCode": "Số/Ký hiệu văn bản nếu có (VD: 123/TB-UBND), để rỗng nếu không phải văn bản hành chính",
  "documentDate": "Ngày ký ban hành văn bản (định dạng DD/MM/YYYY, VD: 30/11/2026. Lấy ngày ban hành của chính văn bản này, không lấy ngày văn bản viện dẫn)",
  "issuerLevel": "xa nếu là văn bản của UBND/Đảng ủy/HĐND/MTTQ xã Đức An; tinh_tw nếu là văn bản của Tỉnh hoặc Trung ương",
  "title": "Tiêu đề chuẩn chữ thường (Sentence case), ngắn gọn, đúng văn phong hành chính / báo chí",
  "summaryText": "Đoạn tóm tắt ngắn gọn 2-3 câu nêu bật nội dung chính của văn bản/bài viết.",
  "suggestedCategories": ["Chọn 1 đến 3 tên chuyên mục phù hợp nhất từ Danh sách chuyên mục hiện có ở trên"],
  "contentHtml": "<p>Nội dung chi tiết bài viết trình bày mạch lạc bằng thẻ HTML (<p>, <strong>, <ul>, <li>, <table> nếu có số liệu). Kết thúc bằng lời kêu gọi hoặc thông báo công khai phù hợp.</p>"
}`,

        'cong-bo-danh-muc-tthc': `Bạn là chuyên viên quản trị Cổng thông tin điện tử UBND xã Đức An, tỉnh Lâm Đồng.
Nhiệm vụ: Đọc toàn bộ nội dung văn bản dưới đây (trích xuất từ file: "{filename}") và tạo bài viết cho mục "CÔNG BỐ DANH MỤC TTHC".

Nội dung trích xuất:
"""
{extractedText}
"""

QUY TẮC TIÊU ĐỀ BẮT BUỘC:
Tiêu đề PHẢI theo đúng mẫu:
"Lâm Đồng ban hành [Loại văn bản] số [Số/Ký hiệu] công bố [Trích yếu nội dung danh mục thủ tục hành chính, sửa đổi/bổ sung/bãi bỏ và lĩnh vực liên quan]"

YÊU CẦU ĐẦU RA (JSON thuần, không bọc markdown):
{
  "documentCode": "Số/Ký hiệu văn bản (VD: 4069/QĐ-UBND)",
  "documentDate": "Ngày ký ban hành văn bản (định dạng DD/MM/YYYY)",
  "issuerLevel": "tinh_tw",
  "title": "Lâm Đồng ban hành Quyết định số... công bố...",
  "summaryText": "Tóm tắt ngắn gọn 1-2 câu về Quyết định công bố danh mục TTHC.",
  "contentHtml": "<p>UBND tỉnh Lâm Đồng ban hành Quyết định số... về việc công bố Danh mục thủ tục hành chính...</p><table style=\\"width:100%; border-collapse:collapse; margin:15px 0;\\" border=\\"1\\">...bảng tóm tắt các thủ tục hành chính và lĩnh vực...</table><p>Ủy ban nhân dân xã Đức An thông báo công khai để các cơ quan, tổ chức, cá nhân trên địa bàn được biết và thực hiện.</p>"
}`,

        'cong-khai-ngan-sach': `Bạn là chuyên viên quản trị Cổng thông tin điện tử UBND xã Đức An, tỉnh Lâm Đồng.
Nhiệm vụ: Đọc toàn bộ nội dung văn bản dưới đây (trích xuất từ file: "{filename}") và tạo bài viết cho mục "CÔNG KHAI NGÂN SÁCH".

Nội dung trích xuất:
"""
{extractedText}
"""

YÊU CẦU ĐẦU RA (JSON thuần, không bọc markdown):
{
  "documentCode": "Số/Ký hiệu văn bản (VD: 15/QĐ-UBND)",
  "documentDate": "Ngày ký ban hành văn bản (định dạng DD/MM/YYYY)",
  "issuerLevel": "xa",
  "title": "UBND xã Đức An ban hành Quyết định/Thông báo về việc công khai tình hình thực hiện dự toán ngân sách...",
  "summaryText": "Tóm tắt ngắn gọn nội dung công khai ngân sách, số liệu tổng quan.",
  "contentHtml": "<p>Thực hiện quy định về công khai ngân sách nhà nước, UBND xã Đức An thông báo công khai...</p>"
}`,

        'tin-hoat-dong': `Bạn là chuyên viên quản trị Cổng thông tin điện tử UBND xã Đức An, tỉnh Lâm Đồng.
Nhiệm vụ: Đọc tài liệu dưới đây (trích xuất từ file: "{filename}") và biên tập thành bản tin chuyên mục "TIN HOẠT ĐỘNG CỦA XÃ".

Nội dung trích xuất:
"""
{extractedText}
"""

YÊU CẦU ĐẦU RA (JSON thuần, không bọc markdown):
{
  "documentCode": "Số/Ký hiệu nếu có",
  "documentDate": "Ngày diễn ra sự kiện hoặc ngày văn bản (DD/MM/YYYY)",
  "issuerLevel": "xa",
  "title": "Tiêu đề tin tức súc tích, thu hút, chuẩn mực",
  "summaryText": "Sapo (tóm tắt) 2 câu nêu thời gian, địa điểm, sự kiện chính.",
  "contentHtml": "<p>Nội dung bài viết trình bày theo bố cục tin tức rõ ràng, khách quan.</p>"
}`,

        'thong-bao-ubnd': `Bạn là chuyên viên quản trị Cổng thông tin điện tử UBND xã Đức An, tỉnh Lâm Đồng.
Nhiệm vụ: Đọc văn bản dưới đây (trích xuất từ file: "{filename}") và soạn bài đăng mục "THÔNG BÁO CỦA UBND".

Nội dung trích xuất:
"""
{extractedText}
"""

YÊU CẦU ĐẦU RA (JSON thuần, không bọc markdown):
{
  "documentCode": "Số/Ký hiệu văn bản",
  "documentDate": "Ngày ban hành văn bản (DD/MM/YYYY)",
  "issuerLevel": "xa",
  "title": "UBND xã Đức An thông báo về việc...",
  "summaryText": "Tóm tắt ngắn gọn đối tượng, thời gian và nội dung thông báo.",
  "contentHtml": "<p>Ủy ban nhân dân xã Đức An thông báo đến các cơ quan, đơn vị, thôn và nhân dân trên địa bàn...</p>"
}`,

        'cai-cach-hanh-chinh': `Bạn là chuyên viên quản trị Cổng thông tin điện tử UBND xã Đức An, tỉnh Lâm Đồng.
Nhiệm vụ: Đọc tài liệu dưới đây (trích xuất từ file: "{filename}") và biên tập bài viết chuyên mục "CẢI CÁCH HÀNH CHÍNH".

Nội dung trích xuất:
"""
{extractedText}
"""

YÊU CẦU ĐẦU RA (JSON thuần, không bọc markdown):
{
  "documentCode": "Số/Ký hiệu văn bản nếu có",
  "documentDate": "Ngày văn bản (DD/MM/YYYY)",
  "issuerLevel": "xa",
  "title": "Tiêu đề nêu bật nội dung cải cách hành chính / chuyển đổi số của xã Đức An",
  "summaryText": "Tóm tắt ngắn gọn 2 câu về mục tiêu và kết quả cải cách hành chính.",
  "contentHtml": "<p>Nội dung chi tiết bài viết CCHC trình bày rõ ràng, khoa học.</p>"
}`
    };

    // ==========================================
    // 2. CSS GIAO DIỆN HIỆN ĐẠI
    // ==========================================
    const CSS_TEXT = `
        .da-auto-wrapper {
            position: fixed;
            bottom: 20px;
            right: 20px;
            z-index: 2147483640;
            font-family: 'Segoe UI', Roboto, Arial, sans-serif;
            display: none;
        }
        .da-floating-btn {
            background: linear-gradient(135deg, #0078d4, #005a9e);
            color: #ffffff;
            border: none;
            border-radius: 50px;
            padding: 11px 20px;
            font-size: 13.5px;
            font-weight: 600;
            cursor: pointer;
            box-shadow: 0 4px 14px rgba(0, 120, 212, 0.45);
            display: flex;
            align-items: center;
            gap: 8px;
            transition: transform 0.2s ease, box-shadow 0.2s ease;
        }
        .da-floating-btn:hover {
            transform: translateY(-2px);
            box-shadow: 0 6px 20px rgba(0, 120, 212, 0.6);
        }
        .da-modal-overlay {
            position: fixed;
            inset: 0;
            background: rgba(15, 23, 42, 0.55);
            backdrop-filter: blur(3px);
            z-index: 2147483645;
            display: none;
            justify-content: center;
            align-items: center;
        }
        .da-modal-overlay.show {
            display: flex;
        }
        .da-modal {
            background: #ffffff;
            width: 720px;
            max-width: 95vw;
            max-height: 92vh;
            border-radius: 12px;
            box-shadow: 0 20px 50px rgba(0, 0, 0, 0.3);
            display: flex;
            flex-direction: column;
            overflow: hidden;
            animation: daModalFadeIn 0.2s ease;
        }
        @keyframes daModalFadeIn {
            from { opacity: 0; transform: scale(0.96); }
            to { opacity: 1; transform: scale(1); }
        }
        .da-modal-header {
            padding: 14px 20px;
            background: linear-gradient(135deg, #0f172a, #1e293b);
            color: #ffffff;
            display: flex;
            justify-content: space-between;
            align-items: center;
        }
        .da-modal-title {
            font-size: 15.5px;
            font-weight: 700;
            display: flex;
            align-items: center;
            gap: 8px;
        }
        .da-close-btn {
            background: transparent;
            border: none;
            color: #94a3b8;
            font-size: 22px;
            cursor: pointer;
            line-height: 1;
        }
        .da-close-btn:hover {
            color: #ffffff;
        }
        .da-tabs {
            display: flex;
            background: #f1f5f9;
            border-bottom: 1px solid #cbd5e1;
            padding: 0 16px;
        }
        .da-tab-btn {
            padding: 10px 16px;
            border: none;
            background: transparent;
            font-size: 13px;
            font-weight: 600;
            color: #64748b;
            cursor: pointer;
            border-bottom: 2px solid transparent;
        }
        .da-tab-btn.active {
            color: #0078d4;
            border-bottom-color: #0078d4;
            background: #ffffff;
        }
        .da-modal-body {
            padding: 16px 20px;
            overflow-y: auto;
            flex: 1;
        }
        .da-dropzone {
            border: 2px dashed #94a3b8;
            border-radius: 10px;
            padding: 20px;
            text-align: center;
            background: #f8fafc;
            cursor: pointer;
            transition: all 0.2s ease;
            margin-bottom: 12px;
        }
        .da-dropzone:hover, .da-dropzone.dragover {
            border-color: #0078d4;
            background: #eff6ff;
        }
        .da-dropzone * {
            pointer-events: none;
        }
        .da-progress-wrap {
            margin-top: 10px;
            background: #f1f5f9;
            border: 1px solid #cbd5e1;
            border-radius: 8px;
            padding: 8px 10px;
            display: none;
        }
        .da-progress-head {
            display: flex;
            justify-content: space-between;
            font-size: 12px;
            font-weight: 700;
            color: #0f172a;
            margin-bottom: 6px;
        }
        .da-progress-track {
            width: 100%;
            height: 8px;
            background: #e2e8f0;
            border-radius: 999px;
            overflow: hidden;
        }
        .da-progress-fill {
            height: 100%;
            width: 0%;
            background: linear-gradient(90deg, #0078d4, #10b981);
            transition: width 0.25s ease;
        }
        .da-mini-progress {
            position: fixed;
            top: 14px;
            left: 50%;
            transform: translateX(-50%);
            z-index: 2147483647;
            background: #0f172a;
            color: #ffffff;
            padding: 8px 16px;
            border-radius: 999px;
            box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
            font-family: 'Segoe UI', Roboto, Arial, sans-serif;
            font-size: 12.5px;
            font-weight: 600;
            display: none;
            align-items: center;
            gap: 10px;
            min-width: 280px;
        }
        .da-file-list {
            width: 100%;
            border-collapse: collapse;
            font-size: 12.5px;
            margin-bottom: 12px;
        }
        .da-file-list th, .da-file-list td {
            border: 1px solid #e2e8f0;
            padding: 6px 8px;
            text-align: left;
        }
        .da-file-list th {
            background: #f1f5f9;
            color: #334155;
            font-weight: 600;
        }
        .da-btn-primary {
            background: linear-gradient(135deg, #0078d4, #005a9e);
            color: #ffffff;
            border: none;
            border-radius: 8px;
            padding: 10px 18px;
            font-size: 13.5px;
            font-weight: 600;
            cursor: pointer;
            width: 100%;
            transition: opacity 0.15s;
        }
        .da-btn-primary:disabled {
            opacity: 0.6;
            cursor: not-allowed;
        }
        .da-status-box {
            margin-top: 12px;
            padding: 10px 12px;
            border-radius: 8px;
            font-size: 12.5px;
            max-height: 150px;
            overflow-y: auto;
            background: #f8fafc;
            border: 1px solid #e2e8f0;
            line-height: 1.5;
        }
        .da-form-group {
            margin-bottom: 12px;
        }
        .da-form-label {
            display: block;
            font-size: 12.5px;
            font-weight: 600;
            color: #334155;
            margin-bottom: 4px;
        }
        .da-input, .da-select, .da-textarea {
            width: 100%;
            padding: 8px 10px;
            border: 1px solid #cbd5e1;
            border-radius: 6px;
            font-size: 13px;
            box-sizing: border-box;
            font-family: inherit;
        }
        .da-textarea {
            font-family: Consolas, monospace;
            font-size: 12px;
            resize: vertical;
        }
        .da-badge-info {
            display: inline-block;
            padding: 2px 8px;
            background: #e0f2fe;
            color: #0369a1;
            border-radius: 4px;
            font-size: 11.5px;
            font-weight: 600;
        }
    `;

    if (typeof GM_addStyle !== 'undefined') {
        GM_addStyle(CSS_TEXT);
    } else {
        const st = document.createElement('style');
        st.textContent = CSS_TEXT;
        document.head.appendChild(st);
    }

    // ==========================================
    // 3. QUẢN LÝ GEMINI API KEYS & CẤU HÌNH
    // ==========================================
    function escapeHtml(str) {
        return String(str || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function getApiKeyList() {
        const raw = gmGet('GEMINI_API_KEYS', '') || gmGet('GEMINI_API_KEY', '');
        if (!raw) return [];
        if (Array.isArray(raw)) return raw.map(s => String(s || '').trim()).filter(Boolean);
        return String(raw).split(/[\n,;]+/).map(s => s.trim()).filter(Boolean);
    }

    function getCoverQualityConfig() {
        const mode = gmGet('COVER_IMAGE_QUALITY', 'fast');
        if (mode === 'high') {
            return { scale: 2.0, quality: 0.9, label: 'Nét cao' };
        }
        return { scale: 1.25, quality: 0.78, label: 'Nhanh & nhẹ' };
    }

    function normalizeVn(str) {
        return (str || '')
            .toLowerCase()
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/đ/g, 'd')
            .replace(/[^a-z0-9\s]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
    }

    // ==========================================
    // 4. LỊCH SỬ BÀI VIẾT CHỐNG TRÙNG LẶP
    // ==========================================
    function getPublishedHistory() {
        const list = gmGet('DUCAN_PUBLISHED_HISTORY', []);
        return Array.isArray(list) ? list : [];
    }

    function recordPublishedDocument(docCode, title, filename) {
        const list = getPublishedHistory();
        list.unshift({
            docCode: docCode || '',
            title: title || '',
            filename: filename || '',
            time: new Date().toISOString()
        });
        gmSet('DUCAN_PUBLISHED_HISTORY', list.slice(0, 100));
    }

    function checkDuplicateDocument(filename) {
        const list = getPublishedHistory();
        const normName = normalizeVn(filename.replace(/\.[^/.]+$/, ''));
        return list.find(it => normalizeVn(it.filename.replace(/\.[^/.]+$/, '')) === normName);
    }

    // ==========================================
    // 5. XỬ LÝ NGÀY BAN HÀNH & NGÀY ĐĂNG (+1 NGÀY CHO VĂN BẢN XÃ)
    // ==========================================
    function parseVnDateStr(str) {
        if (!str) return null;
        const m = String(str).match(/(\d{1,2})[\/\-\.](\d{1,2})[\/\-\.](\d{4})/);
        if (!m) return null;
        const d = parseInt(m[1], 10);
        const mo = parseInt(m[2], 10);
        const y = parseInt(m[3], 10);
        if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
        const now = new Date();
        const dt = new Date(y, mo - 1, d, now.getHours(), now.getMinutes(), 0);
        if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null;
        return dt;
    }

    function extractDocumentDateFromText(text, filename = '') {
        const combined = `${filename}\n${text || ''}`;
        // Tìm ngày ở mẫu "ngày DD tháng MM năm YYYY"
        const m1 = combined.match(/ngày\s+(\d{1,2})\s+tháng\s+(\d{1,2})\s+năm\s+(\d{4})/i);
        if (m1) {
            return parseVnDateStr(`${m1[1]}/${m1[2]}/${m1[3]}`);
        }
        // Tìm DD/MM/YYYY
        const m2 = combined.match(/(\d{1,2})\/(\d{1,2})\/(20\d{2})/);
        if (m2) {
            return parseVnDateStr(`${m2[1]}/${m2[2]}/${m2[3]}`);
        }
        return null;
    }

    function computePublishDate(aiDateStr, extractedText, filename, title, docCode, issuerLevel) {
        let baseDate = parseVnDateStr(aiDateStr) || extractDocumentDateFromText(extractedText, filename) || new Date();
        const levelNorm = normalizeVn(issuerLevel || '');
        const isCommune = levelNorm.includes('xa') || (!levelNorm && /xa duc an|ubnd xa/i.test(normalizeVn(title + ' ' + docCode)));

        const finalDate = new Date(baseDate.getTime());
        let addedDay = false;
        if (isPlusOneDayForPublishDate && isCommune) {
            finalDate.setDate(finalDate.getDate() + 1);
            addedDay = true;
        }
        return {
            dateObj: finalDate,
            addedDay: addedDay,
            formatted: `${String(finalDate.getDate()).padStart(2, '0')}/${String(finalDate.getMonth() + 1).padStart(2, '0')}/${finalDate.getFullYear()}`
        };
    }

    // ==========================================
    // 6. TƯƠNG TÁC CỔNG ASP.NET WEBFORMS & TELERIK IFRAME
    // ==========================================
    function findAddNewButtonInDoc(doc) {
        if (!doc) return null;
        const items = doc.querySelectorAll('.rtbItem.rtbBtn, a.rtbWrap, button, input[type="button"]');
        for (const el of items) {
            const textEl = el.querySelector ? (el.querySelector('.rtbText') || el) : el;
            const txt = (textEl.textContent || el.value || '').trim();
            if (txt === 'Thêm mới') {
                return el.querySelector('a.rtbWrap') || el;
            }
        }
        return null;
    }

    function findInsertIframe() {
        // Tìm iframe đang mở & hiển thị trong dialog windialog có chứa form bài viết (ctrlAI9_fvArticle_txtTitle)
        const dialogs = Array.from(document.querySelectorAll('div[type="configDialog"].windialog iframe, iframe[src*="ModuleController.aspx"]'));
        for (const ifr of dialogs) {
            try {
                if (ifr.offsetWidth === 0 || ifr.offsetHeight === 0) continue;
                const iDoc = ifr.contentDocument || (ifr.contentWindow && ifr.contentWindow.document);
                if (iDoc && iDoc.getElementById('ctrlAI9_fvArticle_txtTitle')) {
                    return ifr;
                }
            } catch (e) { }
        }
        return null;
    }

    function waitForIframeLoad(iframe, timeoutMs = 30000) {
        return new Promise((resolve, reject) => {
            let done = false;
            const timer = setTimeout(() => {
                if (!done) {
                    done = true;
                    iframe.removeEventListener('load', onLoad);
                    reject(new Error('Quá thời gian chờ tải lại form sau khi upload (30s).'));
                }
            }, timeoutMs);

            function onLoad() {
                if (done) return;
                done = true;
                clearTimeout(timer);
                // Đợi Telerik $find sẵn sàng (tối đa 5 giây) để đảm bảo RadEditor & RadDatePicker đã khởi tạo
                const pollStart = Date.now();
                (function waitTelerik() {
                    try {
                        const w = iframe.contentWindow;
                        if (w && typeof w.$find === 'function' && w.$find('ctrlAI9_fvArticle_editContent')) {
                            setTimeout(() => resolve(iframe), 200);
                            return;
                        }
                    } catch (e) { }
                    if (Date.now() - pollStart < 5000) {
                        setTimeout(waitTelerik, 150);
                    } else {
                        setTimeout(() => resolve(iframe), 300);
                    }
                })();
            }

            iframe.addEventListener('load', onLoad, { once: true });
        });
    }

    async function ensureCreateFormIsOpen(logFn) {
        let ifr = findInsertIframe();
        if (ifr) return ifr;

        logFn('Đang tự động tìm và bấm nút "Thêm mới"...', 'info');
        let addBtn = findAddNewButtonInDoc(document);
        if (!addBtn) {
            const innerIframes = document.querySelectorAll('iframe');
            for (const f of innerIframes) {
                try {
                    const fDoc = f.contentDocument || (f.contentWindow && f.contentWindow.document);
                    addBtn = findAddNewButtonInDoc(fDoc);
                    if (addBtn) break;
                } catch (e) { }
            }
        }

        if (!addBtn) {
            throw new Error('Không tìm thấy nút "Thêm mới" trên giao diện. Hãy mở sẵn tab Quản trị tin tức rồi thử lại!');
        }

        addBtn.click();

        // Đợi tối đa 15 giây cho windialog + iframe Insert load xong
        const startTime = Date.now();
        while (Date.now() - startTime < 15000) {
            await new Promise(r => setTimeout(r, 350));
            ifr = findInsertIframe();
            if (ifr) {
                // Đợi thêm 400ms cho Telerik $find sẵn sàng
                await new Promise(r => setTimeout(r, 400));
                return ifr;
            }
        }
        throw new Error('Đã bấm Thêm mới nhưng chưa thấy cửa sổ form Tạo bài viết xuất hiện.');
    }

    function getRadEditorHtml(win, doc, editorId) {
        try {
            if (win && typeof win.$find === 'function') {
                const ed = win.$find(editorId);
                if (ed && typeof ed.get_html === 'function') {
                    return ed.get_html(true) || '';
                }
            }
        } catch (e) { }
        const ta = doc.getElementById(editorId + 'ContentHiddenTextarea');
        let rawVal = ta ? (ta.value || '') : '';
        if (rawVal && (rawVal.includes('%3c') || rawVal.includes('%3C'))) {
            try { rawVal = decodeURIComponent(rawVal); } catch (e) { }
        }
        return rawVal;
    }

    function setRadEditorHtml(win, doc, editorId, html) {
        let applied = false;
        try {
            if (win && typeof win.$find === 'function') {
                const ed = win.$find(editorId);
                if (ed && typeof ed.set_html === 'function') {
                    ed.set_html(html);
                    applied = true;
                }
            }
        } catch (e) { }

        const ta = doc.getElementById(editorId + 'ContentHiddenTextarea');
        if (ta) {
            ta.value = html;
        }
        if (!applied) {
            const contentDiv = doc.getElementById(editorId + '_contentDiv');
            if (contentDiv) contentDiv.innerHTML = html;
        }
    }

    /**
     * Upload file trực tiếp qua cơ chế native của cổng mới (#fupEditor + __doPostBack)
     * Chạy từ cửa sổ cha nên KHÔNG bị ngắt khi iframe thực hiện Full PostBack!
     */
    async function uploadFilesViaNativePostBack(iframe, files, uploadType, logFn) {
        if (!files || files.length === 0) return;

        const win = iframe.contentWindow;
        const doc = iframe.contentDocument || win.document;
        const fup = doc.getElementById('fupEditor');

        if (!fup) {
            throw new Error('Không tìm thấy input #fupEditor trong form để upload file.');
        }

        const dt = new DataTransfer();
        files.forEach(f => dt.items.add(f));
        fup.files = dt.files;

        win.editor_file_type = uploadType;

        if (uploadType !== 'AvatarImage') {
            // Đặt sẵn marker @#cursorContent trực tiếp vào editContent để server luôn tìm thấy vị trí chèn link,
            // tránh lỗi pasteHtml() khi RadEditor chưa từng được click focus trước đó
            setRadEditorHtml(win, doc, 'ctrlAI9_fvArticle_editContent', '<p>@#cursorContent</p>');
            win.editor_global = null;
        }

        logFn(`Đang tải ${files.length} tệp (${uploadType}) lên máy chủ qua hệ thống...`, 'info');
        const waitReload = waitForIframeLoad(iframe, 45000);

        if (typeof win.__doPostBack === 'function') {
            win.__doPostBack('ctrlAI9$lnkUploadFileEditor', uploadType);
        } else if (typeof win.uploadFileInEditor === 'function') {
            win.uploadFileInEditor();
        } else {
            throw new Error('Không tìm thấy hàm uploadFileInEditor hoặc __doPostBack trong iframe.');
        }

        await waitReload;
    }

    function setRadDate(win, doc, controlId, dateObj) {
        if (!dateObj || isNaN(dateObj.getTime())) return;
        try {
            if (win && typeof win.$find === 'function') {
                const picker = win.$find(controlId);
                if (picker && typeof picker.set_selectedDate === 'function') {
                    // Dùng Date constructor của iframe để tránh lỗi khác context (cross-frame instanceof Date)
                    const frameDate = new win.Date(dateObj.getTime());
                    picker.set_selectedDate(frameDate);
                    return;
                }
            }
        } catch (e) { }

        const inputEl = doc.getElementById(controlId + '_dateInput');
        if (inputEl) {
            const dStr = `${String(dateObj.getDate()).padStart(2, '0')}/${String(dateObj.getMonth() + 1).padStart(2, '0')}/${dateObj.getFullYear()}`;
            inputEl.value = dStr;
            inputEl.dispatchEvent(new Event('change', { bubbles: true }));
        }
    }

    function selectCategoryInTree(win, doc, categoryTextList) {
        if (!categoryTextList || categoryTextList.length === 0) return [];
        const matchedNames = [];
        const targetsNorm = categoryTextList.map(t => normalizeVn(t)).filter(Boolean);
        if (targetsNorm.length === 0) return [];

        const treeEl = doc.getElementById('ctrlAI9_fvArticle_trvArticleCategory');
        if (!treeEl) return [];

        const nodeSpans = treeEl.querySelectorAll('li.rtLI span.rtIn');
        nodeSpans.forEach(span => {
            const labelNorm = normalizeVn(span.textContent || '');
            if (!labelNorm) return;
            const isMatch = targetsNorm.some(t => labelNorm === t || (t.length >= 6 && labelNorm.includes(t)));
            if (isMatch) {
                const li = span.closest('li.rtLI');
                const chk = li ? li.querySelector('input.rtChk[type="checkbox"]') : null;
                if (chk && !chk.checked) {
                    chk.click();
                    matchedNames.push((span.textContent || '').trim());
                } else if (chk && chk.checked) {
                    matchedNames.push((span.textContent || '').trim());
                }
            }
        });
        return matchedNames;
    }

    function normalizeTitleCase(rawTitle) {
        const title = String(rawTitle || '').trim();
        if (!title) return '';
        const letters = title.replace(/[^A-Za-zÀ-ỹ]/g, '');
        const upperLetters = letters.replace(/[^A-ZÀÁÂÃÈÉÊÌÍÒÓÔÕÙÚĂĐĨŨƠƯẠ-Ỹ]/g, '');
        // Nếu tiêu đề đang bị IN HOA > 65% ký tự chữ thì tự động chuyển về Sentence case chuẩn
        if (letters.length > 10 && (upperLetters.length / letters.length) > 0.65) {
            let s = title.toLowerCase();
            s = s.charAt(0).toUpperCase() + s.slice(1);
            // Khôi phục viết hoa các từ viết tắt & địa danh phổ biến
            const preserveMap = [
                [/(?<![A-Za-zÀ-ỹ])ubnd(?![A-Za-zÀ-ỹ])/gi, 'UBND'],
                [/(?<![A-Za-zÀ-ỹ])hđnd(?![A-Za-zÀ-ỹ])/gi, 'HĐND'],
                [/(?<![A-Za-zÀ-ỹ])mttq(?![A-Za-zÀ-ỹ])/gi, 'MTTQ'],
                [/(?<![A-Za-zÀ-ỹ])cntt(?![A-Za-zÀ-ỹ])/gi, 'CNTT'],
                [/(?<![A-Za-zÀ-ỹ])tthc(?![A-Za-zÀ-ỹ])/gi, 'TTHC'],
                [/(?<![A-Za-zÀ-ỹ])cchc(?![A-Za-zÀ-ỹ])/gi, 'CCHC'],
                [/(?<![A-Za-zÀ-ỹ])qđ-ubnd(?![A-Za-zÀ-ỹ])/gi, 'QĐ-UBND'],
                [/(?<![A-Za-zÀ-ỹ])tb-ubnd(?![A-Za-zÀ-ỹ])/gi, 'TB-UBND'],
                [/(?<![A-Za-zÀ-ỹ])nq-hđnd(?![A-Za-zÀ-ỹ])/gi, 'NQ-HĐND'],
                [/(?<![A-Za-zÀ-ỹ])nđ-cp(?![A-Za-zÀ-ỹ])/gi, 'NĐ-CP'],
                [/(?<![A-Za-zÀ-ỹ])đức an(?![A-Za-zÀ-ỹ])/gi, 'Đức An'],
                [/(?<![A-Za-zÀ-ỹ])lâm đồng(?![A-Za-zÀ-ỹ])/gi, 'Lâm Đồng'],
                [/(?<![A-Za-zÀ-ỹ])đắk nông(?![A-Za-zÀ-ỹ])/gi, 'Đắk Nông'],
                [/(?<![A-Za-zÀ-ỹ])đắk kual(?![A-Za-zÀ-ỹ])/gi, 'Đắk Kual'],
                [/(?<![A-Za-zÀ-ỹ])việt nam(?![A-Za-zÀ-ỹ])/gi, 'Việt Nam']
            ];
            preserveMap.forEach(([re, rep]) => { s = s.replace(re, rep); });
            return s;
        }
        return title;
    }

    function cropTo16x9Canvas(srcElement, isDocumentPage) {
        const targetW = 1200;
        const targetH = 675; // Tỉ lệ chuẩn 16:9
        const outCanvas = document.createElement('canvas');
        outCanvas.width = targetW;
        outCanvas.height = targetH;
        const ctx = outCanvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, targetW, targetH);

        const srcW = srcElement.width || srcElement.naturalWidth;
        const srcH = srcElement.height || srcElement.naturalHeight;
        if (!srcW || !srcH) return outCanvas;

        if (isDocumentPage) {
            // Với trang văn bản A4: fit vừa chiều rộng 1200px và cắt phần đầu (quốc hiệu + tiêu đề + mở đầu)
            const scale = targetW / srcW;
            const drawH = srcH * scale;
            ctx.drawImage(srcElement, 0, 0, srcW, srcH, 0, 0, targetW, drawH);
        } else {
            // Với ảnh thường: cover-crop căn giữa chuẩn 16:9
            const scale = Math.max(targetW / srcW, targetH / srcH);
            const drawW = srcW * scale;
            const drawH = srcH * scale;
            const dx = (targetW - drawW) / 2;
            const dy = (targetH - drawH) / 2;
            ctx.drawImage(srcElement, 0, 0, srcW, srcH, dx, dy, drawW, drawH);
        }
        return outCanvas;
    }

    function getAvailableCategoriesFromTree(doc) {
        if (!doc) return [];
        const treeEl = doc.getElementById('ctrlAI9_fvArticle_trvArticleCategory');
        if (!treeEl) return [];
        const names = [];
        treeEl.querySelectorAll('li.rtLI span.rtIn').forEach(sp => {
            const t = (sp.textContent || '').trim();
            if (t) names.push(t);
        });
        return names;
    }

    function highlightSuggestedCategoriesInTree(doc, suggestedList) {
        if (!doc || !suggestedList || suggestedList.length === 0) return [];
        const treeEl = doc.getElementById('ctrlAI9_fvArticle_trvArticleCategory');
        if (!treeEl) return [];

        // Xóa gợi ý cũ nếu có
        treeEl.querySelectorAll('.da-cat-suggested-badge').forEach(b => b.remove());
        treeEl.querySelectorAll('span.rtIn.da-cat-suggested').forEach(sp => {
            sp.classList.remove('da-cat-suggested');
            sp.style.backgroundColor = '';
            sp.style.border = '';
            sp.style.borderRadius = '';
            sp.style.padding = '';
            sp.style.fontWeight = '';
            sp.style.color = '';
        });

        const targetsNorm = suggestedList.map(t => normalizeVn(t)).filter(Boolean);
        const highlighted = [];
        let firstHighlightedEl = null;

        treeEl.querySelectorAll('li.rtLI span.rtIn').forEach(span => {
            const labelNorm = normalizeVn(span.textContent || '');
            if (!labelNorm) return;
            const isMatch = targetsNorm.some(t =>
                labelNorm === t ||
                (t.length >= 6 && labelNorm.includes(t)) ||
                (labelNorm.length >= 6 && t.includes(labelNorm))
            );
            if (isMatch) {
                span.classList.add('da-cat-suggested');
                span.style.backgroundColor = '#fef08a';
                span.style.border = '1.5px solid #eab308';
                span.style.borderRadius = '5px';
                span.style.padding = '1px 6px';
                span.style.fontWeight = '700';
                span.style.color = '#854d0e';

                const badge = doc.createElement('span');
                badge.className = 'da-cat-suggested-badge';
                badge.textContent = ' ✨ Gợi ý';
                badge.style.cssText = 'font-size:11px; color:#b45309; font-weight:700; margin-left:4px;';
                span.appendChild(badge);

                highlighted.push((span.textContent || '').replace('✨ Gợi ý', '').trim());
                if (!firstHighlightedEl) firstHighlightedEl = span;
            }
        });

        if (firstHighlightedEl && typeof firstHighlightedEl.scrollIntoView === 'function') {
            try { firstHighlightedEl.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) { }
        }
        return highlighted;
    }

    // ==========================================
    // 7. GỌI GEMINI AI (MULTI-KEY & MULTI-MODEL FALLBACK)
    // ==========================================
    async function callGeminiAI(extractedText, filename, base64CoverImage, promptKey, apiKeys, availableCats = []) {
        let templatePrompt = gmGet('CUSTOM_PROMPT_' + promptKey, null) || DEFAULT_PROMPTS[promptKey] || DEFAULT_PROMPTS['default'];
        const catsText = availableCats.length > 0 ? availableCats.map(c => `- ${c}`).join('\n') : '(Chưa tải được danh sách chuyên mục)';
        templatePrompt = templatePrompt
            .replace(/\{filename\}/g, filename || '')
            .replace(/\{availableCategories\}/g, catsText)
            .replace(/\{extractedText\}/g, extractedText || 'Văn bản dạng hình ảnh scan.');
        if (!templatePrompt.includes(catsText) && availableCats.length > 0) {
            templatePrompt += `\n\nDANH SÁCH CHUYÊN MỤC HIỆN CÓ (hãy chọn 1-3 tên phù hợp nhất trả về trong mảng "suggestedCategories"):\n${catsText}\nLƯU Ý: Tiêu đề "title" KHÔNG viết IN HOA toàn bộ, hãy viết hoa chữ cái đầu câu và tên riêng/viết tắt.`;
        }

        const parts = [{ text: templatePrompt }];
        if (base64CoverImage) {
            parts.push({
                inlineData: {
                    mimeType: 'image/jpeg',
                    data: base64CoverImage
                }
            });
        }

        let userSelectedModel = gmGet('GEMINI_MODEL', 'gemini-3.8-flash');
        const deprecatedModels = ['gemini-1.5-flash', 'gemini-1.5-pro', 'gemini-2.0-flash', 'gemini-2.0-flash-lite'];
        if (!userSelectedModel || deprecatedModels.includes(userSelectedModel)) {
            userSelectedModel = 'gemini-3.8-flash';
            gmSet('GEMINI_MODEL', userSelectedModel);
        }
        const candidateModels = [
            userSelectedModel,
            'gemini-3.8-flash',
            'gemini-3.5-flash-lite',
            'gemini-3.6-flash',
            'gemini-3.1-flash-lite',
            'gemini-3.1-flash-lite-preview',
            'gemini-3-flash-preview'
        ];
        const uniqueModels = Array.from(new Set(candidateModels.filter(Boolean)));

        let lastError = null;
        const errorSummary = [];
        for (let kIdx = 0; kIdx < apiKeys.length; kIdx++) {
            const currentApiKey = apiKeys[kIdx];
            for (const model of uniqueModels) {
                try {
                    const result = await new Promise((resolve, reject) => {
                        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${currentApiKey}`;
                        const payload = JSON.stringify({
                            contents: [{ parts }],
                            generationConfig: {
                                temperature: 0.2,
                                responseMimeType: 'application/json',
                                responseSchema: {
                                    type: 'OBJECT',
                                    properties: {
                                        documentCode: { type: 'STRING' },
                                        documentDate: { type: 'STRING' },
                                        issuerLevel: { type: 'STRING' },
                                        title: { type: 'STRING' },
                                        summaryText: { type: 'STRING' },
                                        suggestedCategories: { type: 'ARRAY', items: { type: 'STRING' } },
                                        contentHtml: { type: 'STRING' }
                                    },
                                    required: ['title', 'contentHtml']
                                }
                            }
                        });

                        const handleResp = (status, text) => {
                            if (status >= 200 && status < 300) {
                                try {
                                    const resJson = JSON.parse(text);
                                    const cand = resJson && resJson.candidates && resJson.candidates[0];
                                    const rawOut = cand && cand.content && cand.content.parts && cand.content.parts[0] && cand.content.parts[0].text;
                                    if (!rawOut) {
                                        const reason = (cand && cand.finishReason) || (resJson && resJson.promptFeedback && resJson.promptFeedback.blockReason) || 'EMPTY_RESPONSE';
                                        throw new Error(`Không có nội dung trả về (${reason})`);
                                    }
                                    const cleanJsonStr = rawOut.replace(/^```json\s*/i, '').replace(/```\s*$/, '').trim();
                                    const parsed = JSON.parse(cleanJsonStr);
                                    resolve({
                                        documentCode: parsed.documentCode || '',
                                        documentDate: parsed.documentDate || '',
                                        issuerLevel: parsed.issuerLevel || '',
                                        title: parsed.title || '',
                                        summaryText: parsed.summaryText || '',
                                        suggestedCategories: Array.isArray(parsed.suggestedCategories) ? parsed.suggestedCategories : [],
                                        contentHtml: parsed.contentHtml || ''
                                    });
                                } catch (parseErr) {
                                    reject(new Error('Lỗi parse JSON từ Gemini: ' + parseErr.message));
                                }
                            } else {
                                reject(new Error(`HTTP ${status}: ${String(text || '').slice(0, 180)}`));
                            }
                        };

                        if (typeof GM_xmlhttpRequest !== 'undefined') {
                            GM_xmlhttpRequest({
                                method: 'POST',
                                url,
                                headers: { 'Content-Type': 'application/json' },
                                data: payload,
                                timeout: 45000,
                                onload: (r) => handleResp(r.status, r.responseText),
                                onerror: () => reject(new Error('Lỗi mạng khi gọi Gemini API')),
                                ontimeout: () => reject(new Error('Hết thời gian chờ Gemini API'))
                            });
                        } else {
                            fetch(url, {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: payload
                            })
                                .then(async r => handleResp(r.status, await r.text()))
                                .catch(reject);
                        }
                    });
                    return result;
                } catch (err) {
                    lastError = err;
                    errorSummary.push(`Key#${kIdx + 1}/${model}: ${err.message}`);
                }
            }
        }
        throw new Error(errorSummary.length > 0 ? errorSummary.join(' | ') : (lastError ? lastError.message : 'Tất cả Gemini API Key / Model đều thất bại.'));
    }

    // ==========================================
    // 8. KHỞI TẠO GIAO DIỆN & LUỒNG TƯƠNG TÁC CHÍNH
    // ==========================================
    const wrapper = document.createElement('div');
    wrapper.className = 'da-auto-wrapper';
    wrapper.innerHTML = `<button type="button" class="da-floating-btn" id="da-open-modal-btn">✨ Tạo bài viết AI</button>`;
    document.body.appendChild(wrapper);

    const modalOverlay = document.createElement('div');
    modalOverlay.className = 'da-modal-overlay';
    modalOverlay.innerHTML = `
        <div class="da-modal">
            <div class="da-modal-header">
                <div class="da-modal-title">✨ Trợ lý Đăng bài — Cổng Đức An</div>
                <button type="button" class="da-close-btn" id="da-close-modal-btn">&times;</button>
            </div>
            <div class="da-tabs">
                <button type="button" class="da-tab-btn active" data-tab="main">📄 Tài liệu & Đăng bài</button>
                <button type="button" class="da-tab-btn" data-tab="settings">⚙ Cấu hình</button>
            </div>
            <div class="da-modal-body">
                <!-- TAB 1 -->
                <div id="da-tab-main">
                    <div class="da-form-group" style="display: flex; gap: 10px; align-items: center;">
                        <div style="flex: 1;">
                            <label class="da-form-label">Mẫu Prompt AI:</label>
                            <select id="da-prompt-select" class="da-select">
                                ${Object.entries(PROMPT_LABELS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}
                            </select>
                        </div>
                        <div style="padding-top: 20px; display: flex; gap: 12px; align-items: center;">
                            <label style="display: inline-flex; align-items: center; gap: 5px; font-size: 12.5px; cursor: pointer; font-weight: 600; color: #0f172a;" title="Cắt sẵn ảnh đại diện 16:9 (1200×675)">
                                <input type="checkbox" id="da-chk-crop-16x9" ${gmGet('COVER_CROP_16X9', true) ? 'checked' : ''}>
                                Cắt bìa 16:9
                            </label>
                            <label style="display: inline-flex; align-items: center; gap: 5px; font-size: 12.5px; cursor: pointer; font-weight: 600; color: #0f172a;">
                                <input type="checkbox" id="da-chk-plus-one-day" ${isPlusOneDayForPublishDate ? 'checked' : ''}>
                                +1 ngày (VB xã)
                            </label>
                        </div>
                    </div>

                    <div class="da-dropzone" id="da-dropzone">
                        <div style="font-size: 24px; margin-bottom: 4px;">📂</div>
                        <div style="font-weight: 600; color: #1e293b;">Kéo thả hoặc bấm để chọn PDF / Word / Ảnh</div>
                        <div style="font-size: 12px; color: #64748b; margin-top: 2px;">Tự động tạo ảnh bìa, phân tích AI và điền Form</div>
                        <input type="file" id="da-file-input" multiple accept=".pdf,.doc,.docx,.jpg,.jpeg,.png" style="display: none;">
                    </div>

                    <table class="da-file-list" id="da-file-table" style="display: none;">
                        <thead>
                            <tr>
                                <th>Tên tệp</th>
                                <th style="width: 75px;">Dung lượng</th>
                                <th style="width: 85px; text-align: center;">Ảnh bìa</th>
                                <th style="width: 85px; text-align: center;">Gửi AI</th>
                                <th style="width: 45px; text-align: center;">Xóa</th>
                            </tr>
                        </thead>
                        <tbody id="da-file-tbody"></tbody>
                    </table>

                    <div id="da-preview-area" style="display: none; align-items: center; gap: 12px; padding: 8px 12px; background: #f1f5f9; border-radius: 8px; margin-bottom: 12px;">
                        <img id="da-cover-preview" style="width: 56px; height: 74px; object-fit: cover; border-radius: 4px; border: 1px solid #cbd5e1;" />
                        <div id="da-preview-info" style="font-size: 12px; color: #334155; font-weight: 600;"></div>
                    </div>

                    <button type="button" class="da-btn-primary" id="da-start-process-btn">🚀 Phân tích AI & Điền Form</button>
                    <div class="da-progress-wrap" id="da-progress-wrap">
                        <div class="da-progress-head">
                            <span id="da-progress-label">Đang xử lý...</span>
                            <span id="da-progress-pct">0%</span>
                        </div>
                        <div class="da-progress-track">
                            <div class="da-progress-fill" id="da-progress-fill"></div>
                        </div>
                    </div>
                    <div class="da-status-box" id="da-status-box">Sẵn sàng. Hãy chọn tệp để bắt đầu.</div>
                </div>

                <!-- TAB 2 -->
                <div id="da-tab-settings" style="display: none;">
                    <div class="da-form-group">
                        <label class="da-form-label">Gemini API Keys (mỗi key 1 dòng):</label>
                        <textarea id="da-api-keys-input" class="da-textarea" rows="3" placeholder="AIzaSy..."></textarea>
                    </div>
                    <div class="da-form-group" style="display: flex; gap: 12px;">
                        <div style="flex: 1;">
                            <label class="da-form-label" style="display:flex;justify-content:space-between;align-items:center;">
                                <span>Model AI:</span>
                                <button type="button" id="da-refresh-models-btn" style="font-size:11px;padding:1px 6px;border:1px solid #cbd5e1;border-radius:4px;background:#f8fafc;cursor:pointer;">🔄 Quét từ Key</button>
                            </label>
                            <select id="da-model-select" class="da-select">
                                <option value="gemini-3.8-flash">gemini-3.8-flash (Free)</option>
                                <option value="gemini-3.5-flash-lite">gemini-3.5-flash-lite (Free)</option>
                                <option value="gemini-3.6-flash">gemini-3.6-flash (Free)</option>
                                <option value="gemini-3.1-flash-lite">gemini-3.1-flash-lite (Free)</option>
                                <option value="gemini-3-flash-preview">gemini-3-flash-preview (Free)</option>
                            </select>
                        </div>
                        <div style="flex: 1;">
                            <label class="da-form-label">Chất lượng ảnh bìa:</label>
                            <select id="da-cover-quality-select" class="da-select">
                                <option value="fast">Nhanh & nhẹ</option>
                                <option value="high">Nét cao</option>
                            </select>
                        </div>
                    </div>

                    <div class="da-form-group" style="padding: 10px 12px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px;">
                        <label class="da-form-label" style="margin-bottom: 6px;">Tùy chọn Form:</label>
                        <div style="display: flex; gap: 14px; flex-wrap: wrap; font-size: 12.5px; margin-bottom: 8px;">
                            <label style="cursor: pointer;"><input type="checkbox" id="da-opt-isnew"> Tin mới</label>
                            <label style="cursor: pointer;"><input type="checkbox" id="da-opt-ishot"> Tin nổi bật</label>
                            <label style="cursor: pointer;"><input type="checkbox" id="da-opt-approved"> Duyệt hiển thị</label>
                            <label style="cursor: pointer;"><input type="checkbox" id="da-opt-auto-avatar"> Tự lấy ảnh từ chi tiết</label>
                        </div>
                        <div style="display: flex; gap: 10px; margin-bottom: 8px;">
                            <div style="flex: 1;">
                                <label class="da-form-label">Loại tin tức mặc định:</label>
                                <select id="da-opt-loaitt" class="da-select">
                                    <option value="2">Bài viết</option>
                                    <option value="1">Tin</option>
                                </select>
                            </div>
                        </div>
                        <label class="da-form-label">Chuyên mục tự động chọn:</label>
                        <input type="text" id="da-default-categories-input" class="da-input" placeholder="VD: Tin hoạt động của Xã, Thông báo của UBND">
                    </div>

                    <div class="da-form-group">
                        <label class="da-form-label">Prompt (<span id="da-editing-prompt-label" class="da-badge-info">default</span>):</label>
                        <textarea id="da-custom-prompt-input" class="da-textarea" rows="5"></textarea>
                    </div>
                    <div style="display: flex; gap: 8px;">
                        <button type="button" class="da-btn-primary" id="da-save-settings-btn" style="flex: 2;">💾 Lưu cấu hình</button>
                        <button type="button" id="da-reset-prompt-btn" style="flex: 1; border: 1px solid #cbd5e1; border-radius: 8px; background: #f1f5f9; cursor: pointer; font-weight: 600;">↺ Khôi phục gốc</button>
                    </div>
                </div>
            </div>
        </div>
    `;
    document.body.appendChild(modalOverlay);

    // State UI
    let stagedFiles = [];
    const statusBox = document.getElementById('da-status-box');
    const fileInput = document.getElementById('da-file-input');
    const dropzone = document.getElementById('da-dropzone');
    const fileTable = document.getElementById('da-file-table');
    const fileTbody = document.getElementById('da-file-tbody');
    const startProcessBtn = document.getElementById('da-start-process-btn');
    const promptSelect = document.getElementById('da-prompt-select');

    function logStatus(msg, type = 'info') {
        const colors = { info: '#334155', success: '#15803d', error: '#dc2626', warn: '#b45309' };
        const icons = { info: 'ℹ️', success: '✅', error: '❌', warn: '⚠️' };
        const time = new Date().toLocaleTimeString('vi-VN');
        const line = document.createElement('div');
        line.style.color = colors[type] || '#334155';
        line.textContent = `[${time}] ${icons[type] || ''} ${msg}`;
        statusBox.appendChild(line);
        statusBox.scrollTop = statusBox.scrollHeight;
    }

    function renderFileList() {
        if (stagedFiles.length === 0) {
            fileTable.style.display = 'none';
            fileTbody.innerHTML = '';
            return;
        }
        fileTable.style.display = 'table';
        fileTbody.innerHTML = stagedFiles.map((item, idx) => `
            <tr>
                <td style="word-break: break-all;">${escapeHtml(item.file.name)}</td>
                <td>${(item.file.size / 1024).toFixed(1)} KB</td>
                <td style="text-align: center;"><input type="radio" name="da-cover-radio" data-idx="${idx}" ${item.isCover ? 'checked' : ''}></td>
                <td style="text-align: center;"><input type="checkbox" class="da-gemini-chk" data-idx="${idx}" ${item.sendToGemini ? 'checked' : ''}></td>
                <td style="text-align: center;"><button type="button" class="da-remove-file" data-idx="${idx}" style="border:none;background:none;color:#dc2626;cursor:pointer;font-weight:700;">✕</button></td>
            </tr>
        `).join('');

        fileTbody.querySelectorAll('input[name="da-cover-radio"]').forEach(r => {
            r.onchange = () => {
                const i = Number(r.getAttribute('data-idx'));
                stagedFiles.forEach((f, idx) => { f.isCover = (idx === i); });
            };
        });
        fileTbody.querySelectorAll('.da-gemini-chk').forEach(c => {
            c.onchange = () => {
                const i = Number(c.getAttribute('data-idx'));
                stagedFiles[i].sendToGemini = c.checked;
            };
        });
        fileTbody.querySelectorAll('.da-remove-file').forEach(b => {
            b.onclick = () => {
                const i = Number(b.getAttribute('data-idx'));
                stagedFiles.splice(i, 1);
                if (stagedFiles.length > 0 && !stagedFiles.some(f => f.isCover)) {
                    stagedFiles[0].isCover = true;
                }
                renderFileList();
            };
        });
    }

    function addFiles(files) {
        Array.from(files).forEach(file => {
            const dup = checkDuplicateDocument(file.name);
            if (dup) {
                logStatus(`Cảnh báo: Tệp "${file.name}" trùng tên với bài đã tạo lúc ${new Date(dup.time).toLocaleString('vi-VN')}.`, 'warn');
            }
            const isPdfOrImg = /\.(pdf|jpe?g|png)$/i.test(file.name);
            const hasCoverAlready = stagedFiles.some(f => f.isCover);
            stagedFiles.push({
                file,
                isCover: !hasCoverAlready && isPdfOrImg,
                sendToGemini: /\.pdf$/i.test(file.name)
            });
        });
        if (stagedFiles.length > 0 && !stagedFiles.some(f => f.isCover)) {
            stagedFiles[0].isCover = true;
        }
        if (stagedFiles.length > 0 && !stagedFiles.some(f => f.sendToGemini)) {
            stagedFiles[0].sendToGemini = true;
        }
        renderFileList();
    }

    // Event bindings UI
    document.getElementById('da-open-modal-btn').onclick = () => {
        loadSettingsToUI();
        modalOverlay.classList.add('show');
    };
    document.getElementById('da-close-modal-btn').onclick = () => modalOverlay.classList.remove('show');
    modalOverlay.onclick = (e) => { if (e.target === modalOverlay) modalOverlay.classList.remove('show'); };

    document.querySelectorAll('.da-tab-btn').forEach(btn => {
        btn.onclick = () => {
            document.querySelectorAll('.da-tab-btn').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            const t = btn.getAttribute('data-tab');
            document.getElementById('da-tab-main').style.display = (t === 'main') ? 'block' : 'none';
            document.getElementById('da-tab-settings').style.display = (t === 'settings') ? 'block' : 'none';
            if (t === 'settings') loadSettingsToUI();
        };
    });

    // Mini floating progress pill (luôn nổi trên cùng, kể cả khi popup Form đang mở)
    const miniProgressEl = document.createElement('div');
    miniProgressEl.className = 'da-mini-progress';
    miniProgressEl.id = 'da-mini-progress';
    miniProgressEl.innerHTML = `<span id="da-mini-progress-spin">⏳</span><span id="da-mini-progress-text" style="max-width:420px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">Đang xử lý...</span><span id="da-mini-progress-pct" style="color:#38bdf8;margin-left:auto;">0%</span><button type="button" id="da-mini-progress-close" style="display:none;background:none;border:none;color:#fff;font-size:15px;cursor:pointer;margin-left:6px;line-height:1;" title="Đóng">&times;</button>`;
    document.body.appendChild(miniProgressEl);

    const miniCloseBtn = document.getElementById('da-mini-progress-close');
    if (miniCloseBtn) {
        miniCloseBtn.onclick = (e) => {
            e.stopPropagation();
            miniProgressEl.style.display = 'none';
        };
    }
    miniProgressEl.onclick = () => {
        modalOverlay.classList.add('show');
    };

    let hideProgressTimer = null;

    function setProgress(pct, label, isError = false) {
        if (hideProgressTimer) {
            clearTimeout(hideProgressTimer);
            hideProgressTimer = null;
        }
        const clamped = Math.max(0, Math.min(100, Math.round(pct)));
        const wrap = document.getElementById('da-progress-wrap');
        const fill = document.getElementById('da-progress-fill');
        const lbl = document.getElementById('da-progress-label');
        const pctEl = document.getElementById('da-progress-pct');
        if (wrap) wrap.style.display = 'block';
        if (fill) {
            fill.style.width = `${clamped}%`;
            fill.style.background = isError ? '#dc2626' : 'linear-gradient(90deg, #0078d4, #10b981)';
        }
        if (lbl && label) lbl.textContent = label;
        if (pctEl) pctEl.textContent = isError ? 'Lỗi' : `${clamped}%`;

        miniProgressEl.style.display = 'flex';
        miniProgressEl.style.background = isError ? '#991b1b' : '#0f172a';
        miniProgressEl.style.cursor = 'pointer';
        const mTxt = document.getElementById('da-mini-progress-text');
        const mPct = document.getElementById('da-mini-progress-pct');
        const mSpin = document.getElementById('da-mini-progress-spin');
        if (mTxt && label) mTxt.textContent = label;
        if (mPct) mPct.textContent = isError ? 'Xem' : `${clamped}%`;
        if (mSpin) mSpin.textContent = isError ? '❌' : (clamped >= 100 ? '✅' : '⏳');
        if (miniCloseBtn) miniCloseBtn.style.display = isError ? 'inline-block' : 'none';
    }

    function hideProgressDelayed(ms = 2500) {
        if (hideProgressTimer) clearTimeout(hideProgressTimer);
        hideProgressTimer = setTimeout(() => {
            miniProgressEl.style.display = 'none';
            hideProgressTimer = null;
        }, ms);
    }

    // Chỉ hiển thị nút "✨ Tạo bài viết AI" khi đang ở trang Quản trị tin tức (có nút Thêm mới hoặc Form Insert)
    function isNewsManagementReady() {
        if (findInsertIframe()) return true;
        if (findAddNewButtonInDoc(document)) return true;
        const iframes = document.querySelectorAll('iframe');
        for (const f of iframes) {
            try {
                // Chỉ tính các iframe đang thực sự hiển thị (tránh tab ẩn vẫn giữ iframe trong DOM)
                if (f.offsetWidth === 0 || f.offsetHeight === 0) continue;
                const src = (f.getAttribute('src') || '');
                const fDoc = f.contentDocument || (f.contentWindow && f.contentWindow.document);
                if (!fDoc) continue;
                const isNewsFrame = src.includes('mid=9') || Boolean(fDoc.getElementById('ctrlAI9_grvListArticle')) || Boolean(fDoc.getElementById('ctrlAI9_fvArticle_txtTitle'));
                if (isNewsFrame && (findAddNewButtonInDoc(fDoc) || fDoc.getElementById('ctrlAI9_fvArticle_txtTitle'))) {
                    return true;
                }
            } catch (e) { }
        }
        return false;
    }

    // Nhúng nút/vùng kéo thả ngay cạnh nút Lưu | Thoát bên trong Form Tạo bài viết
    function ensureToolbarAiButtonInForm() {
        const ifr = findInsertIframe();
        if (!ifr) return;
        try {
            const iDoc = ifr.contentDocument || (ifr.contentWindow && ifr.contentWindow.document);
            if (!iDoc || iDoc.getElementById('da-inline-ai-btn')) return;

            const ul = iDoc.querySelector('#ctrlAI9_fvArticle_toolEditArticle ul.rtbUL');
            if (!ul) return;

            const li = iDoc.createElement('li');
            li.id = 'da-inline-ai-toolbar-item';
            li.style.cssText = 'display:inline-flex;align-items:center;margin-left:10px;vertical-align:middle;';

            const btn = iDoc.createElement('button');
            btn.type = 'button';
            btn.id = 'da-inline-ai-btn';
            const baseLabel = '✨ Tạo bài viết AI (Bấm hoặc kéo thả file vào đây)';
            btn.textContent = baseLabel;
            btn.style.cssText = 'background:linear-gradient(135deg,#0078d4,#005a9e);color:#fff;border:1.5px dashed #93c5fd;border-radius:6px;padding:4px 14px;font-size:12.5px;font-weight:600;cursor:pointer;line-height:1.4;transition:all 0.15s;box-shadow:0 2px 6px rgba(0,120,212,0.28);';

            btn.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                loadSettingsToUI();
                modalOverlay.classList.add('show');
            };
            btn.addEventListener('dragenter', (e) => {
                e.preventDefault();
                e.stopPropagation();
                btn.style.background = 'linear-gradient(135deg,#059669,#047857)';
                btn.style.transform = 'scale(1.03)';
                btn.textContent = '📥 Thả file vào đây để tạo bài!';
            });
            btn.addEventListener('dragover', (e) => {
                e.preventDefault();
                e.stopPropagation();
                if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
            });
            btn.addEventListener('dragleave', (e) => {
                if (e.target === btn) {
                    btn.style.background = 'linear-gradient(135deg,#0078d4,#005a9e)';
                    btn.style.transform = '';
                    btn.textContent = baseLabel;
                }
            });
            btn.addEventListener('drop', (e) => {
                e.preventDefault();
                e.stopPropagation();
                btn.style.background = 'linear-gradient(135deg,#0078d4,#005a9e)';
                btn.style.transform = '';
                btn.textContent = baseLabel;
                const dt = e.dataTransfer;
                if (dt && dt.files && dt.files.length > 0) {
                    loadSettingsToUI();
                    modalOverlay.classList.add('show');
                    addFiles(dt.files);
                    logStatus(`Đã nhận ${dt.files.length} tệp kéo thả từ thanh công cụ Form.`, 'success');
                }
            });

            li.appendChild(btn);
            ul.appendChild(li);

            // Chặn trình duyệt mở thẳng file PDF nếu người dùng thả trượt ra ngoài nút vài pixel trên nền Form
            if (!iDoc.__daDragDropGuarded) {
                iDoc.__daDragDropGuarded = true;
                iDoc.addEventListener('dragover', (e) => { e.preventDefault(); });
                iDoc.addEventListener('drop', (e) => { e.preventDefault(); });
            }
        } catch (e) { }
    }

    function updateFloatingButtonVisibility() {
        const ready = isNewsManagementReady();
        wrapper.style.display = ready ? 'block' : 'none';
        if (ready) ensureToolbarAiButtonInForm();
    }
    updateFloatingButtonVisibility();
    setInterval(updateFloatingButtonVisibility, 800);

    // Kéo thả file (bắt toàn bộ dragenter / dragover / drop trên dropzone lẫn overlay để không bị trình duyệt chặn)
    dropzone.onclick = () => fileInput.click();
    fileInput.onchange = (e) => { addFiles(e.target.files); fileInput.value = ''; };

    function handleFilesDrop(e) {
        e.preventDefault();
        e.stopPropagation();
        dropzone.classList.remove('dragover');
        const dt = e.dataTransfer;
        if (dt && dt.files && dt.files.length > 0) {
            addFiles(dt.files);
            logStatus(`Đã thêm ${dt.files.length} tệp từ thao tác kéo thả.`, 'success');
        }
    }

    const openModalBtn = document.getElementById('da-open-modal-btn');
    const origOpenBtnText = openModalBtn ? openModalBtn.textContent : '✨ Tạo bài viết AI';
    if (openModalBtn) {
        [wrapper, openModalBtn].forEach(el => {
            el.addEventListener('dragenter', (e) => {
                e.preventDefault();
                e.stopPropagation();
                openModalBtn.style.transform = 'scale(1.08)';
                openModalBtn.textContent = '📥 Thả file vào đây!';
            });
            el.addEventListener('dragover', (e) => {
                e.preventDefault();
                e.stopPropagation();
                if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
                openModalBtn.style.transform = 'scale(1.08)';
            });
            el.addEventListener('dragleave', (e) => {
                if (e.target === el) {
                    openModalBtn.style.transform = '';
                    openModalBtn.textContent = origOpenBtnText;
                }
            });
            el.addEventListener('drop', (e) => {
                e.preventDefault();
                e.stopPropagation();
                openModalBtn.style.transform = '';
                openModalBtn.textContent = origOpenBtnText;
                const dt = e.dataTransfer;
                if (dt && dt.files && dt.files.length > 0) {
                    loadSettingsToUI();
                    modalOverlay.classList.add('show');
                    addFiles(dt.files);
                    logStatus(`Đã nhận ${dt.files.length} tệp kéo thả vào nút nổi.`, 'success');
                }
            });
        });
    }

    [dropzone, modalOverlay].forEach(target => {
        target.addEventListener('dragenter', (e) => {
            e.preventDefault();
            e.stopPropagation();
            dropzone.classList.add('dragover');
        });
        target.addEventListener('dragover', (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
            dropzone.classList.add('dragover');
        });
        target.addEventListener('dragleave', (e) => {
            if (e.target === target) dropzone.classList.remove('dragover');
        });
        target.addEventListener('drop', handleFilesDrop);
    });

    window.addEventListener('dragover', (e) => {
        if (modalOverlay.classList.contains('show')) e.preventDefault();
    });
    window.addEventListener('drop', (e) => {
        if (modalOverlay.classList.contains('show')) e.preventDefault();
    });

    const chkCrop16x9 = document.getElementById('da-chk-crop-16x9');
    if (chkCrop16x9) {
        chkCrop16x9.onchange = (e) => {
            gmSet('COVER_CROP_16X9', e.target.checked);
        };
    }

    document.getElementById('da-chk-plus-one-day').onchange = (e) => {
        isPlusOneDayForPublishDate = e.target.checked;
        gmSet('IS_PLUS_ONE_DAY_FOR_PUBLISH_DATE', isPlusOneDayForPublishDate);
    };

    const savedPromptKey = gmGet('LAST_SELECTED_PROMPT_KEY', 'default');
    if (promptSelect && DEFAULT_PROMPTS[savedPromptKey]) promptSelect.value = savedPromptKey;
    promptSelect.onchange = () => gmSet('LAST_SELECTED_PROMPT_KEY', promptSelect.value);

    function loadSettingsToUI() {
        document.getElementById('da-api-keys-input').value = getApiKeyList().join('\n');
        const modelSel = document.getElementById('da-model-select');
        let savedModel = gmGet('GEMINI_MODEL', 'gemini-3.8-flash');
        const oldDepr = ['gemini-1.5-flash', 'gemini-1.5-pro', 'gemini-2.0-flash', 'gemini-2.0-flash-lite'];
        if (!savedModel || oldDepr.includes(savedModel)) {
            savedModel = 'gemini-3.8-flash';
            gmSet('GEMINI_MODEL', savedModel);
        }
        if (modelSel) {
            if (!Array.from(modelSel.options).some(o => o.value === savedModel)) {
                const opt = document.createElement('option');
                opt.value = savedModel;
                opt.textContent = savedModel;
                modelSel.appendChild(opt);
            }
            modelSel.value = savedModel;
        }
        document.getElementById('da-cover-quality-select').value = gmGet('COVER_IMAGE_QUALITY', 'fast');
        document.getElementById('da-opt-isnew').checked = Boolean(gmGet('FORM_OPT_ISNEW', true));
        document.getElementById('da-opt-ishot').checked = Boolean(gmGet('FORM_OPT_ISHOT', false));
        document.getElementById('da-opt-approved').checked = Boolean(gmGet('FORM_OPT_APPROVED', true));
        document.getElementById('da-opt-auto-avatar').checked = Boolean(gmGet('FORM_OPT_AUTO_AVATAR', false));
        const loaittEl = document.getElementById('da-opt-loaitt');
        if (loaittEl) loaittEl.value = String(gmGet('FORM_OPT_LOAITT', '2'));
        document.getElementById('da-default-categories-input').value = gmGet('FORM_DEFAULT_CATEGORIES', '');

        const pKey = promptSelect.value || 'default';
        document.getElementById('da-editing-prompt-label').textContent = pKey;
        document.getElementById('da-custom-prompt-input').value = gmGet('CUSTOM_PROMPT_' + pKey, null) || DEFAULT_PROMPTS[pKey] || DEFAULT_PROMPTS['default'];
    }

    document.getElementById('da-save-settings-btn').onclick = () => {
        gmSet('GEMINI_API_KEYS', document.getElementById('da-api-keys-input').value.trim());
        gmSet('GEMINI_MODEL', document.getElementById('da-model-select').value);
        gmSet('COVER_IMAGE_QUALITY', document.getElementById('da-cover-quality-select').value);
        gmSet('FORM_OPT_ISNEW', document.getElementById('da-opt-isnew').checked);
        gmSet('FORM_OPT_ISHOT', document.getElementById('da-opt-ishot').checked);
        gmSet('FORM_OPT_APPROVED', document.getElementById('da-opt-approved').checked);
        gmSet('FORM_OPT_AUTO_AVATAR', document.getElementById('da-opt-auto-avatar').checked);
        const loaittEl = document.getElementById('da-opt-loaitt');
        if (loaittEl) gmSet('FORM_OPT_LOAITT', loaittEl.value);
        gmSet('FORM_DEFAULT_CATEGORIES', document.getElementById('da-default-categories-input').value.trim());

        const pKey = promptSelect.value || 'default';
        const customPrompt = document.getElementById('da-custom-prompt-input').value.trim();
        if (customPrompt) gmSet('CUSTOM_PROMPT_' + pKey, customPrompt);
        logStatus('Đã lưu toàn bộ cấu hình AI & Form mặc định!', 'success');
    };

    document.getElementById('da-reset-prompt-btn').onclick = () => {
        const pKey = promptSelect.value || 'default';
        gmSet('CUSTOM_PROMPT_' + pKey, null);
        document.getElementById('da-custom-prompt-input').value = DEFAULT_PROMPTS[pKey] || DEFAULT_PROMPTS['default'];
        logStatus(`Đã khôi phục Prompt gốc cho mục "${pKey}".`, 'info');
    };

    const refreshModelsBtn = document.getElementById('da-refresh-models-btn');
    if (refreshModelsBtn) {
        refreshModelsBtn.onclick = () => {
            const rawKeys = document.getElementById('da-api-keys-input').value.trim();
            const firstKey = rawKeys.split(/[\n,;]+/).map(s => s.trim()).find(Boolean) || getApiKeyList()[0];
            if (!firstKey) {
                alert('Vui lòng nhập ít nhất 1 Gemini API Key trước khi quét.');
                return;
            }
            refreshModelsBtn.disabled = true;
            refreshModelsBtn.textContent = '⏳ Đang quét...';
            const url = `https://generativelanguage.googleapis.com/v1beta/models?key=${firstKey}`;
            const handleList = (status, text) => {
                refreshModelsBtn.disabled = false;
                refreshModelsBtn.textContent = '🔄 Quét từ Key';
                if (status >= 200 && status < 300) {
                    try {
                        const data = JSON.parse(text);
                        const valid = (data.models || [])
                            .filter(m => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
                            .map(m => (m.name || '').replace(/^models\//, ''))
                            .filter(n => n.startsWith('gemini-') && !n.includes('tts') && !n.includes('image') && !n.includes('embedding'));
                        const sel = document.getElementById('da-model-select');
                        if (sel && valid.length > 0) {
                            const prev = sel.value;
                            sel.innerHTML = valid.map(m => `<option value="${m}">${m}</option>`).join('');
                            if (valid.includes(prev)) sel.value = prev;
                            alert(`Tìm thấy ${valid.length} model khả dụng cho Key của bạn!`);
                        }
                    } catch (e) {
                        alert('Lỗi đọc danh sách model: ' + e.message);
                    }
                } else {
                    alert(`Không thể lấy danh sách model (HTTP ${status}).`);
                }
            };
            if (typeof GM_xmlhttpRequest !== 'undefined') {
                GM_xmlhttpRequest({
                    method: 'GET',
                    url,
                    timeout: 15000,
                    onload: (r) => handleList(r.status, r.responseText),
                    onerror: () => { refreshModelsBtn.disabled = false; refreshModelsBtn.textContent = '🔄 Quét từ Key'; alert('Lỗi mạng.'); }
                });
            } else {
                fetch(url).then(async r => handleList(r.status, await r.text())).catch(() => { refreshModelsBtn.disabled = false; refreshModelsBtn.textContent = '🔄 Quét từ Key'; });
            }
        };
    }

    // ==========================================
    // 9. XỬ LÝ CHÍNH KHI BẤM BẮT ĐẦU
    // ==========================================
    startProcessBtn.onclick = async () => {
        if (stagedFiles.length === 0) {
            logStatus('Chưa có tệp nào được chọn!', 'error');
            return;
        }
        const apiKeys = getApiKeyList();
        if (apiKeys.length === 0) {
            logStatus('Chưa nhập Gemini API Key! Hãy mở tab "⚙ Cấu hình" để nhập Key.', 'error');
            document.querySelector('.da-tab-btn[data-tab="settings"]').click();
            return;
        }

        startProcessBtn.disabled = true;
        startProcessBtn.textContent = '⏳ Đang phân tích AI & xử lý Form...';
        statusBox.innerHTML = '';

        try {
            // Bước 1: Mở popup Insert Iframe nếu chưa mở (modalOverlay z-index: 999999 vẫn nổi trên để thấy rõ Progress)
            setProgress(10, 'Bước 1/7: Đang mở form Tạo mới...');
            let iframe = await ensureCreateFormIsOpen(logStatus);

            // Helper chống treo vô hạn khi đọc file / PDF.js Worker bị kẹt
            function withTimeout(promise, ms, label) {
                return new Promise((resolve, reject) => {
                    const timer = setTimeout(() => reject(new Error(`Quá thời gian (${Math.round(ms / 1000)}s) khi ${label}.`)), ms);
                    Promise.resolve(promise).then(
                        (val) => { clearTimeout(timer); resolve(val); },
                        (err) => { clearTimeout(timer); reject(err); }
                    );
                });
            }

            async function loadPdfDocumentSafe(arrayBuffer, fileName) {
                if (typeof window.pdfjsLib === 'undefined' || typeof window.pdfjsLib.getDocument !== 'function') {
                    throw new Error('Thư viện PDF.js chưa tải xong. Hãy tải lại trang (F5) và thử lại.');
                }
                try {
                    return await withTimeout(
                        window.pdfjsLib.getDocument({ data: arrayBuffer.slice(0) }).promise,
                        12000,
                        `khởi tạo PDF "${fileName}"`
                    );
                } catch (workerErr) {
                    logStatus(`PDF Worker phản hồi chậm (${workerErr.message}), chuyển sang chế độ đọc trực tiếp cho "${fileName}"...`, 'warn');
                    return await withTimeout(
                        window.pdfjsLib.getDocument({ data: arrayBuffer.slice(0), disableWorker: true }).promise,
                        25000,
                        `đọc PDF trực tiếp "${fileName}"`
                    );
                }
            }

            const pdfDocCache = new Map();
            async function getPdfDocForFile(file) {
                if (pdfDocCache.has(file)) return pdfDocCache.get(file);
                const rawBuf = await withTimeout(file.arrayBuffer(), 15000, `đọc dữ liệu tệp "${file.name}"`);
                const docObj = await loadPdfDocumentSafe(rawBuf, file.name);
                pdfDocCache.set(file, docObj);
                return docObj;
            }

            // Bước 2: Tạo ảnh bìa từ trang 1 PDF hoặc file ảnh (hỗ trợ cắt sẵn 16:9 1200x675)
            setProgress(22, 'Bước 2/7: Đang tạo ảnh bìa 16:9...');
            let coverItem = stagedFiles.find(f => f.isCover) || stagedFiles[0];
            let coverImageFile = null;
            let fullCoverDataUrl = null;
            const shouldCrop16x9 = chkCrop16x9 ? chkCrop16x9.checked : Boolean(gmGet('COVER_CROP_16X9', true));

            if (coverItem && /\.pdf$/i.test(coverItem.file.name)) {
                logStatus(`Đang render Trang 1 của "${coverItem.file.name}" làm ảnh bìa...`, 'info');
                const pdfDoc = await getPdfDocForFile(coverItem.file);
                const coverCfg = getCoverQualityConfig();
                const page1 = await withTimeout(pdfDoc.getPage(1), 15000, `tải Trang 1 của "${coverItem.file.name}"`);
                const viewport = page1.getViewport({ scale: coverCfg.scale });
                const canvas = document.createElement('canvas');
                const ctx = canvas.getContext('2d');
                canvas.width = viewport.width;
                canvas.height = viewport.height;
                await withTimeout(page1.render({ canvasContext: ctx, viewport }).promise, 20000, `render Trang 1 của "${coverItem.file.name}"`);

                // Giữ bản full Trang 1 gửi cho Gemini Vision đọc đủ chữ & ngày ký ở cuối trang
                fullCoverDataUrl = canvas.toDataURL('image/jpeg', 0.82);

                const outputCanvas = shouldCrop16x9 ? cropTo16x9Canvas(canvas, true) : canvas;
                const blob = await withTimeout(
                    new Promise(resolve => outputCanvas.toBlob(resolve, 'image/jpeg', coverCfg.quality)),
                    10000,
                    `xuất ảnh bìa "${coverItem.file.name}"`
                );
                if (!blob) throw new Error('Không thể tạo dữ liệu ảnh bìa JPEG.');
                const coverName = coverItem.file.name.replace(/\.[^/.]+$/, '') + (shouldCrop16x9 ? '_cover_16x9.jpg' : '_cover.jpg');
                coverImageFile = new File([blob], coverName, { type: 'image/jpeg' });

                const previewImg = document.getElementById('da-cover-preview');
                if (previewImg.dataset.objUrl) {
                    try { URL.revokeObjectURL(previewImg.dataset.objUrl); } catch (e) { }
                }
                const objUrl = URL.createObjectURL(blob);
                previewImg.dataset.objUrl = objUrl;
                previewImg.src = objUrl;
                document.getElementById('da-preview-info').textContent = `${coverName} (${outputCanvas.width}×${outputCanvas.height}px, ${(blob.size / 1024).toFixed(1)} KB)`;
                document.getElementById('da-preview-area').style.display = 'flex';
            } else if (coverItem && (coverItem.file.type.startsWith('image/') || /\.(jpe?g|png|gif|webp)$/i.test(coverItem.file.name))) {
                if (shouldCrop16x9) {
                    const rawImgUrl = URL.createObjectURL(coverItem.file);
                    const imgEl = await withTimeout(new Promise((res, rej) => {
                        const im = new Image();
                        im.onload = () => res(im);
                        im.onerror = () => rej(new Error(`Không thể đọc ảnh "${coverItem.file.name}".`));
                        im.src = rawImgUrl;
                    }), 10000, `tải ảnh "${coverItem.file.name}"`);
                    try { URL.revokeObjectURL(rawImgUrl); } catch (e) { }
                    const croppedCanvas = cropTo16x9Canvas(imgEl, false);
                    const blob = await withTimeout(
                        new Promise(resolve => croppedCanvas.toBlob(resolve, 'image/jpeg', 0.88)),
                        10000,
                        `cắt ảnh bìa "${coverItem.file.name}"`
                    );
                    if (!blob) throw new Error('Không thể xuất ảnh bìa 16:9.');
                    const coverName = coverItem.file.name.replace(/\.[^/.]+$/, '') + '_16x9.jpg';
                    coverImageFile = new File([blob], coverName, { type: 'image/jpeg' });
                    const previewImg = document.getElementById('da-cover-preview');
                    if (previewImg.dataset.objUrl) {
                        try { URL.revokeObjectURL(previewImg.dataset.objUrl); } catch (e) { }
                    }
                    const objUrl = URL.createObjectURL(blob);
                    previewImg.dataset.objUrl = objUrl;
                    previewImg.src = objUrl;
                    document.getElementById('da-preview-info').textContent = `${coverName} (1200×675px, ${(blob.size / 1024).toFixed(1)} KB)`;
                    document.getElementById('da-preview-area').style.display = 'flex';
                } else {
                    coverImageFile = coverItem.file;
                }
            }

            // Bước 3: Trích xuất toàn bộ văn bản từ các file PDF được chọn gửi AI
            setProgress(35, 'Bước 3/7: Đang trích xuất văn bản...');
            const geminiFiles = stagedFiles.filter(f => f.sendToGemini);
            let combinedText = '';
            try {
                for (const item of (geminiFiles.length > 0 ? geminiFiles : [stagedFiles[0]])) {
                    if (/\.pdf$/i.test(item.file.name)) {
                        logStatus(`Đang đọc chữ từ "${item.file.name}"...`, 'info');
                        const pdfDoc = await getPdfDocForFile(item.file);
                        combinedText += `\n\n=== TỆP: ${item.file.name} (${pdfDoc.numPages} trang) ===\n`;
                        for (let p = 1; p <= pdfDoc.numPages; p++) {
                            const page = await withTimeout(pdfDoc.getPage(p), 10000, `mở trang ${p} của "${item.file.name}"`);
                            const tc = await withTimeout(page.getTextContent(), 10000, `trích xuất chữ trang ${p}`);
                            combinedText += `\n--- Trang ${p} ---\n` + tc.items.map(it => it.str).join(' ');
                        }
                    } else {
                        combinedText += `\n\n=== TỆP ĐÍNH KÈM: ${item.file.name} ===\n`;
                    }
                }
            } finally {
                for (const docObj of pdfDocCache.values()) {
                    try { await docObj.destroy(); } catch (e) { }
                }
                pdfDocCache.clear();
            }

            let base64Cover = null;
            if (fullCoverDataUrl) {
                base64Cover = fullCoverDataUrl.split(',')[1] || null;
            } else if (coverImageFile) {
                base64Cover = await new Promise(res => {
                    const reader = new FileReader();
                    reader.onloadend = () => res(reader.result ? reader.result.split(',')[1] : null);
                    reader.readAsDataURL(coverImageFile);
                });
            }

            // Bước 4: Đọc danh sách chuyên mục thật từ Form & Gọi Gemini AI
            setProgress(48, 'Bước 4/7: Gemini AI đang đọc & biên tập bài...');
            const initDoc = iframe.contentDocument || (iframe.contentWindow && iframe.contentWindow.document);
            const availableCats = getAvailableCategoriesFromTree(initDoc);
            const pKey = promptSelect.value || 'default';
            logStatus(`Đang gửi dữ liệu tới Gemini AI (Mẫu: ${PROMPT_LABELS[pKey] || pKey})...`, 'info');
            const aiResult = await callGeminiAI(combinedText, (geminiFiles[0] || stagedFiles[0]).file.name, base64Cover, pKey, apiKeys, availableCats);
            logStatus('Gemini AI đã sinh Tiêu đề, Tóm tắt & Nội dung hoàn tất!', 'success');

            const rawTitle = (aiResult.title || '').trim() || stagedFiles[0].file.name.replace(/\.[^/.]+$/, '');
            const finalTitle = normalizeTitleCase(rawTitle);
            const cleanDocCode = (aiResult.documentCode || '').replace(/\s*\/\s*/g, '/').trim();
            const pubDateResult = computePublishDate(
                aiResult.documentDate,
                combinedText,
                stagedFiles[0].file.name,
                finalTitle,
                cleanDocCode,
                aiResult.issuerLevel
            );

            // Bước 5: Upload Ảnh đại diện (nếu có) qua cơ chế PostBack gốc của trang mới
            if (coverImageFile) {
                setProgress(68, 'Bước 5/7: Đang tải Ảnh đại diện lên máy chủ...');
                await uploadFilesViaNativePostBack(iframe, [coverImageFile], 'AvatarImage', logStatus);
                iframe = findInsertIframe() || iframe;
                logStatus('Đã upload Ảnh đại diện lên hệ thống thành công!', 'success');
            }

            // Bước 6: Upload tất cả File đính kèm qua #fupEditor ('AmazonDocument')
            const attachFiles = stagedFiles.map(s => s.file);
            if (attachFiles.length > 0) {
                setProgress(82, 'Bước 6/7: Đang tải tệp đính kèm lên máy chủ...');
                await uploadFilesViaNativePostBack(iframe, attachFiles, 'AmazonDocument', logStatus);
                iframe = findInsertIframe() || iframe;
                logStatus('Đã upload tệp đính kèm qua hệ thống!', 'success');
            }

            // Bước 7: Điền toàn bộ các trường vào Form trong Iframe (sau khi mọi PostBack đã ổn định)
            setProgress(94, 'Bước 7/7: Đang điền dữ liệu & gợi ý chuyên mục...');
            const win = iframe.contentWindow;
            const doc = iframe.contentDocument || win.document;

            // Tiêu đề
            const txtTitle = doc.getElementById('ctrlAI9_fvArticle_txtTitle');
            if (txtTitle) {
                txtTitle.value = finalTitle;
                txtTitle.dispatchEvent(new Event('change', { bubbles: true }));
            }

            // Nội dung tóm tắt (RadEditor editSummary)
            const summaryHtml = aiResult.summaryText ? `<p>${aiResult.summaryText}</p>` : '';
            if (summaryHtml) {
                setRadEditorHtml(win, doc, 'ctrlAI9_fvArticle_editSummary', summaryHtml);
            }

            // Nội dung chi tiết (RadEditor editContent):
            // Bóc tách chỉ lấy link tải file thật từ server vừa chèn, loại bỏ khung <iframe> PDF viewer chiếm diện tích
            const serverInsertedHtml = getRadEditorHtml(win, doc, 'ctrlAI9_fvArticle_editContent')
                .replace(/@#cursorContent/g, '')
                .replace(/<span id="editor-caret-marker"[^>]*>.*?<\/span>/gi, '')
                .trim();

            function buildCleanAttachmentBoxHtml(rawHtml) {
                if (!rawHtml) return '';
                const temp = document.createElement('div');
                temp.innerHTML = rawHtml;
                // Loại bỏ toàn bộ iframe viewer PDF chiếm diện tích
                temp.querySelectorAll('iframe').forEach(ifr => ifr.remove());

                const links = [];
                const seenHref = new Set();
                temp.querySelectorAll('a[href]').forEach(a => {
                    const href = (a.getAttribute('href') || '').trim();
                    if (!href || seenHref.has(href)) return;
                    seenHref.add(href);
                    const name = (a.textContent || '').trim() || decodeURIComponent(href.split('/').pop() || 'Tệp đính kèm');
                    links.push({ href, name });
                });

                if (links.length === 0) return '';

                const itemsHtml = links.map(it => {
                    const lower = it.name.toLowerCase();
                    const icon = lower.endsWith('.pdf') ? '📄'
                        : (lower.endsWith('.doc') || lower.endsWith('.docx')) ? '📝'
                        : (/\.(jpe?g|png|gif|webp)$/i.test(lower)) ? '🖼️' : '📎';
                    return `
                        <li style="margin: 6px 0; list-style: none;">
                            <a href="${escapeHtml(it.href)}" target="_blank" rel="noopener noreferrer" style="display: inline-flex; align-items: center; gap: 8px; padding: 6px 12px; background: #ffffff; border: 1px solid #cbd5e1; border-radius: 6px; color: #0369a1; font-weight: 600; font-size: 13.5px; text-decoration: none;">
                                <span>${icon}</span>
                                <span style="text-decoration: underline;">${escapeHtml(it.name)}</span>
                                <span style="font-size: 11.5px; color: #0284c7; background: #e0f2fe; padding: 2px 8px; border-radius: 999px; font-weight: 600;">Xem / Tải về</span>
                            </a>
                        </li>
                    `;
                }).join('');

                return `
                    <p>&nbsp;</p>
                    <div style="margin-top: 20px; padding: 14px 18px; background-color: #f8fafc; border: 1px solid #cbd5e1; border-left: 4px solid #0078d4; border-radius: 8px;">
                        <div style="font-weight: 700; color: #0078d4; font-size: 13.5px; margin-bottom: 10px; text-transform: uppercase; letter-spacing: 0.3px;">
                            📁 Tài liệu đính kèm:
                        </div>
                        <ul style="margin: 0; padding: 0;">
                            ${itemsHtml}
                        </ul>
                    </div>
                `;
            }

            const cleanAttachmentBox = buildCleanAttachmentBoxHtml(serverInsertedHtml);
            let mergedContentHtml = aiResult.contentHtml || '';
            if (cleanAttachmentBox) {
                mergedContentHtml += cleanAttachmentBox;
            }
            setRadEditorHtml(win, doc, 'ctrlAI9_fvArticle_editContent', mergedContentHtml);

            // Ngày tạo & Hiển thị từ ngày
            setRadDate(win, doc, 'ctrlAI9_fvArticle_txtDateCreate', pubDateResult.dateObj);
            setRadDate(win, doc, 'ctrlAI9_fvArticle_txtFromDate', pubDateResult.dateObj);
            logStatus(`Đã đặt Ngày tạo/Hiển thị: ${pubDateResult.formatted}${pubDateResult.addedDay ? ' (Đã +1 ngày VB cấp xã)' : ''}`, 'info');

            // Checkboxes Cấu hình hiển thị
            const chkIsNew = doc.getElementById('ctrlAI9_fvArticle_chkIsNew');
            const chkIsHot = doc.getElementById('ctrlAI9_fvArticle_chkIsHot');
            const chkApproved = doc.getElementById('ctrlAI9_fvArticle_chkApproved');
            const chkAutoAvatar = doc.getElementById('ctrlAI9_fvArticle_chkAutoGetImagePathFromDetail');

            if (chkIsNew) chkIsNew.checked = Boolean(gmGet('FORM_OPT_ISNEW', true));
            if (chkIsHot) chkIsHot.checked = Boolean(gmGet('FORM_OPT_ISHOT', false));
            if (chkApproved) chkApproved.checked = Boolean(gmGet('FORM_OPT_APPROVED', true));
            if (chkAutoAvatar && !coverImageFile) chkAutoAvatar.checked = Boolean(gmGet('FORM_OPT_AUTO_AVATAR', false));

            // Chọn Loại tin tức * (bắt buộc: 1 = Tin, 2 = Bài viết)
            const drLoaitt = doc.getElementById('ctrlAI9_fvArticle_drloaitt');
            if (drLoaitt) {
                const targetLoai = String(gmGet('FORM_OPT_LOAITT', '2'));
                drLoaitt.value = targetLoai;
                drLoaitt.dispatchEvent(new Event('change', { bubbles: true }));
            }

            // Chọn chuyên mục mặc định (nếu đã cấu hình) & Bôi nền vàng nổi bật các chuyên mục gợi ý từ AI
            const rawCats = gmGet('FORM_DEFAULT_CATEGORIES', '');
            const catList = rawCats ? rawCats.split(',').map(s => s.trim()).filter(Boolean) : [];
            if (catList.length === 0 && PROMPT_LABELS[pKey] && pKey !== 'default') {
                catList.push(PROMPT_LABELS[pKey].replace(/\s*\(.*?\)\s*/g, ''));
            }
            const ticked = selectCategoryInTree(win, doc, catList);
            if (ticked.length > 0) {
                logStatus(`Đã tự động tick chuyên mục mặc định: ${ticked.join(', ')}`, 'success');
            }

            // Bôi nền nổi bật các chuyên mục gợi ý để người đăng dễ nhìn & chọn
            const suggestCandidates = Array.isArray(aiResult.suggestedCategories) ? [...aiResult.suggestedCategories] : [];
            const titleNorm = normalizeVn(finalTitle + ' ' + cleanDocCode);
            if (suggestCandidates.length === 0) {
                if (/thong bao|tb-ubnd/i.test(titleNorm)) suggestCandidates.push('Thông báo của UBND', 'Tin hoạt động của Xã');
                else if (/ngan sach/i.test(titleNorm)) suggestCandidates.push('Công khai ngân sách');
                else if (/cai cach hanh chinh|cchc|cntt|cong nghe thong tin/i.test(titleNorm)) suggestCandidates.push('CCHC', 'Tin hoạt động của Xã', 'Thông báo của UBND');
                else suggestCandidates.push('Tin hoạt động của Xã', 'Thông báo của UBND');
            }
            const highlighted = highlightSuggestedCategoriesInTree(doc, suggestCandidates);
            if (highlighted.length > 0) {
                logStatus(`✨ Đã bôi nền gợi ý chuyên mục: ${highlighted.join(', ')}`, 'info');
            }

            recordPublishedDocument(cleanDocCode, finalTitle, stagedFiles[0].file.name);
            setProgress(100, '🎉 Hoàn tất 100%! Mời kiểm tra Form & bấm Lưu.');
            logStatus('🎉 HOÀN TẤT! Vui lòng kiểm tra lại bài viết trên Form và bấm nút "Lưu".', 'success');

            // Xóa hàng đợi file cũ để lượt tạo bài tiếp theo không bị dính file của bài trước
            stagedFiles = [];
            renderFileList();
            const previewArea = document.getElementById('da-preview-area');
            if (previewArea) previewArea.style.display = 'none';

            setTimeout(() => {
                modalOverlay.classList.remove('show');
                hideProgressDelayed(2200);
            }, 1000);
        } catch (err) {
            console.error('[DucAn Auto Article]', err);
            const errMsg = (err && err.message) ? err.message : String(err || 'Lỗi không xác định');
            setProgress(0, `Lỗi: ${errMsg}`, true);
            logStatus('Lỗi: ' + errMsg, 'error');
            modalOverlay.classList.add('show');
        } finally {
            startProcessBtn.disabled = false;
            startProcessBtn.textContent = '🚀 Phân tích AI & Điền Form';
        }
    };
})();

