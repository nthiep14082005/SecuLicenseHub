const { GoogleGenAI } = require('@google/genai');
const env = require('../../config/env');

const PLACEHOLDER_API_KEYS = new Set([
  'your_gemini_api_key_here',
  'dien_gemini_api_key_cua_nhom_vao_day',
  'your_openrouter_or_deepseek_api_key_here',
  'your_openai_compatible_api_key_here'
]);

let customGeminiClientFactory = null;

function normalizeApiKey(rawValue) {
  const trimmed = String(rawValue || '').trim();
  if (!trimmed || PLACEHOLDER_API_KEYS.has(trimmed.toLowerCase())) {
    return '';
  }
  return trimmed;
}

function sanitizeAiErrorMessage(err, secrets = []) {
  let msg = String(err?.message || err || 'Unknown AI provider error');
  for (const secret of secrets) {
    if (secret && typeof secret === 'string' && secret.length >= 4) {
      msg = msg.split(secret).join('[REDACTED]');
    }
  }
  return msg
    .replace(/([?&]key=)[^&\s"']+/gi, '$1[REDACTED]')
    .replace(/(Bearer\s+)[^\s"']+/gi, '$1[REDACTED]');
}

function parseJsonSafe(rawText) {
  if (!rawText || typeof rawText !== 'string') return null;
  const withoutThink = rawText.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const cleaned = withoutThink
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  if (!cleaned) return null;
  return JSON.parse(cleaned);
}

/**
 * Đọc cấu hình AI runtime (ưu tiên process.env khi override trong test, fallback sang env.ai).
 */
function getAiRuntimeConfig() {
  const rawTimeout =
    process.env.AI_REQUEST_TIMEOUT_MS !== undefined
      ? Number(process.env.AI_REQUEST_TIMEOUT_MS)
      : env.ai?.timeoutMs;
  const timeoutMs = Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : 10000;

  const rawOrder =
    process.env.AI_TEXT_PROVIDER_ORDER !== undefined
      ? process.env.AI_TEXT_PROVIDER_ORDER
      : (env.ai?.textProviderOrder || ['gemini', 'deepseek', 'muse']).join(',');
  const textProviderOrder = String(rawOrder || 'gemini,deepseek,muse')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  const geminiCfg = env.ai?.providers?.gemini || env.gemini || {};
  const deepseekCfg = env.ai?.providers?.deepseek || {};
  const museCfg = env.ai?.providers?.muse || {};

  return {
    timeoutMs,
    textProviderOrder: textProviderOrder.length ? textProviderOrder : ['gemini', 'deepseek', 'muse'],
    providers: {
      gemini: {
        apiKey: normalizeApiKey(
          process.env.GEMINI_API_KEY !== undefined ? process.env.GEMINI_API_KEY : geminiCfg.apiKey
        ),
        model: String(
          (process.env.GEMINI_MODEL !== undefined ? process.env.GEMINI_MODEL : geminiCfg.model) ||
            'gemini-3.5-flash-lite'
        ).trim()
      },
      deepseek: {
        apiKey: normalizeApiKey(
          process.env.DEEPSEEK_API_KEY !== undefined
            ? process.env.DEEPSEEK_API_KEY
            : deepseekCfg.apiKey
        ),
        baseUrl: String(
          (process.env.DEEPSEEK_BASE_URL !== undefined
            ? process.env.DEEPSEEK_BASE_URL
            : deepseekCfg.baseUrl) || 'https://openrouter.ai/api/v1'
        )
          .trim()
          .replace(/\/+$/, ''),
        model: String(
          (process.env.DEEPSEEK_MODEL !== undefined
            ? process.env.DEEPSEEK_MODEL
            : deepseekCfg.model) || 'deepseek/deepseek-chat-v3-0324:free'
        ).trim()
      },
      muse: {
        apiKey: normalizeApiKey(
          process.env.MUSE_API_KEY !== undefined ? process.env.MUSE_API_KEY : museCfg.apiKey
        ),
        baseUrl: String(
          process.env.MUSE_BASE_URL !== undefined ? process.env.MUSE_BASE_URL : museCfg.baseUrl || ''
        )
          .trim()
          .replace(/\/+$/, ''),
        model: String(
          process.env.MUSE_MODEL !== undefined ? process.env.MUSE_MODEL : museCfg.model || ''
        ).trim()
      }
    }
  };
}

function createGeminiClient(apiKey, timeoutMs) {
  if (typeof customGeminiClientFactory === 'function') {
    return customGeminiClientFactory({ apiKey, timeoutMs });
  }
  return new GoogleGenAI({ apiKey, httpOptions: { timeout: timeoutMs } });
}

async function callGeminiJson(systemInstruction, input, cfg, timeoutMs) {
  if (!cfg?.apiKey) return null;
  const ai = createGeminiClient(cfg.apiKey, timeoutMs);
  const result = await ai.models.generateContent({
    model: cfg.model || 'gemini-3.5-flash-lite',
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
  const { textProviderOrder, providers, timeoutMs } = getAiRuntimeConfig();

  for (const name of textProviderOrder) {
    const cfg = providers[name];
    if (!cfg) continue;

    try {
      const data =
        name === 'gemini'
          ? await callGeminiJson(systemInstruction, input, cfg, timeoutMs)
          : await callOpenAiCompatibleJson(name, systemInstruction, input, cfg, timeoutMs);

      if (data && typeof data === 'object' && !Array.isArray(data)) {
        return { provider: name, data };
      }
    } catch (err) {
      // Không in API key hay payload nhạy cảm ra console
      const safeMsg = sanitizeAiErrorMessage(err, [cfg.apiKey]);
      console.warn(`[AI] Provider "${name}" thất bại (${safeMsg}), thử provider kế tiếp.`);
    }
  }

  return null;
}

function __setGeminiClientFactoryForTests(factory) {
  customGeminiClientFactory = typeof factory === 'function' ? factory : null;
}

module.exports = {
  generateJsonWithFallback,
  getAiRuntimeConfig,
  normalizeApiKey,
  parseJsonSafe,
  sanitizeAiErrorMessage,
  createGeminiClient,
  __setGeminiClientFactoryForTests
};
