import { ExternalLink } from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { FathomRecording } from "@/lib/fathom/recordings";

/** Fathom's side of a 1:1, read-only and apart from the manager's own notes. */
export function FathomRecordings({ recordings }: { recordings: FathomRecording[] }) {
  return (
    <div className="space-y-4">
      <p className="text-xs text-muted-foreground">
        Only you can see this. It is read-only and separate from your notes.
      </p>
      {recordings.map(({ id, url, summary }) => (
        <div key={id} className="space-y-3">
          {summary ? (
            <div className="prose prose-sm prose-neutral dark:prose-invert max-w-none">
              <ReactMarkdown
                remarkPlugins={[remarkGfm]}
                components={{
                  a: ({ href, children }) => (
                    <a href={href} target="_blank" rel="noopener noreferrer">
                      {children}
                    </a>
                  ),
                }}
              >
                {summary}
              </ReactMarkdown>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">No summary available.</p>
          )}
          {url && (
            <a
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:underline underline-offset-2"
            >
              <ExternalLink className="h-3 w-3" />
              Open recording in Fathom
            </a>
          )}
        </div>
      ))}
    </div>
  );
}
