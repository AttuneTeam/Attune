import type { Json } from "@/lib/supabase/types";
import type { TiptapDoc } from "./markdownToTiptap";

/** Appends a document to saved notes, without changing what is saved. */
export function combineNotes(saved: Json | null, extra?: TiptapDoc): Json | null {
  if (!extra) return saved;
  const savedContent =
    saved && typeof saved === "object" && !Array.isArray(saved) && Array.isArray(saved.content)
      ? saved.content
      : [];
  return { type: "doc", content: [...savedContent, ...(extra.content as Json[])] };
}
