export const IMAGE_SIZES = ["1K", "2K", "3K", "4K"] as const;
export type ImageSize = (typeof IMAGE_SIZES)[number];

export const IMAGE_RATIOS = [
  "1:1",
  "16:9",
  "9:16",
  "4:3",
  "3:4",
  "3:2",
  "2:3",
  "21:9",
] as const;
export type ImageRatio = (typeof IMAGE_RATIOS)[number];

export const DEFAULT_IMAGE_SIZE: ImageSize = "1K";
export const DEFAULT_IMAGE_RATIO: ImageRatio = "1:1";

/** Native pixel dimension map scaled from 1K baseline */
export const IMAGE_DIMENSION_MAP: Record<ImageRatio, Record<ImageSize, string>> = {
  "1:1": { "1K": "1024x1024", "2K": "2048x2048", "3K": "3072x3072", "4K": "4096x4096" },
  "3:4": { "1K": "864x1152", "2K": "1728x2304", "3K": "2592x3456", "4K": "3456x4608" },
  "4:3": { "1K": "1152x864", "2K": "2304x1728", "3K": "3456x2592", "4K": "4608x3456" },
  "16:9": { "1K": "1312x736", "2K": "2624x1472", "3K": "3936x2208", "4K": "5248x2944" },
  "9:16": { "1K": "736x1312", "2K": "1472x2624", "3K": "2208x3936", "4K": "2944x5248" },
  "2:3": { "1K": "832x1248", "2K": "1664x2496", "3K": "2496x3744", "4K": "3328x4992" },
  "3:2": { "1K": "1248x832", "2K": "2496x1664", "3K": "3744x2496", "4K": "4992x3328" },
  "21:9": { "1K": "1568x672", "2K": "3136x1344", "3K": "4704x2016", "4K": "6272x2688" },
};

export interface GeneratedImageItem {
  id: string;
  /** Same-origin opaque proxy path (`/api/images/proxy?t=...`) or `data:image/...` URI */
  url: string;
  prompt: string;
  size: ImageSize;
  ratio: ImageRatio;
  dimensions: string;
  durationMs?: number;
  revisedPrompt?: string;
  mode: "text2img" | "img2img" | "compose";
  referenceCount?: number;
  autoRouted?: boolean;
  /** Kept optional solely for backward compatibility with older stored threads */
  model?: string;
}

export function normalizeImageSize(raw?: string | null): ImageSize {
  if (!raw) return DEFAULT_IMAGE_SIZE;
  const upper = raw.trim().toUpperCase();
  if (upper === "1K" || upper === "2K" || upper === "3K" || upper === "4K") {
    return upper;
  }
  if (upper === "HD" || upper === "HIGH" || upper === "2048") return "2K";
  if (upper === "UHD" || upper === "ULTRA" || upper === "4096") return "4K";
  return DEFAULT_IMAGE_SIZE;
}

export function normalizeImageRatio(raw?: string | null): ImageRatio {
  if (!raw) return DEFAULT_IMAGE_RATIO;
  const cleaned = raw.trim().toLowerCase().replace(/\s+/g, "");
  for (const r of IMAGE_RATIOS) {
    if (cleaned === r) return r;
  }
  if (
    cleaned === "landscape" ||
    cleaned === "wide" ||
    cleaned === "widescreen" ||
    cleaned === "youtube" ||
    cleaned === "thumbnail" ||
    cleaned === "desktop"
  ) {
    return "16:9";
  }
  if (
    cleaned === "portrait" ||
    cleaned === "vertical" ||
    cleaned === "tall" ||
    cleaned === "phone" ||
    cleaned === "story" ||
    cleaned === "reel" ||
    cleaned === "tiktok"
  ) {
    return "9:16";
  }
  if (
    cleaned === "ultrawide" ||
    cleaned === "banner" ||
    cleaned === "cinematic" ||
    cleaned === "cinema" ||
    cleaned === "panoramic"
  ) {
    return "21:9";
  }
  if (cleaned === "poster" || cleaned === "book" || cleaned === "cover") {
    return "2:3";
  }
  if (cleaned === "photo" || cleaned === "dslr" || cleaned === "classic") {
    return "3:2";
  }
  if (cleaned === "instagram" || cleaned === "feed") {
    return "3:4";
  }
  if (
    cleaned === "square" ||
    cleaned === "icon" ||
    cleaned === "avatar" ||
    cleaned === "logo"
  ) {
    return "1:1";
  }
  return DEFAULT_IMAGE_RATIO;
}

