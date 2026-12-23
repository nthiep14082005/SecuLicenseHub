# Hướng dẫn Tích hợp Đa Nhà cung cấp AI Miễn phí (`API_KEY.md`)

> Tài liệu kỹ thuật dành cho Thành viên B lấy về triển khai phần AI trên `SecuLicenseHub`.  
> **Nguyên tắc:** Không gắn cứng một nhà cung cấp, không đẩy API key thật lên Git, và **không để server crash** khi thiếu key hoặc hết hạn mức miễn phí.

---

## 1. Tổng quan & Lưu ý gói miễn phí

| Nhà cung cấp | Loại tác vụ hỗ trợ | Tình trạng miễn phí | Lưu ý kỹ thuật |
| :--- | :--- | :--- | :--- |
| **Gemini (Google AI Studio)** | **Ảnh (OCR Vision) + Text** | Có free tier (hạn mức/RPM và tên model có thể thay đổi theo thời điểm) | Là lựa chọn ưu tiên cho `POST /api/ai/ocr-product` và đứng đầu chuỗi fallback cho text. |
| **DeepSeek** | **Chỉ Text** *(không hỗ trợ ảnh OCR trong cấu hình này)* | API chính chủ (`api.deepseek.com`) thường tính phí *pay-as-you-go*. Để dùng **miễn phí**, gọi qua **OpenRouter** (model có hậu tố `:free`) hoặc chạy **Ollama local** | Chuẩn request tương thích OpenAI (`/chat/completions`). |
| **Muse / Cổng mở OpenAI-compatible** | **Chỉ Text** *(tùy provider)* | **Lưu ý:** Chưa xác nhận được dịch vụ tên *"Muse"* cung cấp LLM/OCR API free chuẩn công khai. Vì vậy cổng thứ 3 được thiết kế mở theo chuẩn **OpenAI-compatible** (`API Key` + `Base URL` + `Model ID`) | Có thể gắn **Mistral AI free tier** hoặc bất kỳ provider OpenAI-compatible nào khác mà không phải sửa adapter. |

---

## 2. Cách lấy API Key miễn phí

1. **Gemini (Google AI Studio):**
   - Truy cập Google AI Studio (`https://aistudio.google.com/`), đăng nhập Google và chọn **Get API key → Create API key**.
   - Kiểm tra danh sách model đang mở free tier tại thời điểm lấy key (ví dụ `gemini-2.5-flash`).
   - Dán vào `GEMINI_API_KEY` và `GEMINI_MODEL` trong `.env`.
2. **DeepSeek miễn phí (OpenRouter `:free` hoặc Ollama local):**
   - **Cách A — OpenRouter:** Tạo tài khoản tại `https://openrouter.ai/` → mục **Keys** → tạo API key → lọc model có hậu tố `:free` (kiểm tra tên model còn miễn phí tại thời điểm tạo key, ví dụ dòng `deepseek/...:free`). Đặt `DEEPSEEK_BASE_URL=https://openrouter.ai/api/v1`.
   - **Cách B — Ollama local (offline, 0đ):** Cài Ollama trên máy, kéo model phù hợp RAM (ví dụ `ollama pull deepseek-r1:1.5b` hoặc `deepseek-r1:7b`), đặt `DEEPSEEK_BASE_URL=http://localhost:11434/v1` và để `DEEPSEEK_API_KEY=ollama` (hoặc chuỗi placeholder vì Ollama local không kiểm tra key).
3. **Cổng mở thứ 3 (`MUSE_*` — OpenAI-compatible):**
   - Ví dụ dùng **Mistral AI** (`https://console.mistral.ai/`): tạo API key, đặt `MUSE_BASE_URL=https://api.mistral.ai/v1`, điền mã model free tier hiện hành vào `MUSE_MODEL` và key vào `MUSE_API_KEY`.
   - Nếu sau này nhóm xác định được dịch vụ khác hỗ trợ chuẩn `/chat/completions`, chỉ cần đổi 3 biến `MUSE_API_KEY`, `MUSE_BASE_URL`, `MUSE_MODEL` trong `.env`.

