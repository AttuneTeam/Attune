import { requireEnv } from "@/lib/fathom/context";
import { createServiceClient } from "@/lib/supabase/service";

export const getServiceClient = () =>
  createServiceClient(
    requireEnv("NEXT_PUBLIC_SUPABASE_URL"),
    requireEnv("SUPABASE_SERVICE_ROLE_KEY"),
  );
