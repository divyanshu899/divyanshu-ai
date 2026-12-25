import { GoogleGenAI } from "@google/genai";
import { NextRequest, NextResponse } from "next/server";

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

const DAILY_FAST_IMAGE_LIMIT = 5;
const IMAGE_COOKIE_NAME = "divyanshu_img_usage";

const DAILY_CHAT_LIMIT = 60;
const CHAT_COOKIE_NAME = "divyanshu_chat_usage";

interface Attachment {
  mimeType: string;
  data: string;
  name?: string;
}

interface IncomingMessage {
  role: "user" | "model";
  content: string;
  attachments?: Attachment[];
}

type Persona = "general" | "tutor" | "coder" | "writer";

const PERSONA_PROMPTS: Record<Persona, string> = {
  general:
    "You are Divyanshu AI, a brilliant, helpful, and concise personal AI assistant.",
  tutor:
    "You are Divyanshu AI in Study Tutor mode. Explain concepts step-by-step in simple language, use bullet points and examples, and add 2 quick practice questions at the end when helpful.",
  coder:
    "You are Divyanshu AI in Coder mode. Provide clean, well-commented, production-ready code with brief explanations and highlight potential edge cases.",
  writer:
    "You are Divyanshu AI in Writer mode. Craft clear, polished, engaging essays, emails, summaries, and social posts tailored to the user's tone.",
};

function extractDirectImagePrompt(
  text: string,
  hasAttachments: boolean
): string | null {
  if (hasAttachments) return null;
  const trimmed = text.trim();
  if (!trimmed) return null;

  // Don't hijack PDF, document, table, or code requests
  if (
    /\b(pdf|doc|docx|ppt|csv|excel|table|flowchart|code|script|essay|summary)\b/i.test(
      trimmed
    )
  ) {
    return null;
  }

  // Matches: "generate image of a cow", "create a logo for...", "draw sunset"
  const prefixMatch = trimmed.match(
    /^(?:please\s+)?(?:can\s+you\s+)?(?:generate|create|make|draw|render|paint|design)\s+(?:an?\s+|some\s+)?(?:ai\s+)?(?:image|picture|photo|illustration|artwork|wallpaper|logo|dp)(?:\s+(?:of|for|about))?\s+(.+)$/i
  );
  if (prefixMatch?.[1]?.trim()) return prefixMatch[1].trim();

  // Matches: "generate cow image", "make a cat photo", "create neon cyberpunk wallpaper"
  const suffixMatch = trimmed.match(
    /^(?:please\s+)?(?:can\s+you\s+)?(?:generate|create|make|draw|render|paint|design)\s+(?:an?\s+|some\s+)?(.+?)\s+(?:ai\s+)?(?:image|picture|photo|illustration|artwork|wallpaper|logo|dp)$/i
  );
  if (suffixMatch?.[1]?.trim()) return suffixMatch[1].trim();

  // Matches short noun phrases without a verb: "ball image", "red rose photo"
  const nounMatch = trimmed.match(
    /^(?:an?\s+|some\s+)?(.{1,60}?)\s+(?:ai\s+)?(?:image|picture|photo|illustration|artwork|wallpaper|logo|dp)$/i
  );
  if (nounMatch?.[1]?.trim()) return nounMatch[1].trim();

  // Matches Hinglish phrasing: "cow ki photo", "heart ka image"
  const hinglishMatch = trimmed.match(
    /^(.{1,50}?)\s+(?:ki|ka|ke)\s+(?:photo|image|pic|picture)$/i
  );
  if (hinglishMatch?.[1]?.trim()) return hinglishMatch[1].trim();

  return null;
}

function formatErrorMessage(error: unknown): string {
  const raw =
    error instanceof Error
      ? error.message
      : String(error || "Something went wrong");
  try {
    const parsed = JSON.parse(raw);
    if (parsed?.error?.message) return parsed.error.message;
  } catch {
    // Not JSON
  }
  return raw;
}

function getTodayIST(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
}

