import { GoogleGenAI, ThinkingLevel } from '@google/genai';

const AUDIO_TRANSCRIPTION_MODEL = 'gemini-4-hydrogen';
const TRANSCRIPTION_TIMEOUT_MS = 18_000;
const MAX_TRANSCRIPTION_CHARS = 4000;

function resolveGeminiApiKey(): string | null {
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key || key === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return key;
}

export async function transcribeAudioBuffer(buffer: Buffer, mimeType: string): Promise<string | null> {
  const apiKey = resolveGeminiApiKey();
  if (!apiKey || !Buffer.isBuffer(buffer) || buffer.length < 16) {
    return null;
  }

  const normalizedMime = String(mimeType || 'audio/webm').split(';', 1)[0].trim().toLowerCase() || 'audio/webm';
  const abortController = new AbortController();
  const timeout = setTimeout(() => abortController.abort(), TRANSCRIPTION_TIMEOUT_MS);

  try {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });

    const response = await ai.models.generateContent({
      model: AUDIO_TRANSCRIPTION_MODEL,
      contents: [
        {
          role: 'user',
          parts: [
            {
              text: [
                'Transcreva literalmente o áudio de comunicação industrial/fábrica a seguir em português do Brasil (ou no idioma falado no áudio).',
                'Preserve números de ordens, códigos e valores citados com fidelidade.',
                'Retorne APENAS a transcrição limpa, sem introdução, sem comentários e sem formatação markdown.',
              ].join(' '),
            },
            {
              inlineData: {
                data: buffer.toString('base64'),
                mimeType: normalizedMime,
              },
            },
          ],
        },
      ],
      config: {
        temperature: 0.1,
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        abortSignal: abortController.signal,
      },
    });

    const text = response.text?.trim();
    if (!text) return null;
    return text.slice(0, MAX_TRANSCRIPTION_CHARS);
  } catch (error: any) {
    // Log only non-sensitive operational status (never log transcript or factory codes)
    console.warn('[AudioTranscription] Falha ao transcrever áudio com Gemini:', error?.name || error?.message || 'Erro desconhecido');
    return null;
  } finally {
    clearTimeout(timeout);
  }
}