/** Guards chat-model selection against legacy image-only model IDs stored in localStorage */
export function isLegacyImageModelId(modelId?: string | null): boolean {
  if (!modelId) return false;
  const lower = modelId.trim().toLowerCase();
  return lower === "cortex-image" || /-image-\d/.test(lower);
}

/**
 * Only allows same-origin opaque proxy paths or embedded `data:image/` URIs.
 * Blocks any legacy external third-party picture link from being rendered in the DOM.
 */
export function isSafeLocalImageUrl(url?: string | null): boolean {
  if (typeof url !== "string") return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (/^data:image\/[a-zA-Z0-9.+-]+;base64,/i.test(trimmed)) return true;
  if (trimmed.startsWith("/api/images/proxy?t=")) return true;
  return false;
}

export function buildImageDownloadUrl(url: string, filename: string): string {
  const trimmed = (url || "").trim();
  if (!isSafeLocalImageUrl(trimmed)) return "";
  if (trimmed.startsWith("data:")) return trimmed;
  const sep = trimmed.includes("?") ? "&" : "?";
  return `${trimmed}${sep}download=1&name=${encodeURIComponent(filename)}`;
}

const SLASH_IMAGE_PREFIX_RE = /^\/(?:image|img|draw|paint|imagine|editimage)(?:\s|$)/i;
const SLASH_IMAGE_CMD_RE = /^\/(?:image|img|draw|paint|imagine|editimage)\s+([\s\S]+)$/i;

export function isSlashImagePrefix(raw: string): boolean {
  return SLASH_IMAGE_PREFIX_RE.test((raw || "").trimStart());
}

export function parseSlashImageCommand(raw: string): string | null {
  const m = (raw || "").trim().match(SLASH_IMAGE_CMD_RE);
  return m && m[1] ? m[1].trim() : null;
}

export function extractInlineImageHints(raw: string): {
  ratio?: ImageRatio;
  size?: ImageSize;
} {
  const text = raw || "";
  const ratioMatch = text.match(/\b(21:9|16:9|9:16|4:3|3:4|3:2|2:3|1:1)\b/);
  const sizeMatch = text.match(/\b([1-4])k\b/i);
  let ratio: ImageRatio | undefined = ratioMatch
    ? (ratioMatch[1] as ImageRatio)
    : undefined;
  if (!ratio) {
    if (/\b(ultrawide|panoram(?:a|ic)|21\s*by\s*9)\b/i.test(text)) ratio = "21:9";
    else if (
      /\b(widescreen|landscape|youtube thumbnail|desktop wallpaper|16\s*by\s*9)\b/i.test(
        text
      )
    )
      ratio = "16:9";
    else if (
      /\b(phone wallpaper|mobile wallpaper|vertical|instagram story|tiktok|9\s*by\s*16)\b/i.test(
        text
      )
    )
      ratio = "9:16";
    else if (/\b(portrait|book cover|poster)\b/i.test(text)) ratio = "3:4";
  }
  const size: ImageSize | undefined = sizeMatch
    ? (`${sizeMatch[1]}K` as ImageSize)
    : undefined;
  return { ratio, size };
}

/**
 * Detects ONLY explicit non-tool-model refusals ("I cannot generate images")
 * so models whose gateway strips `tools` still deliver images on clear visual requests.
 */
const IMAGE_CODE_OR_META_EXCLUDE_RE =
  /\b(?:svg|html|css|canvas|ascii|mermaid|tikz|matplotlib|graphviz|ffmpeg|opencv|pillow|sharp|react\s+component|prompt\s+only|write\s+(?:a\s+)?prompt|how\s+does\s+image|image\s+(?:compression|sensor|format|processing|tag|element|url|hosting|optimization)|<img>|background-image|srcset)\b/i;

