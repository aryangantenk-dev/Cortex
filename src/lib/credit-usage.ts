export interface CreditUsageLike {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  credits?: number;
}

export function mergeCreditUsage<T extends CreditUsageLike>(
  previous: T | undefined,
  next: T | undefined
): T | undefined {
  if (!next) return previous;
  if (!previous) return next;
  const credits = previous.credits === undefined && next.credits === undefined
    ? undefined
    : (previous.credits || 0) + (next.credits || 0);
  return {
    promptTokens: previous.promptTokens + next.promptTokens,
    completionTokens: previous.completionTokens + next.completionTokens,
    totalTokens: previous.totalTokens + next.totalTokens,
    ...(credits !== undefined ? { credits } : {}),
  } as T;
}

export function addImageCredits<T extends CreditUsageLike>(
  usage: T | undefined,
  imageCount: number,
  creditsPerImage = 5
): T | CreditUsageLike | undefined {
  const imageCredits = Math.max(0, Math.floor(imageCount)) * creditsPerImage;
  if (imageCredits === 0) return usage;
  return {
    promptTokens: usage?.promptTokens ?? 0,
    completionTokens: usage?.completionTokens ?? 0,
    totalTokens: usage?.totalTokens ?? 0,
    credits: (usage?.credits || 0) + imageCredits,
  };
}
