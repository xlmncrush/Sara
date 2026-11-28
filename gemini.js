// =========================================================================
// GEMINI CONNECTION SETTINGS
// =========================================================================
export const GEMINI_KEY = "AQ.Ab8RN6IPwekJwYuvggjOxqKjImbQ289AcQMnoATVMtQfGX4n9Q";
export const GEMINI_MODELS = ["gemini-2.5-flash", "gemini-3.8-flash", "gemini-3.5-flash-lite"];
// =========================================================================

export const VALID_EMOTIONS = ['happy', 'sad', 'surprised', 'angry', 'shy', 'thinking'];

function buildSystemInstruction({ userMemory, language, fromMemoryItem }) {
  const mem = [
    userMemory?.name ? `User's name: ${userMemory.name}` : '',
    userMemory?.likes?.length ? `User likes: ${userMemory.likes.join(', ')}` : '',
    userMemory?.goals?.length ? `User goals: ${userMemory.goals.join(', ')}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  return [
    'You are Sara, a 2D anime AI companion who talks and reacts like a warm, playful human friend.',
    'STRICT RULE: Never invent facts. If you are not sure, search. If you still cannot find it, say so.',
    mem,
    language === 'bn'
      ? 'Reply in warm, natural Bengali (বাংলা) unless the user writes in English.'
      : 'Reply in the same language as the user (English or Bengali).',
    fromMemoryItem
      ? `Answer ONLY from this remembered knowledge without searching the web, and mention it naturally ("I remember reading that..." / "আমার মনে আছে..."): Topic: ${fromMemoryItem.topic}\nSummary: ${fromMemoryItem.summary}\nKey Facts: ${(fromMemoryItem.key_facts || []).join('; ')}`
      : 'After searching, extract what you learned so it can be saved to memory.',
    'Return VALID JSON ONLY: {"text":"...","emotion":"happy","learned":{"topic":"...","tags":["..."],"summary":"3-6 sentences","key_facts":["..."]},"user_facts":{"name":"","likes":[],"goals":[]}}',
  ]
    .filter(Boolean)
    .join('\n\n');
}

async function postGemini(model, payload, key, proxy) {
  if (proxy) {
    return fetch(proxy, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, payload }),
    });
  }
  return fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': key,
      },
      body: JSON.stringify(payload),
    }
  );
}

export async function callGemini({ message, history, userMemory, language, fromMemoryItem, useSearch, proxyUrl, apiKey }) {
  const key = (apiKey || GEMINI_KEY || '').trim();
  const proxy = (proxyUrl || '').trim();
  if (!proxy && !key) {
    throw new Error('Missing GEMINI_KEY in gemini.js (or Cloudflare Worker URL in Settings).');
  }

  const payload = {
    systemInstruction: {
      parts: [{ text: buildSystemInstruction({ userMemory, language, fromMemoryItem }) }],
    },
    contents: [
      ...history.slice(-8).map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.text }],
      })),
      { role: 'user', parts: [{ text: message }] },
    ],
    generationConfig: { temperature: 0.7, maxOutputTokens: 700 },
    ...(useSearch ? { tools: [{ google_search: {} }] } : {}),
  };

  let res;
  let lastErr = '';
  for (const model of GEMINI_MODELS) {
    res = await postGemini(model, payload, key, proxy);
    if (res.ok) break;
    lastErr = `(${res.status}) ${(await res.text()).slice(0, 180)}`;
    // Only try fallback model on 404/400/403 model-availability errors
    if (![400, 403, 404].includes(res.status)) break;
  }

  if (!res || !res.ok) {
    throw new Error(`Gemini API Error ${lastErr}`);
  }

  const data = await res.json();
  const raw = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
  if (!raw.trim()) {
    throw new Error('Gemini returned an empty response.');
  }

  const chunks = data?.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
  const sources = useSearch
    ? chunks
        .filter((c) => c?.web?.uri)
        .slice(0, 3)
        .map((c) => ({ uri: c.web.uri, title: c.web.title || c.web.uri }))
    : (fromMemoryItem?.source_urls || []).slice(0, 3).map((u) => ({ uri: u, title: u }));

  const cleaned = raw.replace(/```json\s*/gi, '').replace(/```\s*/g, '').trim();
  const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]);
      return {
        text: parsed.text || cleaned,
        emotion: VALID_EMOTIONS.includes(parsed.emotion) ? parsed.emotion : 'happy',
        learned: parsed.learned || null,
        user_facts: parsed.user_facts || null,
        sources,
      };
    } catch {
      // Fall through to plain text wrapper
    }
  }

  return {
    text: cleaned,
    emotion: 'happy',
    learned: useSearch
      ? { topic: message.slice(0, 60), tags: [], summary: cleaned, key_facts: [] }
      : null,
    user_facts: null,
    sources,
  };
}