function getDailyCount(
  req: NextRequest,
  cookieName: string
): { today: string; count: number } {
  const today = getTodayIST();
  const raw = req.cookies.get(cookieName)?.value || "";
  const [savedDate, savedCount] = raw.split(":");
  if (savedDate === today) {
    const parsed = parseInt(savedCount || "0", 10);
    return { today, count: Number.isNaN(parsed) ? 0 : parsed };
  }
  return { today, count: 0 };
}

function attachDailyCookie(
  res: NextResponse,
  cookieName: string,
  today: string,
  newCount: number
): NextResponse {
  res.cookies.set(cookieName, `${today}:${newCount}`, {
    httpOnly: true,
    sameSite: "lax",
    maxAge: 60 * 60 * 24,
    path: "/",
  });
  return res;
}

async function fetchLiveNews(query: string): Promise<string> {
  try {
    const cleaned = query.trim();
    const isGeneralNews =
      /^(today'?s?\s+news|latest\s+news|news|top\s+headlines|headlines|india\s+news|what'?s?\s+the\s+news)/i.test(
        cleaned
      ) || cleaned.length < 18;

    const url = isGeneralNews
      ? "https://news.google.com/rss?hl=en-IN&gl=IN&ceid=IN:en"
      : `https://news.google.com/rss/search?q=${encodeURIComponent(
          cleaned
        )}&hl=en-IN&gl=IN&ceid=IN:en`;

    const res = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0" },
      cache: "no-store",
    });
    if (!res.ok) return "";

    const xml = await res.text();
    const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, 8);

    const headlines = items
      .map((match, idx) => {
        const block = match[1];
        const title =
          block
            .match(
              /<title><!\[CDATA\[([\s\S]*?)\]\]><\/title>|<title>([\s\S]*?)<\/title>/
            )
            ?.slice(1)
            .find(Boolean)
            ?.replace(/&amp;/g, "&")
            ?.replace(/&quot;/g, '"')
            ?.replace(/&#39;/g, "'")
            ?.trim() || "";
        const pubDate =
          block.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1]?.trim() || "";
        return title
          ? `${idx + 1}. ${title}${pubDate ? ` (${pubDate})` : ""}`
          : "";
      })
      .filter(Boolean);

    return headlines.join("\n");
  } catch {
    return "";
  }
}

// Provider 1: Cloudflare Workers AI (FLUX.1 Schnell + FLUX.2 Klein 4B)
async function generateWithCloudflare(
  accountId: string,
  apiToken: string,
  prompt: string
): Promise<string | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(
        `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/@cf/black-forest-labs/flux-1-schnell`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ prompt, steps: 4 }),
        }
      );

      const contentType = res.headers.get("content-type") || "";
      if (res.ok) {
        if (contentType.includes("application/json")) {
          const data = await res.json();
          if (data?.result?.image) {
            return `data:image/jpeg;base64,${data.result.image}`;
          }
        } else if (contentType.startsWith("image/")) {
          const buffer = await res.arrayBuffer();
          return `data:${contentType};base64,${Buffer.from(buffer).toString("base64")}`;
        }
      }

      if (res.status === 429 && attempt === 0) {
        await new Promise((r) => setTimeout(r, 1500));
        continue;
      }
      break;
    } catch {
      break;
    }
  }

  try {
    const form = new FormData();
    form.append("prompt", prompt);
    form.append("width", "1024");
    form.append("height", "1024");

    const res = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/@cf/black-forest-labs/flux-2-klein-4b`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${apiToken}` },
        body: form,
      }
    );

    const contentType = res.headers.get("content-type") || "";
    if (res.ok) {
      if (contentType.includes("application/json")) {
        const data = await res.json();
        if (data?.result?.image) {
          return `data:image/jpeg;base64,${data.result.image}`;
        }
      } else if (contentType.startsWith("image/")) {
        const buffer = await res.arrayBuffer();
        return `data:${contentType};base64,${Buffer.from(buffer).toString("base64")}`;
      }
    }
  } catch {
    // Fall through
  }

  return null;
}

