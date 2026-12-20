/**
 * Registers Attune's webhook with Fathom and prints its secret once. The secret
 * is not written anywhere, so do not redirect this output to a file.
 *
 *   npm run fathom:register-webhook -- https://<your-domain>/api/webhooks/fathom
 */
import { createWebhook } from "@/lib/fathom/client";
import { requireEnv } from "@/lib/fathom/context";

async function main() {
  const [destinationUrl] = process.argv.slice(2);
  if (!destinationUrl?.startsWith("https://") || !URL.canParse(destinationUrl)) {
    throw new Error(
      "Usage: npm run fathom:register-webhook -- https://<your-domain>/api/webhooks/fathom",
    );
  }
  const webhook = await createWebhook({ apiKey: requireEnv("FATHOM_API_KEY"), destinationUrl });
  console.log(`Webhook id:     ${webhook.id}`);
  console.log(`Webhook secret: ${webhook.secret}`);
  console.log("\nStore both now; they will not be shown again.");
  console.log("Set the secret as FATHOM_WEBHOOK_SECRET wherever Attune runs, then redeploy.");
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Registration failed");
  process.exitCode = 1;
});