> **Nhắc lại:** Tên model và hạn mức miễn phí của từng nền tảng có thể thay đổi theo thời gian — luôn đối chiếu trang Models của nhà cung cấp lúc cấu hình `.env`.

---

## 3. Bản đồ tích hợp trong `SecuLicenseHub`

| Đường dẫn file thực tế | Nhánh đang chứa file | Vai trò | API phù hợp | Cơ chế fallback khi thiếu key |
| :--- | :--- | :--- | :--- | :--- |
| `.env` / `.env.example` | `.env.example` ở nhánh A & B; `.env` chỉ local | Khai báo biến môi trường AI | Tất cả | Server vẫn chạy với giá trị rỗng |
| `server/src/config/env.js` | `feat/a-core-admin-hardening` & `origin/test/b-integration` | Đọc và xuất cấu hình `env.gemini` (mở rộng thêm `env.ai`) | Tất cả | Không `throw` khi thiếu key |
| `server/src/modules/ocr/ocr.service.js` | `feat/a-core-admin-hardening` & `origin/test/b-integration` | `extractProductFromImage()` — OCR hóa đơn nhập kho | **Chỉ Gemini Vision** (cần đọc ảnh) | Trả `FALLBACK_OCR_DATA` (`isFallback: true`) |
| `server/src/utils/ai.util.js` | `origin/test/b-integration` | `generateJson(systemInstruction, input)` gọi `@google/genai` | Adapter text chung | Trả `null` khi thiếu key hoặc lỗi |
| `server/src/modules/ai/aiProvider.service.js` *(đề xuất tạo mới)* | Chưa có (đề xuất trên nhánh B) | Điều phối chuỗi provider `gemini -> deepseek -> muse` bằng `fetch` native | Log Analyzer, Chatbot | Trả `null` để caller rơi về fallback nội bộ |
| `server/src/modules/security/analyze.service.js` | `origin/test/b-integration` | `analyze({ limit, severityFilter })` — phân tích thống kê `audit_logs` | Chuỗi `gemini -> deepseek -> muse` | Trả `{ source: 'local', riskLevel, summary, threats, recommendedActions }` |
| `server/src/modules/security/security.controller.js` & `security.routes.js` | `origin/test/b-integration` *(nhánh A đang là skeleton `501`)* | Mount `POST /api/ai/analyze-logs` (có `requireAuth`, `requireAdmin`) | Gọi `analyze()` | Thông điệp JSON nên đổi check `data.source !== 'local'` |
| `server/src/modules/chatbot/chatbot.service.js` | `origin/test/b-integration` | `chat(message)` — tư vấn sản phẩm còn hàng trong PostgreSQL | Chuỗi `gemini -> deepseek -> muse` | Trả `{ source: 'catalog', reply, recommendedProductIds, products }` |
| `server/src/modules/chatbot/chatbot.controller.js` & `chatbot.routes.js` | `origin/test/b-integration` | Mount `POST /api/ai/chat` gọi `chat(req.body?.message)` | Gọi `chat()` | Giữ nguyên contract response cho Frontend |

- **Luồng OCR phiếu nhập (`POST /api/ai/ocr-product`):** bắt buộc cần model hỗ trợ ảnh (**Gemini Vision**).
- **Luồng Log Analyzer & Chatbot:** chạy chuỗi fallback **`gemini -> deepseek -> muse -> local/catalog`**.

---

## 4. Mẫu biến môi trường `.env` và `.env.example`

Thêm khối sau vào `.env` cục bộ (và cập nhật placeholder vào `.env.example` khi Thành viên B triển khai):