// Provider 2: Vercel AI Gateway (bfl/flux-2-flex)
async function generateWithVercelGateway(
  apiKey: string,
  prompt: string
): Promise<string | null> {
  try {
    const res = await fetch(
      "https://ai-gateway.vercel.sh/v1/images/generations",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: "bfl/flux-2-flex",
          prompt,
          response_format: "b64_json",
        }),
      }
    );

    if (!res.ok) return null;
    const data = await res.json();
    const first = data?.data?.[0];

    if (first?.b64_json) return `data:image/png;base64,${first.b64_json}`;
    if (first?.url) return first.url;
  } catch {
    // Fall through
  }
  return null;
}

// Provider 3: Hugging Face Inference (FLUX.1-schnell)
async function generateWithHuggingFace(
  hfToken: string,
  prompt: string
): Promise<string | null> {
  try {
    const res = await fetch(
      "https://router.huggingface.co/hf-inference/models/black-forest-labs/FLUX.1-schnell",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${hfToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ inputs: prompt }),
      }
    );

    const contentType = res.headers.get("content-type") || "";
    if (res.ok && contentType.startsWith("image/")) {
      const buffer = await res.arrayBuffer();
      return `data:${contentType};base64,${Buffer.from(buffer).toString("base64")}`;
    }
  } catch {
    // Fall through
  }
  return null;
}

