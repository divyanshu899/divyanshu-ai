import { GoogleGenAI } from "@google/genai";
import { NextRequest, NextResponse } from "next/server";

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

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
  // Primary: FLUX.1 Schnell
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

  // Backup Cloudflare model: FLUX.2 Klein 4B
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
    // Fall through to next provider
  }

  return null;
}

// Provider 2: Vercel AI Gateway (bfl/flux-2-flex — included in $5/month free tier)
async function generateWithVercelGateway(
  apiKey: string,
  prompt: string
): Promise<string | null> {
  try {
    const res = await fetch("https://ai-gateway.vercel.sh/v1/images/generations", {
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
    });

    if (!res.ok) return null;
    const data = await res.json();
    const first = data?.data?.[0];

    if (first?.b64_json) {
      return `data:image/png;base64,${first.b64_json}`;
    }
    if (first?.url) {
      return first.url;
    }
  } catch {
    // Fall through to next provider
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
    // Fall through to next provider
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

    // 1. IMAGE GENERATION MODE (Automatic Multi-Provider Fallback Chain)
    if (mode === "image") {
      const lastPrompt = messages[messages.length - 1]?.content?.trim();
      if (!lastPrompt) {
        return NextResponse.json(
          { error: "Please describe the image you want to create." },
          { status: 400 }
        );
      }

      // 1) Try Cloudflare Workers AI
      const cfAccountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
      const cfApiToken = process.env.CLOUDFLARE_API_TOKEN?.trim();
      if (cfAccountId && cfApiToken) {
        const cfImage = await generateWithCloudflare(
          cfAccountId,
          cfApiToken,
          lastPrompt
        );
        if (cfImage) {
          return NextResponse.json({
            text: `Here is your generated image for: **${lastPrompt}**`,
            image: cfImage,
          });
        }
      }

      // 2) Try Vercel AI Gateway
      const gatewayKey =
        process.env.AI_GATEWAY_API_KEY?.trim() ||
        process.env.VERCEL_OIDC_TOKEN?.trim();
      if (gatewayKey) {
        const gwImage = await generateWithVercelGateway(gatewayKey, lastPrompt);
        if (gwImage) {
          return NextResponse.json({
            text: `Here is your generated image for: **${lastPrompt}**`,
            image: gwImage,
          });
        }
      }

      // 3) Try Hugging Face Inference
      const hfToken = process.env.HF_TOKEN?.trim();
      if (hfToken) {
        const hfImage = await generateWithHuggingFace(hfToken, lastPrompt);
        if (hfImage) {
          return NextResponse.json({
            text: `Here is your generated image for: **${lastPrompt}**`,
            image: hfImage,
          });
        }
      }

      // 4) Try Google Gemini Image Models (if billing is enabled on AI Studio)
      const imageModels = [
        "gemini-3.1-flash-lite-image",
        "gemini-nano-banana-3",
      ];
      for (const modelName of imageModels) {
        try {
          const imgResponse = await ai.models.generateContent({
            model: modelName,
            contents: lastPrompt,
            config: { responseModalities: ["TEXT", "IMAGE"] },
          });

          const parts = imgResponse.candidates?.[0]?.content?.parts ?? [];
          const imagePart = parts.find(
            (p: { inlineData?: { data?: string; mimeType?: string } }) =>
              p.inlineData?.data
          );

          if (imagePart?.inlineData?.data) {
            const mimeType = imagePart.inlineData.mimeType || "image/png";
            return NextResponse.json({
              text: `Here is your generated image for: **${lastPrompt}**`,
              image: `data:${mimeType};base64,${imagePart.inlineData.data}`,
            });
          }
        } catch {
          // Fall through to Pollinations
        }
      }

      // 5) Final Fallback: Pollinations.ai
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
        return NextResponse.json({
          text: `Here is your generated image for: **${lastPrompt}**`,
          image: `data:${contentType};base64,${base64}`,
        });
      }

      return NextResponse.json(
        {
          error:
            "All image generators are temporarily at their limit. Please wait a moment and try again.",
        },
        { status: 429 }
      );
    }

    // 2. MULTIMODAL CHAT MODE (Text + Images + PDFs + Audio + Live News + Personas)
    const lastUserText = messages[messages.length - 1]?.content?.trim() || "";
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

    return NextResponse.json({
      text: response.text || "No response generated.",
    });
  } catch (error: unknown) {
    console.error("Gemini API Error:", error);
    return NextResponse.json(
      { error: formatErrorMessage(error) },
      { status: 500 }
    );
  }
}