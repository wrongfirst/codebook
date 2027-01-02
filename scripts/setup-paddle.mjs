import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const WEBHOOK_EVENTS = [
  "subscription.activated",
  "subscription.resumed",
  "subscription.updated",
  "subscription.past_due",
  "subscription.canceled",
];

function parseArgs(argv) {
  const opts = {
    env: "staging",
    apiKeyFile: undefined,
    productName: "Pro",
    monthlyAmount: "1200", // $12.00 USD
    annualAmount: "9600", // $96.00 USD
    currency: "USD",
    pushSecrets: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--env" && argv[i + 1]) {
      const val = argv[++i];
      if (val !== "staging" && val !== "production") {
        throw new Error(`Invalid --env "${val}". Expected "staging" or "production".`);
      }
      opts.env = val;
    } else if (arg === "--api-key-file" && argv[i + 1]) {
      opts.apiKeyFile = argv[++i];
    } else if (arg === "--product-name" && argv[i + 1]) {
      opts.productName = argv[++i];
    } else if (arg === "--monthly-amount" && argv[i + 1]) {
      opts.monthlyAmount = argv[++i];
    } else if (arg === "--annual-amount" && argv[i + 1]) {
      opts.annualAmount = argv[++i];
    } else if (arg === "--currency" && argv[i + 1]) {
      opts.currency = argv[++i];
    } else if (arg === "--push-secrets") {
      opts.pushSecrets = true;
    }
  }

  return opts;
}

function readApiKey(apiKeyFile) {
  const key = apiKeyFile
    ? readFileSync(apiKeyFile, "utf8").trim()
    : (process.env.PADDLE_API_KEY ?? "").trim();
  if (!key) {
    throw new Error("Missing Paddle API key. Pass --api-key-file <path> or set PADDLE_API_KEY.");
  }
  return key;
}

async function paddleRequest(baseUrl, apiKey, method, path, body) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`Paddle API ${method} ${path} returned non-JSON (${res.status}): ${text}`);
  }

  if (!res.ok) {
    const detail = json?.error?.detail || json?.error?.code || text;
    throw new Error(`Paddle API ${method} ${path} failed (${res.status}): ${detail}`);
  }

  return json.data;
}

function putWranglerSecret(env, name, value) {
  const res = spawnSync(
    "npx",
    ["wrangler", "secret", "put", name, "-c", "wrangler.api.jsonc", "--env", env],
    {
      input: value,
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  if (res.status !== 0) {
    throw new Error(
      `wrangler secret put ${name} failed (exit ${res.status}): ${res.stderr || res.stdout}`,
    );
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const apiKey = readApiKey(opts.apiKeyFile);
  const baseUrl =
    opts.env === "production" ? "https://api.paddle.com" : "https://sandbox-api.paddle.com";
  const webhookUrl =
    opts.env === "production"
      ? "https://wrongfirst.dev/api/billing/webhook"
      : "https://next.wrongfirst.dev/api/billing/webhook";

  console.log(`[paddle-setup] Environment: ${opts.env} (${baseUrl})`);

  // 1. Product
  const products = await paddleRequest(baseUrl, apiKey, "GET", "/products?status=active");
  let product = products.find((p) => p.name === opts.productName);
  if (product) {
    console.log(`[paddle-setup] Reusing product: ${product.id} (${product.name})`);
  } else {
    product = await paddleRequest(baseUrl, apiKey, "POST", "/products", {
      name: opts.productName,
      description: "Cloud sync, managed AI assistant, and remote code runner.",
      tax_category: "standard",
    });
    console.log(`[paddle-setup] Created product: ${product.id} (${product.name})`);
  }

  // 2. Prices (Monthly + Annual)
  const prices = await paddleRequest(
    baseUrl,
    apiKey,
    "GET",
    `/prices?product_id=${encodeURIComponent(product.id)}&status=active`,
  );

  let monthlyPrice = prices.find((p) => p.billing_cycle?.interval === "month");
  if (monthlyPrice) {
    console.log(
      `[paddle-setup] Reusing monthly price: ${monthlyPrice.id} (${monthlyPrice.description})`,
    );
  } else {
    monthlyPrice = await paddleRequest(baseUrl, apiKey, "POST", "/prices", {
      product_id: product.id,
      description: `${opts.productName} Monthly`,
      billing_cycle: { interval: "month", frequency: 1 },
      unit_price: { amount: opts.monthlyAmount, currency_code: opts.currency },
    });
    console.log(
      `[paddle-setup] Created monthly price: ${monthlyPrice.id} (${monthlyPrice.description})`,
    );
  }

  let annualPrice = prices.find((p) => p.billing_cycle?.interval === "year");
  if (annualPrice) {
    console.log(
      `[paddle-setup] Reusing annual price: ${annualPrice.id} (${annualPrice.description})`,
    );
  } else {
    annualPrice = await paddleRequest(baseUrl, apiKey, "POST", "/prices", {
      product_id: product.id,
      description: `${opts.productName} Annual`,
      billing_cycle: { interval: "year", frequency: 1 },
      unit_price: { amount: opts.annualAmount, currency_code: opts.currency },
    });
    console.log(
      `[paddle-setup] Created annual price: ${annualPrice.id} (${annualPrice.description})`,
    );
  }

  // 3. Client-side token
  const tokens = await paddleRequest(baseUrl, apiKey, "GET", "/client-tokens?status=active");
  let clientToken = tokens.find((t) => t.name === "Codebook Web") ?? tokens[0];
  if (clientToken) {
    console.log(`[paddle-setup] Reusing client token: ${clientToken.id} (${clientToken.name})`);
  } else {
    clientToken = await paddleRequest(baseUrl, apiKey, "POST", "/client-tokens", {
      name: "Codebook Web",
      description: `Overlay checkout token (${opts.env})`,
    });
    console.log(`[paddle-setup] Created client token: ${clientToken.id} (${clientToken.name})`);
  }

  // 4. Webhook notification destination
  const destinations = await paddleRequest(baseUrl, apiKey, "GET", "/notification-settings");
  let webhook = destinations.find((d) => d.destination === webhookUrl && d.active);
  if (webhook) {
    console.log(`[paddle-setup] Reusing webhook: ${webhook.id} (${webhook.destination})`);
  } else {
    webhook = await paddleRequest(baseUrl, apiKey, "POST", "/notification-settings", {
      description: `Codebook ${opts.env} billing webhook`,
      type: "url",
      destination: webhookUrl,
      subscribed_events: [...WEBHOOK_EVENTS],
      active: true,
    });
    console.log(`[paddle-setup] Created webhook: ${webhook.id} (${webhook.destination})`);
  }

  if (opts.pushSecrets) {
    console.log(`[paddle-setup] Pushing 5 secrets to wrangler (--env ${opts.env})...`);
    putWranglerSecret(opts.env, "PADDLE_PRICE_ID", monthlyPrice.id);
    putWranglerSecret(opts.env, "PADDLE_ANNUAL_PRICE_ID", annualPrice.id);
    putWranglerSecret(opts.env, "PADDLE_CLIENT_TOKEN", clientToken.token);
    putWranglerSecret(opts.env, "PADDLE_API_KEY", apiKey);
    putWranglerSecret(opts.env, "PADDLE_WEBHOOK_SECRET", webhook.endpoint_secret_key);
    console.log(`[paddle-setup] All 5 secrets updated on wrongfirst-api (${opts.env}).`);
  } else {
    console.log(
      `[paddle-setup] Dry run complete (pass --push-secrets to update Cloudflare Worker secrets).`,
    );
  }
}

main().catch((err) => {
  console.error(`[paddle-setup] Error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