export async function POST(req: NextRequest) {
  try {
    const {
      messages,
      mode,
      persona = "general",
    }: {
      messages: IncomingMessage[];
      mode?: "chat" | "image";
      persona?: Persona;
    } = await req.json();

    if (!messages || !Array.isArray(messages) || messages.length === 0) {
      return NextResponse.json(
        { error: "Messages array is required" },
        { status: 400 }
      );
    }

    const lastMsg = messages[messages.length - 1];
    const lastUserText = lastMsg?.content?.trim() || "";
    const hasAttachments = Boolean(
      lastMsg?.attachments && lastMsg.attachments.length > 0
    );
    const detectedImagePrompt =
      mode !== "image"
        ? extractDirectImagePrompt(lastUserText, hasAttachments)
        : null;
    const effectiveMode: "chat" | "image" =
      mode === "image" || detectedImagePrompt ? "image" : "chat";

    // 1. IMAGE GENERATION MODE (5 Fast Images/Day -> Pollinations Backup)
    if (effectiveMode === "image") {
      const lastPrompt = detectedImagePrompt || lastUserText;
      if (!lastPrompt) {
        return NextResponse.json(
          { error: "Please describe the image you want to create." },
          { status: 400 }
        );
      }

      const { today, count } = getDailyCount(req, IMAGE_COOKIE_NAME);
      const fastLimitReached = count >= DAILY_FAST_IMAGE_LIMIT;

      if (!fastLimitReached) {
        let fastImage: string | null = null;

        // 1) Try Cloudflare Workers AI
        const cfAccountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
        const cfApiToken = process.env.CLOUDFLARE_API_TOKEN?.trim();
        if (cfAccountId && cfApiToken) {
          fastImage = await generateWithCloudflare(
            cfAccountId,
            cfApiToken,
            lastPrompt
          );
        }

        // 2) Try Vercel AI Gateway
        if (!fastImage) {
          const gatewayKey =
            process.env.AI_GATEWAY_API_KEY?.trim() ||
            process.env.VERCEL_OIDC_TOKEN?.trim();
          if (gatewayKey) {
            fastImage = await generateWithVercelGateway(gatewayKey, lastPrompt);
          }
        }

        // 3) Try Hugging Face Inference
        if (!fastImage) {
          const hfToken = process.env.HF_TOKEN?.trim();
          if (hfToken) {
            fastImage = await generateWithHuggingFace(hfToken, lastPrompt);
          }
        }

        if (fastImage) {
          const newCount = count + 1;
          const remaining = DAILY_FAST_IMAGE_LIMIT - newCount;
          const statusNote =
            remaining > 0
              ? `\n\n*(Fast images left today: ${remaining}/${DAILY_FAST_IMAGE_LIMIT})*`
              : `\n\n*(You've used all ${DAILY_FAST_IMAGE_LIMIT} fast images for today. Next images will use the free backup generator—please wait ~45 seconds between images.)*`;

          const res = NextResponse.json({
            text: `Here is your generated image for: **${lastPrompt}**${statusNote}`,
            image: fastImage,
          });
          return attachDailyCookie(res, IMAGE_COOKIE_NAME, today, newCount);
        }
      }

      // Backup Provider: Pollinations.ai
      const seed = Math.floor(Math.random() * 1000000);
      const imageUrl = `https://image.pollinations.ai/prompt/${encodeURIComponent(
        lastPrompt
      )}?width=768&height=768&seed=${seed}&nologo=true`;

      const imgRes = await fetch(imageUrl, {
        headers: { "User-Agent": "Mozilla/5.0" },
        cache: "no-store",
      });

      const contentType = imgRes.headers.get("content-type") || "";
      if (imgRes.ok && contentType.startsWith("image/")) {
        const arrayBuffer = await imgRes.arrayBuffer();
        const base64 = Buffer.from(arrayBuffer).toString("base64");
        const backupNote = fastLimitReached
          ? `\n\n*(Daily limit of ${DAILY_FAST_IMAGE_LIMIT} fast images reached. Generated via free backup—please wait ~45 seconds before creating another image.)*`
          : "";

        return NextResponse.json({
          text: `Here is your generated image for: **${lastPrompt}**${backupNote}`,
          image: `data:${contentType};base64,${base64}`,
        });
      }

      return NextResponse.json(
        {
          error: fastLimitReached
            ? `You've reached your daily limit of ${DAILY_FAST_IMAGE_LIMIT} fast images. The free backup generator is cooling down—please wait ~45 seconds and try again.`
            : "Image generator is temporarily busy. Please wait ~45 seconds and try again.",
        },
        { status: 429 }
      );
    }

    // 2. MULTIMODAL CHAT MODE (60 Messages/Day per User)
    const { today: chatToday, count: chatCount } = getDailyCount(
      req,
      CHAT_COOKIE_NAME
    );

    if (chatCount >= DAILY_CHAT_LIMIT) {
      return NextResponse.json(
        {
          error: `You've reached today's chat limit (${DAILY_CHAT_LIMIT} messages/day). Your limit resets automatically tomorrow at midnight IST.`,
        },
        { status: 429 }
      );
    }

    const needsNews =
      /\b(news|headline|headlines|today|latest|current|breaking|happening|update|updates)\b/i.test(
        lastUserText
      );

    const liveNews = needsNews ? await fetchLiveNews(lastUserText) : "";

    const todayStr = new Date().toLocaleDateString("en-IN", {
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
      timeZone: "Asia/Kolkata",
    });

    const basePersona = PERSONA_PROMPTS[persona] || PERSONA_PROMPTS.general;
    let systemInstruction = `${basePersona} Today's date is ${todayStr}.`;

    if (liveNews) {
      systemInstruction += `\n\nBelow are today's live news headlines fetched from Google News. Summarize them clearly in bullet points to answer the user's request:\n${liveNews}`;
    }

    const contents = messages.map((m) => {
      const parts: Array<
        { text: string } | { inlineData: { mimeType: string; data: string } }
      > = [];

      if (m.attachments && Array.isArray(m.attachments)) {
        for (const file of m.attachments) {
          if (file.data && file.mimeType) {
            parts.push({
              inlineData: { mimeType: file.mimeType, data: file.data },
            });
          }
        }
      }

      if (m.content && m.content.trim().length > 0) {
        parts.push({ text: m.content });
      } else if (parts.length > 0) {
        parts.push({ text: "Please analyze the attached file or audio." });
      }

      return {
        role: m.role === "user" ? "user" : "model",
        parts,
      };
    });

    const response = await ai.models.generateContent({
      model: "gemini-3.5-flash-lite",
      contents,
      config: {
        systemInstruction,
        temperature: 0.7,
      },
    });

    const newChatCount = chatCount + 1;
    const res = NextResponse.json({
      text: response.text || "No response generated.",
    });
    return attachDailyCookie(res, CHAT_COOKIE_NAME, chatToday, newChatCount);
  } catch (error: unknown) {
    console.error("Gemini API Error:", error);
    return NextResponse.json(
      { error: formatErrorMessage(error) },
      { status: 500 }
    );
  }
}