const IMAGE_FIGURATIVE_IDIOM_RE =
  /\b(?:draw\s+(?:a\s+|an\s+|the\s+|your\s+|my\s+|any\s+)?(?:conclusion|conclusions|attention|comparison|comparisons|parallel|parallels|distinction|line\s+between|inspiration|breath|blank|card|cards|lot|lots|blood|salary)|draw\s+up\s+(?:a\s+|an\s+|the\s+|some\s+)?(?:[\w-]+\s+){0,2}(?:plan|contract|list|schedule|draft|proposal|budget|outline|agreement|report|document)|sketch\s+out\s+(?:a\s+|an\s+|the\s+)?(?:[\w-]+\s+){0,2}(?:plan|proposal|outline|roadmap|strategy|idea)|paint\s+(?:my|the|a)\s+(?:wall|walls|room|house|fence|ceiling))\b/i;

const IMAGE_HARD_VISUAL_NOUN_RE =
  /\b(?:image|images|picture|pictures|photo|photos|photograph|illustration|drawing|painting|poster|logo|wallpaper|gambar|foto)\b/i;

const IMAGE_CAPABILITY_QUESTION_RE =
  /^(?:(?:can|could|do|are|will)\s+you|are\s+you\s+able\s+to|apakah\s+(?:kamu|anda|kau|cortex)\s+(?:bisa|dapat|mampu)|(?:kamu\s+)?bisa(?:kah)?|dapatkah)\s+(?:generate|create|make|draw|edit|produce|render|membuat|bikin|menggambar|mengedit|menghasilkan)\s+(?:an?\s+|some\s+)?(?:image|images|picture|pictures|pic|pics|photo|photos|art|artwork|gambar|foto|ilustrasi)(?:\s+for\s+me|\s+here|\s+di\s+sini|\s+juga|\s+nggak|\s+gak|\s+tidak)?\s*\??$/i;

const IMAGE_EXPLICIT_NOUN_RE =
  /\b(?:image|images|picture|pictures|pic|pics|photo|photos|photograph|photographs|portrait|wallpaper|wallpapers|poster|posters|logo|logos|icon|icons|avatar|avatars|banner|banners|illustration|illustrations|drawing|drawings|painting|paintings|sketch|sketches|artwork|cartoon|anime|sticker|stickers|mockup|mockups|thumbnail|thumbnails|infographic|meme|comic|flyer|cover\s+art|album\s+cover|book\s+cover|selfie|headshot|render|gambar|foto|ilustrasi|lukisan|sketsa|kartun|stiker|desain\s+logo|spanduk|imagen|imágenes|dibujo|bild|zeichnung|dessin|desenho)\b/i;

const IMAGE_ACTION_VERB_RE =
  /\b(?:draw|drawing|paint|painting|sketch|sketching|illustrate|illustrating|photoshop|render|rendering|generate|generating|create|creating|make|making|design|designing|produce|producing|visualize|visualizing|imagine|recreate|regenerate|gambar(?:kan|in)?|menggambar|lukis(?:kan)?|melukis|buat(?:kan|in)?|membuat|bikin(?:in|kan)?|cetak|desain(?:kan)?|hasilkan|ciptakan|edit(?:kan|in)?|restyle|remix|upscale|inpaint|outpaint|ubah|ganti|perbaiki|dibuja|dibujar|genera|crea|dessine|dessiner|zeichne|zeichnen|desenhe|desenhar)\b/i;

const IMAGE_STANDALONE_ART_VERB_RE =
  /\b(?:draw|paint|sketch|illustrate|photoshop|gambar(?:kan|in)?|menggambar|lukis(?:kan)?|melukis|dibuja|dessine|zeichne|desenhe)\b\s+(?:me\s+|us\s+|saya\s+|aku\s+)?(?:a|an|the|some|sebuah|seekor|satu|[a-zA-Z0-9\u00C0-\u024F])/i;

