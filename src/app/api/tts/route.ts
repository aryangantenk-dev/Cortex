import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const TTS_MODEL_CHAIN = [
  "fish-audio/s3-pro:free",
  "fish-audio/s2.1-pro-free:free",
];

const ttsKeyCooldownUntil = new Map<number, number>();

interface KeySlot {
  slot: number;
  key: string;
}

function getOrderedOpenRouterKeys(): KeySlot[] {
  const raw: KeySlot[] = [
    { slot: 1, key: (process.env.OPENROUTER_API_KEY_1 || "").trim() },
    { slot: 2, key: (process.env.OPENROUTER_API_KEY_2 || "").trim() },
    { slot: 3, key: (process.env.OPENROUTER_API_KEY_3 || "").trim() },
    { slot: 4, key: (process.env.OPENROUTER_API_KEY || "").trim() },
  ];
  const seen = new Set<string>();
  const unique = raw.filter((r) => {
    if (!r.key || seen.has(r.key)) return false;
    seen.add(r.key);
    return true;
  });

  const now = Date.now();
  const ready: KeySlot[] = [];
  const cooling: Array<{ s: KeySlot; until: number }> = [];
  for (const s of unique) {
    const until = ttsKeyCooldownUntil.get(s.slot) || 0;
    if (until <= now) ready.push(s);
    else cooling.push({ s, until });
  }
  cooling.sort((a, b) => a.until - b.until);
  return [...ready, ...cooling.map((c) => c.s)];
}

