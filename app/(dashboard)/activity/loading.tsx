export default function Loading() {
  return (
    <div className="mx-auto max-w-6xl space-y-6 p-4 pt-16 sm:p-8" role="status">
      <h1 className="text-2xl font-bold">Activity</h1>
      <p className="text-sm text-muted-foreground">Loading activity from GitHub…</p>
      <div className="grid animate-pulse grid-cols-2 gap-3 md:grid-cols-4" aria-hidden>
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="h-20 rounded-lg bg-muted" />
        ))}
      </div>
    </div>
  );
}