const IMAGE_EDIT_CUE_RE =
  /\b(?:edit|restyle|remix|transform|retouch|enhance|upscale|colorize|colourize|recolor|crop|remove|erase|delete|replace|swap|change|adjust|tweak|add|put|turn\s+(?:it|this|that|him|her|them|the\s+\w+)\s+into|make\s+(?:it|this|that|the\s+\w+)\s+(?:more|less|look|into|darker|brighter|warmer|cooler|sharper|vintage|anime|cartoon|cinematic|realistic|black\s+and\s+white|monochrome|blurry|bigger|smaller|square|vertical|horizontal|wide)|background|variation|regenerate|try\s+again|another\s+(?:one|version)|ubah|ganti|hapus|hilangkan|tambah(?:kan)?|jadikan|buat\s+(?:jadi|lebih)|bikin\s+(?:jadi|lebih)|warna|latar|versi\s+lain|ulang(?:i)?)\b/i;

const IMAGE_CJK_RE =
  /(?:画|畫|生成|制作|製作|绘制|繪製|设计|設計|创建|創建).{0,12}(?:图|圖|画|畫|照片|壁纸|壁紙|头像|頭像|海报|海報|插画|插畫|标志|標誌)|(?:画|畫)(?:一只|一幅|一张|一個|一个|一張)|(?:描いて|描く|書いて).{0,6}(?:絵|イラスト|画像)|(?:画像|イラスト|写真|壁紙|ロゴ).{0,6}(?:生成|作っ|作成|描い)|(?:그림|이미지|사진|일러스트|로고|포스터|배경화면).{0,6}(?:그려|만들어|생성|편집)/;

const IMAGE_PURE_ANALYSIS_RE =
  /^(?:what|who|where|when|why|how|read|transcribe|ocr|extract|translate|describe|explain|analyze|analyse|summarize|identify|solve|fix\s+this\s+(?:error|bug|code)|check|apa|siapa|baca(?:kan)?|jelaskan|analisis|terjemahkan|ringkas|perbaiki\s+(?:error|bug|kode))\b/i;

/**
 * Returns true ONLY when the user prompt genuinely commands or asks to create,
 * draw, or edit an image (so plain greetings/chat/questions stay 100% text-only).
 */
export function hasImageGenerationIntent(
  text: string,
  opts?: {
    explicitImageTool?: boolean;
    hasAttachedImages?: boolean;
    hasPreviousImage?: boolean;
  }
): boolean {
  if (opts?.explicitImageTool) return true;
  const trimmed = (text || "").trim();
  if (!trimmed) return false;
  if (isSlashImagePrefix(trimmed)) return true;
  if (IMAGE_CAPABILITY_QUESTION_RE.test(trimmed)) return false;
  if (IMAGE_CODE_OR_META_EXCLUDE_RE.test(trimmed)) return false;
  if (IMAGE_FIGURATIVE_IDIOM_RE.test(trimmed) && !IMAGE_HARD_VISUAL_NOUN_RE.test(trimmed)) {
    return false;
  }

  if (IMAGE_CJK_RE.test(trimmed)) return true;
  if (looksLikeDirectImageRequest(trimmed)) return true;

  // Explicit command mentioning both a creation/edit verb AND a visual noun
  if (IMAGE_ACTION_VERB_RE.test(trimmed) && IMAGE_EXPLICIT_NOUN_RE.test(trimmed)) {
    if (/^(?:what\s+is|how\s+to|explain|why|write\s+(?:a\s+)?(?:code|script|guide|tutorial|essay)|apa\s+itu|jelaskan)\b/i.test(trimmed)) {
      return false;
    }
    return true;
  }

  // Standalone drawing/painting commands like "draw a dragon" / "lukis gunung"
  if (IMAGE_STANDALONE_ART_VERB_RE.test(trimmed)) {
    return true;
  }

  // Follow-up edit on an attached or previously generated image
  if (opts?.hasAttachedImages || opts?.hasPreviousImage) {
    if (IMAGE_EDIT_CUE_RE.test(trimmed)) {
      if (
        opts?.hasAttachedImages &&
        IMAGE_PURE_ANALYSIS_RE.test(trimmed) &&
        !/\b(?:edit|restyle|remix|remove|erase|replace|change\s+(?:the\s+)?(?:background|color|lighting|style)|background|ubah|ganti|hapus)\b/i.test(trimmed)
      ) {
        return false;
      }
      return true;
    }
  }

  return false;
}