```env
# --- AI Providers (tất cả đều tùy chọn — thiếu key hệ thống vẫn chạy fallback) ---
AI_TEXT_PROVIDER_ORDER=gemini,deepseek,muse
AI_REQUEST_TIMEOUT_MS=10000

# 1. Gemini (Google AI Studio — hỗ trợ cả Vision OCR & Text)
GEMINI_API_KEY=your_gemini_api_key_here
GEMINI_MODEL=gemini-2.5-flash

# 2. DeepSeek miễn phí qua OpenRouter (:free) hoặc Ollama local (chỉ Text)
DEEPSEEK_API_KEY=your_openrouter_or_deepseek_api_key_here
DEEPSEEK_BASE_URL=https://openrouter.ai/api/v1
DEEPSEEK_MODEL=deepseek/deepseek-chat-v3-0324:free

# 3. Cổng mở thứ 3 — OpenAI-compatible (ví dụ Mistral AI free tier / Muse khi có API chuẩn)
MUSE_API_KEY=your_openai_compatible_api_key_here
MUSE_BASE_URL=https://api.mistral.ai/v1
MUSE_MODEL=mistral-small-latest
```

**Xác nhận `.gitignore`:** Trong `.gitignore` hiện tại (dòng **7–13**) đã chặn đầy đủ `.env`, `.env.*`, `server/.env`, `server/.env.*`, `client/.env`, `client/.env.*` và chỉ giữ ngoại lệ `!.env.example`, nên file `.env` cục bộ sẽ không bị đẩy lên Git.

---

## 5. Code mẫu tích hợp sẵn

### 5.1. Bổ sung vào `server/src/config/env.js` *(không đặt `required`)*

```js
const aiTimeoutMs = Number(process.env.AI_REQUEST_TIMEOUT_MS || 10000);

// Giữ nguyên env.gemini cũ để tương thích ngược với ocr.service.js
ai: {
  timeoutMs: Number.isFinite(aiTimeoutMs) && aiTimeoutMs > 0 ? aiTimeoutMs : 10000,
  textProviderOrder: String(process.env.AI_TEXT_PROVIDER_ORDER || 'gemini,deepseek,muse')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),
  providers: {
    gemini: {
      apiKey: (process.env.GEMINI_API_KEY || '').trim(),
      model: (process.env.GEMINI_MODEL || 'gemini-2.5-flash').trim()
    },
    deepseek: {
      apiKey: (process.env.DEEPSEEK_API_KEY || '').trim(),
      baseUrl: (process.env.DEEPSEEK_BASE_URL || 'https://openrouter.ai/api/v1').trim().replace(/\/+$/, ''),
      model: (process.env.DEEPSEEK_MODEL || 'deepseek/deepseek-chat-v3-0324:free').trim()
    },
    muse: {
      apiKey: (process.env.MUSE_API_KEY || '').trim(),
      baseUrl: (process.env.MUSE_BASE_URL || '').trim().replace(/\/+$/, ''),
      model: (process.env.MUSE_MODEL || '').trim()
    }
  }
}
```

### 5.2. Adapter đề xuất `server/src/modules/ai/aiProvider.service.js`

Sử dụng `fetch` native của Node.js (v20+), có `AbortSignal.timeout`, tự nhảy provider tiếp theo khi thiếu key, lỗi HTTP (gồm `429`), timeout hoặc JSON lỗi, và trả `null` để caller rơi về fallback có sẵn:

