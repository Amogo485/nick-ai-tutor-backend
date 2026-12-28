/**
 * SMART TEACHER AND STUDENT ASSISTANCE
 * Hybrid AI Provider Engine (aiProviderService.js)
 *
 * Priority order:
 *   1. Google Gemini (primary, lowest cost — GEMINI_API_KEY)
 *   2. OpenAI (optional backup — OPENAI_API_KEY)
 *   3. Anthropic Claude (optional backup — ANTHROPIC_API_KEY)
 *   4. Structured diagnostic error / offline fallback signal
 *
 * Never exposes API keys in responses or logs.
 * Never retries 400 / 401 / 403 authentication or invalid-request errors.
 */

const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);
const NON_RETRYABLE_STATUS = new Set([400, 401, 403]);

export function getConfiguredProviders() {
  const providers = [];
  if (process.env.GEMINI_API_KEY) providers.push('gemini');
  if (process.env.OPENAI_API_KEY) providers.push('openai');
  if (process.env.ANTHROPIC_API_KEY) providers.push('anthropic');
  return providers;
}

async function fetchWithTimeout(url, options, timeoutMs = 20000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function callOpenAI(prompt, timeoutMs = 20000) {
  const key = process.env.OPENAI_API_KEY;
  if (!key) return { ok: false, skipped: true, provider: 'openai', reason: 'OPENAI_API_KEY not configured' };

  const model = process.env.OPENAI_MODEL || 'gpt-4o-mini';
  const res = await fetchWithTimeout(
    'https://api.openai.com/v1/chat/completions',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`
      },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: prompt }],
        temperature: 0.4
      })
    },
    timeoutMs
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return {
      ok: false,
      provider: 'openai',
      model,
      status: res.status,
      retryable: RETRYABLE_STATUS.has(res.status),
      reason: data?.error?.message || `HTTP ${res.status}`
    };
  }
  const text = data?.choices?.[0]?.message?.content;
  if (!text) {
    return { ok: false, provider: 'openai', model, status: 502, retryable: false, reason: 'Empty response from OpenAI' };
  }
  return { ok: true, provider: 'openai', model, text };
}

export async function callAnthropic(prompt, timeoutMs = 20000) {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return { ok: false, skipped: true, provider: 'anthropic', reason: 'ANTHROPIC_API_KEY not configured' };

  const model = process.env.ANTHROPIC_MODEL || 'claude-3-5-haiku-latest';
  const res = await fetchWithTimeout(
    'https://api.anthropic.com/v1/messages',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': key,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify({
        model,
        max_tokens: 1800,
        messages: [{ role: 'user', content: prompt }]
      })
    },
    timeoutMs
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return {
      ok: false,
      provider: 'anthropic',
      model,
      status: res.status,
      retryable: RETRYABLE_STATUS.has(res.status),
      reason: data?.error?.message || `HTTP ${res.status}`
    };
  }
  const text = data?.content?.[0]?.text;
  if (!text) {
    return { ok: false, provider: 'anthropic', model, status: 502, retryable: false, reason: 'Empty response from Anthropic' };
  }
  return { ok: true, provider: 'anthropic', model, text };
}

/**
 * Run a prompt through Gemini first (via caller-supplied geminiRunner),
 * then optional OpenAI / Anthropic backups if configured.
 * Returns structured diagnostics on failure (never leaks secrets).
 */
export async function generateWithHybridAI({ prompt, geminiRunner, timeoutMs = 20000 }) {
  const diagnostics = [];

  // 1. Primary: Google Gemini
  if (process.env.GEMINI_API_KEY && typeof geminiRunner === 'function') {
    try {
      const g = await geminiRunner(prompt, timeoutMs);
      if (g && g.ok && g.text) {
        return { ok: true, source: 'live_ai', provider: 'gemini', model: g.model, text: g.text, diagnostics };
      }
      diagnostics.push({
        provider: 'gemini',
        model: g?.model || 'configured',
        status: g?.status || 503,
        reason: g?.reason || 'Unavailable'
      });
    } catch (err) {
      const status = Number(err?.status || err?.response?.status || 503);
      diagnostics.push({
        provider: 'gemini',
        status,
        reason: NON_RETRYABLE_STATUS.has(status)
          ? `Auth/request error (HTTP ${status}) — check GEMINI_API_KEY or model name`
          : (err?.message || 'Gemini call failed')
      });
    }
  } else {
    diagnostics.push({ provider: 'gemini', status: 0, reason: 'GEMINI_API_KEY not configured' });
  }

  // 2. Optional backup: OpenAI
  if (process.env.OPENAI_API_KEY) {
    const o = await callOpenAI(prompt, timeoutMs).catch((e) => ({
      ok: false,
      provider: 'openai',
      status: 503,
      reason: e?.message || 'OpenAI error'
    }));
    if (o.ok) {
      return { ok: true, source: 'live_ai', provider: 'openai', model: o.model, text: o.text, diagnostics };
    }
    diagnostics.push({ provider: 'openai', model: o.model, status: o.status, reason: o.reason });
  }

  // 3. Optional backup: Anthropic Claude
  if (process.env.ANTHROPIC_API_KEY) {
    const a = await callAnthropic(prompt, timeoutMs).catch((e) => ({
      ok: false,
      provider: 'anthropic',
      status: 503,
      reason: e?.message || 'Anthropic error'
    }));
    if (a.ok) {
      return { ok: true, source: 'live_ai', provider: 'anthropic', model: a.model, text: a.text, diagnostics };
    }
    diagnostics.push({ provider: 'anthropic', model: a.model, status: a.status, reason: a.reason });
  }

  return {
    ok: false,
    source: 'offline_fallback_needed',
    label: 'Live AI providers unavailable — offline reference material only (NOT generated by live AI)',
    diagnostics
  };
}