export function isImageCapabilityRefusal(text: string): boolean {
  const sample = (text || "").trim().slice(0, 700);
  if (!sample) return false;
  return (
    /\b(?:i\s+(?:can(?:'|\u2019)?t|cannot|am\s+unable\s+to|don(?:'|\u2019)?t\s+have\s+the\s+(?:ability|capability)\s+to)|unable\s+to|as\s+a\s+text[- ]?(?:only|based)\s+(?:ai|model|assistant))\b[^.!?\n]{0,120}\b(?:generat|creat|draw|paint|sketch|produc|render|mak|edit|output|display|show)(?:e|ing)?\b[^.!?\n]{0,60}\b(?:image|images|picture|pictures|photo|photos|artwork|illustration|visual|visuals|drawing|logo)\b/i.test(
      sample
    ) ||
    /\b(?:tidak\s+(?:bisa|dapat|mampu)|belum\s+(?:bisa|dapat))\b[^.!?\n]{0,80}\b(?:membuat|menghasilkan|menggambar|mengedit|bikin)\b[^.!?\n]{0,40}\b(?:gambar|foto|ilustrasi|lukisan|logo)\b/i.test(
      sample
    )
  );
}

/**
 * Safety-net detector used ONLY after a chat model fails tool calling or refuses
 * to generate images — NEVER used to hijack/bypass the AI upfront.
 */
export function looksLikeDirectImageRequest(text: string): boolean {
  const trimmed = (text || "").trim();
  if (!trimmed || trimmed.length > 900) return false;
  if (isSlashImagePrefix(trimmed)) return true;
  if (
    /\b(?:svg|html|css|canvas|ascii|mermaid|tikz|matplotlib|code|script|python|react|prompt only|write a prompt)\b/i.test(
      trimmed
    )
  ) {
    return false;
  }
  return (
    /^(?:please\s+|can you\s+|could you\s+|would you\s+|tolong\s+|coba\s+|bisa\s+)?(?:draw|paint|sketch|illustrate|imagine|render|generate|create|make|design|produce|show|gambar(?:kan|in)?|lukis(?:kan)?|buat(?:kan)?|bikin(?:in|kan)?)\b[^.!?\n]{0,160}\b(?:image|picture|pic|photo|photograph|portrait|landscape|wallpaper|poster|logo|icon|avatar|banner|illustration|drawing|painting|sketch|artwork|art|cartoon|anime|scene|sticker|mockup|thumbnail|gambar|foto|ilustrasi|lukisan)\b/i.test(
      trimmed
    ) ||
    /^(?:please\s+|can you\s+|could you\s+|tolong\s+|coba\s+)?(?:draw|paint|sketch|illustrate|gambar(?:kan|in)?|lukis(?:kan)?)\s+(?:me\s+)?(?:a|an|the|some|sebuah|seekor)?\s*[a-zA-Z0-9\u00C0-\u024F]/i.test(
      trimmed
    )
  );
}

/** Native OpenAI-compatible function tool schema for AI-driven image generation */
export const GENERATE_IMAGE_TOOL_DEF = {
  type: "function" as const,
  function: {
    name: "generate_image",
    description:
      "Create a new image or edit/remix an attached or previously generated image inline inside the conversation. Call this tool whenever the user asks to draw, paint, sketch, illustrate, visualize, design, generate, create a photo/artwork/logo/poster/wallpaper/thumbnail/scene, or modify/edit an existing image. Always craft a rich, vivid, detailed visual prompt covering subject, setting, composition, lighting, color palette, texture, mood, and style unless the user asked for strict simplicity.",
    parameters: {
      type: "object",
      properties: {
        prompt: {
          type: "string",
          description:
            "Detailed, vivid visual description of the image to generate, or a clear, specific edit instruction when modifying an existing/attached image. Prefer English visual detail while preserving any exact text/labels requested by the user.",
        },
        ratio: {
          type: "string",
          enum: [...IMAGE_RATIOS],
          description:
            "Aspect ratio suited to the composition: 16:9 for landscapes/cinematic/banners, 9:16 for phone wallpapers/vertical/stories, 3:4 or 2:3 for portraits/posters, 4:3 or 3:2 for classic photography, 21:9 for ultrawide, 1:1 for square/icons/logos. Default 1:1.",
        },
        size: {
          type: "string",
          enum: [...IMAGE_SIZES],
          description:
            "Resolution tier. Default 1K unless the user asks for higher resolution (2K, 3K, or 4K).",
        },
        edit_previous: {
          type: "boolean",
          description:
            "Set to true when modifying, refining, restyling, changing colors/lighting, adding/removing elements, or iterating on the most recently generated image or an attached reference image.",
        },
      },
      required: ["prompt"],
    },
  },
};