```js
const { GoogleGenAI } = require('@google/genai');
const env = require('../../config/env');

function parseJsonSafe(rawText) {
  if (!rawText || typeof rawText !== 'string') return null;
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  return JSON.parse(cleaned);
}

async function callGeminiJson(systemInstruction, input, cfg, timeoutMs) {
  if (!cfg?.apiKey) return null;
  const ai = new GoogleGenAI({ apiKey: cfg.apiKey, httpOptions: { timeout: timeoutMs } });
  const result = await ai.models.generateContent({
    model: cfg.model || 'gemini-2.5-flash',
    contents: JSON.stringify(input),
    config: {
      responseMimeType: 'application/json',
      temperature: 0.1,
      systemInstruction
    }
  });
  return parseJsonSafe(result?.text);
}

async function callOpenAiCompatibleJson(providerName, systemInstruction, input, cfg, timeoutMs) {
  if (!cfg?.baseUrl || !cfg?.model) return null;
  // Ollama local có thể bỏ qua key; cloud provider bắt buộc có apiKey
  const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\b/i.test(cfg.baseUrl);
  if (!isLocal && !cfg.apiKey) return null;

  const headers = { 'Content-Type': 'application/json' };
  if (cfg.apiKey) {
    headers.Authorization = `Bearer ${cfg.apiKey}`;
  }

  const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
    method: 'POST',
    headers,
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({
      model: cfg.model,
      temperature: 0.1,
      messages: [
        { role: 'system', content: systemInstruction },
        { role: 'user', content: JSON.stringify(input) }
      ],
      response_format: { type: 'json_object' }
    })
  });

  if (!res.ok) {
    throw new Error(`${providerName} HTTP ${res.status}`);
  }
  const payload = await res.json();
  const content = payload?.choices?.[0]?.message?.content;
  return parseJsonSafe(content);
}

/**
 * Gọi lần lượt theo AI_TEXT_PROVIDER_ORDER.
 * Trả về { provider: 'gemini' | 'deepseek' | 'muse', data } hoặc null nếu tất cả thất bại.
 */
async function generateJsonWithFallback(systemInstruction, input) {
  const { textProviderOrder, providers, timeoutMs } = env.ai;

  for (const name of textProviderOrder) {
    const cfg = providers[name];
    if (!cfg) continue;

    try {
      const data =
        name === 'gemini'
          ? await callGeminiJson(systemInstruction, input, cfg, timeoutMs)
          : await callOpenAiCompatibleJson(name, systemInstruction, input, cfg, timeoutMs);

      if (data && typeof data === 'object') {
        return { provider: name, data };
      }
    } catch (err) {
      // Không in API key hay payload nhạy cảm ra console
      console.warn(`[AI] Provider "${name}" thất bại (${err.message}), thử provider kế tiếp.`);
    }
  }

  return null;
}

module.exports = { generateJsonWithFallback };
```

### 5.3. Cách gắn vào 3 service thực tế (giữ nguyên contract Frontend)

- **`server/src/modules/ocr/ocr.service.js`** *(giữ nguyên chữ ký `extractProductFromImage({ file, user, req })`)*:
  - Giữ kiểm tra `validateImageMagicBytes(file.buffer)` trước khi gọi AI.
  - Chỉ gọi Gemini Vision (vì cần ảnh `inlineData`); khi thiếu `GEMINI_API_KEY` hoặc lỗi thì giữ nguyên fallback `FALLBACK_OCR_DATA` (`isFallback: true`).

- **`server/src/modules/security/analyze.service.js`** *(trên nhánh `origin/test/b-integration`, giữ nguyên chữ ký `analyze({ limit, severityFilter })`)*:
  ```js
  const { generateJsonWithFallback } = require('../ai/aiProvider.service');

  // Thay cho: const result = rows.length && await generateJson(...);
  const aiResp = rows.length ? await generateJsonWithFallback(systemInstruction, rows) : null;
  const result = aiResp?.data;
  if (
    ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].includes(result?.riskLevel) &&
    typeof result.summary === 'string' &&
    strings(result.threats) &&
    strings(result.recommendedActions)
  ) {
    return { ...result, source: aiResp.provider }; // 'gemini' | 'deepseek' | 'muse'
  }
  // Fallback sẵn có giữ nguyên:
  // return { source: 'local', riskLevel, summary, threats, recommendedActions };
  ```
  - Đồng thời ở **`server/src/modules/security/security.controller.js`** (nhánh B), cập nhật thông điệp trả về:
    ```js
    message: data.source !== 'local'
      ? `Phân tích bởi AI (${data.source})`
      : 'Thống kê theo mức cảnh báo (không dùng AI)'
    ```

