export function clipExportMessage(error: unknown): string | null {
  const failure = error as { status?: number; data?: { code?: string }; message?: string } | null;
  if (failure?.status !== 429 || typeof failure.message !== "string") return null;
  if (failure.data?.code === "clip_export_quota") return failure.message;
  if (failure.message === "Wait for one of your video exports to finish")
    return "Several of your exports are still in progress. Wait for one to finish, then try again.";
  if (failure.message === "Wait for the current original-range extraction to finish")
    return "Wait for the current original-range extraction to finish, then try again.";
  return null;
}