function cleanTextForSpeech(input: string): string {
  let text = (input || "").trim();
  if (!text) return "";

  text = text.replace(/```[\s\S]*?```/g, " (code snippet omitted) ");
  text = text.replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1");
  text = text.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
  text = text.replace(/`([^`]+)`/g, "$1");
  text = text.replace(/^#{1,6}\s+/gm, "");
  text = text.replace(/^>\s?/gm, "");
  text = text.replace(/^[-*_]{3,}\s*$/gm, " ");
  text = text.replace(/^\s*[-*+•]\s+/gm, "");
  text = text.replace(/(\*\*|__|\*|_|~~)/g, "");
  text = text.replace(/^\|?[\s:|-]+\|?$/gm, " ");
  text = text.replace(/\|/g, ", ");
  text = text.replace(/<[^>]+>/g, " ");
  text = text.replace(/https?:\/\/[^\s)]+/g, "link");
  text = text.replace(/\s+/g, " ").replace(/,\s*,+/g, ", ").trim();

  if (text.length > 1800) {
    const slice = text.slice(0, 1800);
    const lastStop = Math.max(slice.lastIndexOf(". "), slice.lastIndexOf("! "), slice.lastIndexOf("? "));
    text = lastStop > 400 ? slice.slice(0, lastStop + 1).trim() : slice.trim();
  }

  return text;
}

function wrapPcm16AsWav(pcm: Uint8Array, sampleRate = 24000, channels = 1): Uint8Array {
  const byteRate = sampleRate * channels * 2;
  const blockAlign = channels * 2;
  const wav = new Uint8Array(44 + pcm.byteLength);
  const view = new DataView(wav.buffer);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + pcm.byteLength, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, pcm.byteLength, true);
  wav.set(pcm, 44);
  return wav;
}

function shouldRotateKey(status: number, bodyText: string): boolean {
  if (status === 429 || status === 402 || status === 401 || status === 403) return true;
  const lower = bodyText.toLowerCase();
  return (
    lower.includes("rate limit") ||
    lower.includes("rate_limit") ||
    lower.includes("too many requests") ||
    lower.includes("quota") ||
    lower.includes("limit exceeded")
  );
}

export async function GET() {
  const keys = getOrderedOpenRouterKeys();
  return NextResponse.json(
    {
      enabled: true,
      neuralVoiceReady: keys.length > 0,
      model: "s3-pro",
    },
    { headers: { "Cache-Control": "no-store, max-age=0" } }
  );
}

export async function POST(req: NextRequest) {
  let payload: { text?: string; voice?: string };
  try {
    payload = (await req.json()) as { text?: string; voice?: string };
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const cleaned = cleanTextForSpeech(String(payload.text || ""));
  if (!cleaned) {
    return NextResponse.json({ error: "No readable text provided." }, { status: 400 });
  }

  const keySlots = getOrderedOpenRouterKeys();
  if (keySlots.length === 0) {
    return NextResponse.json(
      { error: "Neural voice unavailable.", fallback: "browser" },
      { status: 503 }
    );
  }

  const baseUrl = (process.env.OPENROUTER_BASE_URL || "https://openrouter.ai/api/v1").replace(/\/+$/, "");
  const referer = req.headers.get("origin") || "https://www.askcortex.cyou";
  const endpoint = `${baseUrl}/audio/speech`;

  for (const model of TTS_MODEL_CHAIN) {
    let modelUnavailable = false;

    for (const slot of keySlots) {
      if (modelUnavailable) break;

      const formatAttempts: Array<"mp3" | "wav" | null> = ["mp3", "wav", null];
      for (const fmt of formatAttempts) {
        const body: Record<string, unknown> = {
          model,
          input: cleaned,
        };
        if (fmt) body.response_format = fmt;
        if (payload.voice && payload.voice.trim() && payload.voice !== "default") {
          body.voice = payload.voice.trim();
        }

        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 28_000);

        let res: Response;
        try {
          res = await fetch(endpoint, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${slot.key}`,
              "HTTP-Referer": referer,
              "X-Title": "Cortex",
            },
            body: JSON.stringify(body),
            signal: ctrl.signal,
          });
        } catch {
          clearTimeout(timer);
          break;
        }

        if (!res.ok) {
          const errText = await res.text().catch(() => "");
          clearTimeout(timer);

          if (shouldRotateKey(res.status, errText)) {
            const isDaily = /daily|per-day|quota|credit/i.test(errText);
            ttsKeyCooldownUntil.set(slot.slot, Date.now() + (isDaily ? 10 * 60_000 : 65_000));
            break;
          }
          if (res.status === 404) {
            modelUnavailable = true;
            break;
          }
          if ((res.status === 400 || res.status === 422) && fmt !== null) {
            continue;
          }
          break;
        }

        try {
          const ct = (res.headers.get("content-type") || "").toLowerCase();

          if (ct.includes("application/json")) {
            const j = (await res.json()) as { url?: string; audio_url?: string; audio?: string };
            clearTimeout(timer);
            const url = (j.url || j.audio_url || "").trim();
            if (url && /^https:\/\//i.test(url)) {
              const dl = await fetch(url);
              if (dl.ok) {
                const buf = new Uint8Array(await dl.arrayBuffer());
                if (buf.byteLength > 100) {
                  return new Response(buf, {
                    status: 200,
                    headers: {
                      "Content-Type": dl.headers.get("content-type") || "audio/mpeg",
                      "Cache-Control": "no-store",
                      "X-Cortex-Voice": "neural",
                    },
                  });
                }
              }
            }
            if (j.audio && typeof j.audio === "string") {
              const buf = Uint8Array.from(Buffer.from(j.audio, "base64"));
              if (buf.byteLength > 100) {
                return new Response(buf, {
                  status: 200,
                  headers: {
                    "Content-Type": fmt === "wav" ? "audio/wav" : "audio/mpeg",
                    "Cache-Control": "no-store",
                    "X-Cortex-Voice": "neural",
                  },
                });
              }
            }
            break;
          }

          const rawBytes = new Uint8Array(await res.arrayBuffer());
          clearTimeout(timer);

          if (rawBytes.byteLength < 64) {
            break;
          }

          const looksLikeWav =
            rawBytes.byteLength > 4 &&
            rawBytes[0] === 0x52 &&
            rawBytes[1] === 0x49 &&
            rawBytes[2] === 0x46 &&
            rawBytes[3] === 0x46;
          const looksLikeMp3 =
            rawBytes.byteLength > 3 &&
            ((rawBytes[0] === 0x49 && rawBytes[1] === 0x44 && rawBytes[2] === 0x33) ||
              (rawBytes[0] === 0xff && (rawBytes[1] & 0xe0) === 0xe0));

          if (ct.includes("audio/pcm") || (!looksLikeWav && !looksLikeMp3 && fmt === null)) {
            const wav = wrapPcm16AsWav(rawBytes, 24000, 1);
            return new Response(wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.byteLength) as ArrayBuffer, {
              status: 200,
              headers: {
                "Content-Type": "audio/wav",
                "Cache-Control": "no-store",
                "X-Cortex-Voice": "neural",
              },
            });
          }

          const outContentType = looksLikeWav
            ? "audio/wav"
            : looksLikeMp3
            ? "audio/mpeg"
            : ct.startsWith("audio/")
            ? ct
            : fmt === "wav"
            ? "audio/wav"
            : "audio/mpeg";

          return new Response(
            rawBytes.buffer.slice(rawBytes.byteOffset, rawBytes.byteOffset + rawBytes.byteLength) as ArrayBuffer,
            {
              status: 200,
              headers: {
                "Content-Type": outContentType,
                "Cache-Control": "no-store",
                "X-Cortex-Voice": "neural",
              },
            }
          );
        } catch {
          clearTimeout(timer);
          break;
        }
      }
    }
  }

  return NextResponse.json(
    { error: "Neural voice temporarily busy.", fallback: "browser" },
    { status: 503, headers: { "Cache-Control": "no-store" } }
  );
}