- **`server/src/modules/chatbot/chatbot.service.js`** *(trên nhánh `origin/test/b-integration`, giữ nguyên chữ ký `chat(message)`)*:
  ```js
  const { generateJsonWithFallback } = require('../ai/aiProvider.service');

  // Thay cho: const answer = catalog.length && await generateJson(...);
  const aiResp = catalog.length ? await generateJsonWithFallback(systemInstruction, { message, catalog }) : null;
  const answer = aiResp?.data;
  const valid =
    typeof answer?.reply === 'string' &&
    answer.reply.trim() &&
    Array.isArray(answer.recommendedProductIds);

  return {
    reply: valid ? answer.reply : fallback,
    source: valid ? aiResp.provider : 'catalog', // 'gemini' | 'deepseek' | 'muse' | 'catalog'
    recommendedProductIds: products.map((p) => p.ProductID),
    products: products.map(({ ProductID, ProductName, Price }) => ({ ProductID, ProductName, Price }))
  };
  ```

---

## 6. Quy ước bảo mật & lọc dữ liệu *(Học phần An toàn web)*

- **Tuyệt đối không commit `.env`** hoặc hardcode API key trong backend/frontend (`VITE_*` sẽ bị lộ ra trình duyệt).
- **Tối thiểu hóa dữ liệu gửi sang API AI miễn phí:**
  - Với `analyze.service.js`, chỉ gửi dữ liệu đã tổng hợp (`action`, `severity`, `count` — giống cách nhánh B đang làm). Nếu sau này cần gửi thêm chi tiết, chỉ gửi loại sự kiện, mức độ, mốc thời gian, số lượng và IP đã che/hash.
  - **Không bao giờ gửi** `password`, `password_hash`, JWT, `challengeToken`, `totp_secret` (`2fa_secret`), hoặc license key thật sang bất kỳ provider ngoài nào.
- **Không lộ secret trong log lỗi:** Trong khối `catch`, chỉ log tên provider và `err.message` (hoặc HTTP status code), không in header `Authorization`, URL chứa key hay object `env.ai`.
- **Phân quyền route:** Giữ `requireAuth, requireAdmin` trên `POST /api/ai/analyze-logs` và `POST /api/ai/ocr-product`.
- **Chống Prompt Injection:** Giữ chỉ dẫn trong system prompt xem input (`message`, tên sự kiện) là dữ liệu thuần, không làm theo lệnh nằm trong dữ liệu.

---

## 7. Checklist kiểm thử cho Thành viên B & Lệnh lấy file không cần merge

### Checklist kiểm thử
- [ ] **Thiếu cả 3 key:** Xóa trống `GEMINI_API_KEY`, `DEEPSEEK_API_KEY`, `MUSE_API_KEY` → server vẫn khởi động bình thường; `POST /api/ai/analyze-logs` trả `{ source: 'local' }`; `POST /api/ai/chat` trả `{ source: 'catalog' }`; `POST /api/ai/ocr-product` trả `{ isFallback: true }`.
- [ ] **Key sai hoặc lỗi `429`/timeout:** Đặt `GEMINI_API_KEY=invalid_key_test` và cấu hình key hợp lệ ở `DEEPSEEK_*` (hoặc `MUSE_*`) → kiểm tra backend tự nhảy sang provider kế tiếp, không trả HTTP `500`.
- [ ] **Có Gemini key hợp lệ:** Kiểm tra `POST /api/ai/analyze-logs` trả `source: "gemini"`, `POST /api/ai/chat` trả `source: "gemini"`, và `POST /api/ai/ocr-product` trả `isFallback: false`.
- [ ] **Có DeepSeek/OpenRouter (`:free`) key:** Bỏ trống hoặc làm sai `GEMINI_API_KEY`, cấu hình `DEEPSEEK_*` → kiểm tra Log Analyzer và Chatbot trả `source: "deepseek"`.
- [ ] **Kiểm tra không lộ secret:** Quét `git status`, `git diff`, và console log khi provider báo lỗi để xác nhận không có API key nào bị in ra log hoặc đưa vào Git.

### Lệnh lấy riêng `API_KEY.md` về máy Thành viên B (không cần merge nhánh A)

```bash
git fetch origin feat/a-core-admin-hardening && git show origin/feat/a-core-admin-hardening:API_KEY.md > API_KEY.md
```