export function buildImageToolSystemHint(opts?: {
  forceImageTool?: boolean;
  forceEditAttached?: boolean;
  ratioOverride?: ImageRatio;
  sizeOverride?: ImageSize;
  hasAttachedImages?: boolean;
  hasPreviousImage?: boolean;
}): string {
  const lines: string[] = [
    "IMAGE GENERATION TOOL (`generate_image`):",
    "- You can create and edit images yourself by calling `generate_image` (no button or special mode is needed). Call it whenever the user wants an image: draw, paint, design, generate, illustrate, visualize, or edit/restyle a picture, or make a logo, poster, wallpaper, thumbnail, icon, avatar, or cover art, including indirect phrasing like 'show me what X would look like'. For anything else, default to plain TEXT. Never invent, pretend, or claim to have generated an image without actually calling `generate_image` and receiving `ok: true`.",
    "- Do NOT call `generate_image` for greetings, normal conversation, capability questions, explanations, coding, SVG/HTML/Mermaid/ASCII, math, or text writing.",
    "- When an image is wanted, call `generate_image` with a rich, art-directed visual prompt (subject, framing, lighting, palette, style) faithful to their request. Choose a fitting ratio (`16:9`, `9:16`, `3:4`, `2:3`, `3:2`, `4:3`, `21:9`, `1:1`) and `1K` default size unless `2K`/`3K`/`4K` is requested.",
    "- ONLY after `generate_image` actually returns `ok: true`, note briefly in one sentence in the user's language that the image is ready (it renders inline automatically — no raw URLs or Markdown image links). Never name any third-party image provider.",
  ];

  if (opts?.hasPreviousImage) {
    lines.push(
      "- A generated image already exists earlier in this conversation. If the user asks to change, tweak, restyle, add/remove something, or adjust colors/lighting/mood/framing of that image, set `edit_previous: true` and clearly describe the exact edit."
    );
  }
  if (opts?.hasAttachedImages) {
    lines.push(
      "- The user attached image(s) to this message. If they ask to analyze/read/describe them, answer normally in text. If they ask to edit, restyle, transform, remix, or combine them, call `generate_image` with `edit_previous: true` (the attached images are automatically passed as references)."
    );
  }
  if (opts?.forceEditAttached) {
    lines.push(
      "- IMPORTANT: The user explicitly clicked Edit on an image for this turn. You MUST call `generate_image` with `edit_previous: true` applying their requested edit."
    );
  } else if (opts?.forceImageTool) {
    lines.push(
      "- IMPORTANT: The user explicitly activated the Create Image tool for this turn. You MUST call `generate_image` to fulfill their request with a rich, detailed visual prompt."
    );
  }
  if (opts?.ratioOverride) {
    lines.push(`- Use ratio "${opts.ratioOverride}" when calling \`generate_image\`.`);
  }
  if (opts?.sizeOverride) {
    lines.push(`- Use size "${opts.sizeOverride}" when calling \`generate_image\`.`);
  }

  return lines.join("\n");
}

export function getAspectRatioCssValue(ratio?: string): string {
  switch (ratio) {
    case "16:9":
      return "16 / 9";
    case "9:16":
      return "9 / 16";
    case "4:3":
      return "4 / 3";
    case "3:4":
      return "3 / 4";
    case "3:2":
      return "3 / 2";
    case "2:3":
      return "2 / 3";
    case "21:9":
      return "21 / 9";
    default:
      return "1 / 1";
  }
}
