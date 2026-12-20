import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { errorLabel } from "@/lib/errors";
import { connectFathom, disconnectFathom } from "@/lib/fathom/connections";
import { getServerContext, requireEnv } from "@/lib/fathom/context";
import { createClient } from "@/lib/supabase/server";

const ConnectSchema = z.object({
  apiKey: z.string().trim().regex(/^\S+$/),
  calendarEmail: z.string().trim().toLowerCase().pipe(z.email()),
});

async function getUser() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  return data.user;
}

export async function POST(request: NextRequest) {
  const user = await getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const parsed = ConnectSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Enter an API key and a valid email" }, { status: 400 });
  }

  try {
    const appUrl = requireEnv("NEXT_PUBLIC_APP_URL");
    if (!appUrl.startsWith("https://")) {
      return NextResponse.json(
        { error: "Fathom needs Attune to have a public https address" },
        { status: 500 },
      );
    }
    const result = await connectFathom(getServerContext(), {
      managerId: user.id,
      ...parsed.data,
      appUrl,
    });
    if (result === "invalid_key") {
      return NextResponse.json({ error: "Fathom did not accept that API key" }, { status: 400 });
    }
    if (result === "already_connected") {
      return NextResponse.json({ error: "Fathom is already connected" }, { status: 409 });
    }
    return NextResponse.json({ connected: true });
  } catch (error) {
    console.error("Fathom connect failed:", errorLabel(error));
    return NextResponse.json({ error: "Could not connect Fathom" }, { status: 502 });
  }
}

export async function DELETE() {
  const user = await getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    await disconnectFathom(getServerContext(), user.id);
    return NextResponse.json({ connected: false });
  } catch (error) {
    console.error("Fathom disconnect failed:", errorLabel(error));
    return NextResponse.json({ error: "Could not disconnect Fathom" }, { status: 502 });
  }
}
