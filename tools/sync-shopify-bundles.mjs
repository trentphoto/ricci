#!/usr/bin/env node
/**
 * Sync Ricci's bundle products to Shopify via Shopify CLI.
 *
 * Uses: shopify app execute (GraphQL Admin API)
 * Requires: Node 22+, linked shopify.app.toml, app installed on store
 *
 * Usage:
 *   ./tools/shopify/sync-bundles.sh --ping
 *   ./tools/shopify/sync-bundles.sh --dry-run
 *   ./tools/shopify/sync-bundles.sh --descriptions [--dry-run]   (copy + tags only; variants untouched)
 *   ./tools/shopify/sync-bundles.sh --drop-zone-variants          (full sync; deletes Zone B–E variants)
 *   ./tools/shopify/sync-bundles.sh --only=lils-meatballs-10-lb   (comma-separated handles)
 *
 * A bundle with status: "DRAFT" is created unpublished; the Online Store publish step is skipped.
 *
 * Optional tools/.env.local:
 *   SHOPIFY_STORE=tiyndf-za   (permanent myshopify subdomain — see Settings → Domains)
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TOOLS = join(ROOT, "tools");
const GRAPHQL = join(TOOLS, "shopify", "graphql");
const ARGS = new Set(process.argv.slice(2));
const DRY_RUN = ARGS.has("--dry-run");
const PING_ONLY = ARGS.has("--ping");
const ONLY = (process.argv.find((a) => a.startsWith("--only=")) || "").slice(7).split(",").filter(Boolean);

loadEnvFile(join(TOOLS, ".env.local"));

/* Shipping is no longer baked into variants. Every box is one price
   everywhere; Shopify charges shipping per order from the "Frozen boxes
   (shipping by state)" profile (tools/sync-shopify-shipping.mjs).

   The site only sells each product's old Zone A variant (already the base
   price), so IDs, SKUs (…-A) and cart links carry over.

   Zone B–E variants are KEPT for now: live subscriptions renew on them. A
   full sync would drop them (productSet removes unlisted variants), so it
   needs --drop-zone-variants. Until those subscribers are moved, use
   --descriptions (copy + tags only). */
const KEEP_SUFFIX = "A";
const DESCRIPTIONS_ONLY = ARGS.has("--descriptions");
const DROP_ZONES = ARGS.has("--drop-zone-variants");

let HEADLESS_IDS = [];

const BUNDLES = [
  {
    handle: "pittsburgh-italian-pack",
    title: "The Pittsburgh Italian Pack",
    base: 189,
    tier: "med",
    skuPrefix: "RIC-PITT",
    // TODO: confirm shipping weight incl. cold packs (12 lb of meat + 1 sausage roll)
    weightLb: 13,
    // Second option, picked on the PDP (js/pack-mix.js). Hot & Sweet keeps the
    // original RIC-PITT-<zone> SKUs and variant IDs; the others add an infix.
    mixes: [
      { key: "mixed", label: "Hot & Sweet", sku: "" },
      { key: "hot", label: "All Hot", sku: "HOT-" },
      { key: "sweet", label: "All Sweet", sku: "SWEET-" },
    ],
    description:
      "<p>5 lb sweet and 5 lb hot sausage (or 10 lb of either), 2 lb hand-rolled meatballs, and one of Lil's sausage rolls — " +
      "the full Sunday table. Shipped frozen. Free shipping to PA and nearby states; farther states pay one flat shipping charge per order, shown before checkout.</p>",
    tags: ["Bundle", "Gift", "Frozen"],
  },
  {
    // Landing-page test H (italian-pack v4): Lil's sauce replaces the sausage roll.
    handle: "pittsburgh-italian-pack-sauce",
    title: "The Pittsburgh Italian Pack — with Lil's Sauce",
    base: 189,
    tier: "med",
    skuPrefix: "RIC-PITTSAUCE",
    // TODO: confirm shipping weight incl. cold packs (12 lb of meat + 1 qt sauce)
    weightLb: 15,
    status: "ACTIVE",
    mixes: [
      { key: "mixed", label: "Hot & Sweet", sku: "" },
      { key: "hot", label: "All Hot", sku: "HOT-" },
      { key: "sweet", label: "All Sweet", sku: "SWEET-" },
    ],
    description:
      "<p>5 lb sweet and 5 lb hot sausage (or 10 lb of either), 2 lb hand-rolled meatballs, and a quart of Lil's homemade San Marzano sauce — " +
      "the full Sunday table. Shipped frozen. Free shipping to PA and nearby states; farther states pay one flat shipping charge per order, shown before checkout.</p>",
    tags: ["Bundle", "Frozen"],
  },
  {
    handle: "ricci-legacy-gift-box",
    title: "The Ricci Legacy Gift Box",
    base: 289,
    tier: "large",
    skuPrefix: "RIC-LEGACY",
    // TODO: confirm shipping weight incl. cold packs (12 lb of meat + peppers, 2 rolls, qt of sauce)
    weightLb: 17,
    description:
      "<p>5 lb sweet sausage, 5 lb hot sausage, 2 lb meatballs, stuffed banana peppers, two sausage rolls, " +
      "and a quart of homemade sauce — beautifully packaged. Shipped frozen. Free shipping to PA and nearby states; farther states pay one flat shipping charge per order, shown before checkout.</p>",
    tags: ["Bundle", "Gift Box", "Frozen"],
  },
  {
    handle: "meatball-dinner-kit",
    title: "Lil's Meatball Dinner Kit",
    base: 189,
    tier: "med",
    skuPrefix: "RIC-MEATKIT",
    // TODO: confirm shipping weight incl. cold packs (10 lb meatballs + 3 qt sauce)
    weightLb: 17,
    status: "ACTIVE",
    description:
      "<p>10 lb of Lil's hand-rolled meatballs and 3 quarts of homemade sauce. Three Sunday dinners. " +
      "Shipped frozen. Free shipping to PA and nearby states; farther states pay one flat shipping charge per order, shown before checkout.</p>",
    tags: ["Meatballs", "Frozen"],
  },
  {
    handle: "sausage-roll-box",
    title: "Lil's Sausage Roll Box",
    base: 189,
    tier: "med",
    skuPrefix: "RIC-ROLLBOX",
    // TODO: confirm shipping weight incl. cold packs (6 rolls)
    weightLb: 8,
    status: "ACTIVE",
    description:
      "<p>Six of Lil's sausage rolls, baked at the shop, then frozen. " +
      "Shipped frozen. Free shipping to PA and nearby states; farther states pay one flat shipping charge per order, shown before checkout.</p>",
    tags: ["Sausage Rolls", "Frozen"],
  },
  {
    // Add-on only (Italian Pack buy box, js/buy-options.js) — rides in the pack's box.
    handle: "lils-tomato-sauce-quart",
    title: "Lil's Homemade Tomato Sauce (1 qt)",
    base: 19.99,
    tier: "none",
    skuPrefix: "RIC-SAUCE-QT",
    weightLb: 2.5,
    productType: "Add-on",
    status: "ACTIVE",
    description:
      "<p>A quart of Lil's homemade tomato sauce, made at the shop. Add it to a box and it ships frozen in the same box.</p>",
    tags: ["Sauce", "Add-on", "Frozen"],
  },
  {
    // Add-on only (Italian Pack buy box, js/buy-options.js) — flat price, rides in the pack's box.
    handle: "italian-pack-addon-hot-10lb",
    title: "Hot Italian Sausage Add-on (10 lb)",
    base: 89.90,
    tier: "none",
    single: true, // one flat-price variant, no Shipping Zone option
    skuPrefix: "RIC-ADD-HOT-10",
    weightLb: 11,
    productType: "Add-on",
    status: "ACTIVE",
    description:
      "<p>10 lb of Ricci's uncooked hot Italian sausage rope, added to your Italian Pack. Ships frozen with your order.</p>",
    tags: ["Sausage", "Add-on", "Frozen"],
  },
  {
    // Add-on only (Italian Pack buy box, js/buy-options.js) — flat price, rides in the pack's box.
    handle: "italian-pack-addon-hot-20lb",
    title: "Hot Italian Sausage Add-on (20 lb)",
    base: 159.80,
    tier: "none",
    single: true, // one flat-price variant, no Shipping Zone option
    skuPrefix: "RIC-ADD-HOT-20",
    weightLb: 21,
    productType: "Add-on",
    status: "ACTIVE",
    description:
      "<p>20 lb of Ricci's uncooked hot Italian sausage rope, added to your Italian Pack. Ships frozen with your order.</p>",
    tags: ["Sausage", "Add-on", "Frozen"],
  },
  {
    // Add-on only (Italian Pack buy box, js/buy-options.js) — flat price, rides in the pack's box.
    handle: "italian-pack-addon-sweet-10lb",
    title: "Sweet Italian Sausage Add-on (10 lb)",
    base: 89.90,
    tier: "none",
    single: true, // one flat-price variant, no Shipping Zone option
    skuPrefix: "RIC-ADD-SWEET-10",
    weightLb: 11,
    productType: "Add-on",
    status: "ACTIVE",
    description:
      "<p>10 lb of Ricci's uncooked sweet Italian sausage rope, added to your Italian Pack. Ships frozen with your order.</p>",
    tags: ["Sausage", "Add-on", "Frozen"],
  },
  {
    // Add-on only (Italian Pack buy box, js/buy-options.js) — flat price, rides in the pack's box.
    handle: "italian-pack-addon-sweet-20lb",
    title: "Sweet Italian Sausage Add-on (20 lb)",
    base: 159.80,
    tier: "none",
    single: true, // one flat-price variant, no Shipping Zone option
    skuPrefix: "RIC-ADD-SWEET-20",
    weightLb: 21,
    productType: "Add-on",
    status: "ACTIVE",
    description:
      "<p>20 lb of Ricci's uncooked sweet Italian sausage rope, added to your Italian Pack. Ships frozen with your order.</p>",
    tags: ["Sausage", "Add-on", "Frozen"],
  },
  {
    // Subscribe page (shop/subscribe.html), 2026-11-28: one-time only, no selling plans.
    handle: "ricci-10lb-box",
    headlessOnly: true,
    title: "The Ricci's 10 lb Box",
    base: 189,
    tier: "med",
    skuPrefix: "RIC-BOX10",
    // TODO: confirm shipping weight incl. cold packs (10 lb of meat)
    weightLb: 11,
    status: "ACTIVE",
    mixes: [
      { key: "mixed", label: "Hot & Sweet", sku: "" },
      { key: "hot", label: "All Hot", sku: "HOT-" },
      { key: "sweet", label: "All Sweet", sku: "SWEET-" },
    ],
    description:
      "<p>5 lb sweet and 5 lb hot Italian sausage (or 10 lb of either), each a 5 lb box of rope. Shipped frozen in an insulated box with cold packs.</p>",
    tags: ["Bundle", "Frozen"],
  },
  {
    // Subscribe page: subscription only (set "only sell with a selling plan" in admin). Free meatballs for life.
    handle: "ricci-10lb-box-free-meatballs",
    headlessOnly: true,
    title: "The Ricci's 10 lb Box + Free Meatballs (Subscription)",
    base: 189,
    tier: "med",
    skuPrefix: "RIC-BOX10MB",
    // TODO: confirm shipping weight incl. cold packs (12 lb of meat)
    weightLb: 13,
    status: "ACTIVE",
    mixes: [
      { key: "mixed", label: "Hot & Sweet", sku: "" },
      { key: "hot", label: "All Hot", sku: "HOT-" },
      { key: "sweet", label: "All Sweet", sku: "SWEET-" },
    ],
    description:
      "<p>5 lb sweet and 5 lb hot Italian sausage (or 10 lb of either), plus 2 lb of Lil's hand-rolled meatballs free in every box for as long as you subscribe. Shipped frozen in an insulated box with cold packs.</p>",
    tags: ["Bundle", "Subscription", "Frozen"],
  },
  {
    // Holiday bonus for the subscribe page: added to the cart beside the subscription box. Draft until wired.
    handle: "free-lils-sausage-roll",
    headlessOnly: true,
    title: "Free Lil's Sausage Roll (Holiday Bonus)",
    base: 0,
    tier: "none",
    single: true,
    skuPrefix: "RIC-ROLL-FREE",
    weightLb: 2,
    productType: "Add-on",
    status: "ACTIVE",
    description:
      "<p>One of Lil's sausage rolls, free with your subscription box. Mancini's dough, hot sausage, Grande cheese. Baked at the shop, then frozen.</p>",
    tags: ["Sausage Rolls", "Add-on", "Frozen", "Holiday Bonus"],
  },
];

function loadEnvFile(path) {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim();
    if (!process.env[key]) process.env[key] = val;
  }
}

function readTomlDevStore() {
  const toml = join(ROOT, "shopify.app.toml");
  if (!existsSync(toml)) return null;
  const match = readFileSync(toml, "utf8").match(/^\s*dev_store_url\s*=\s*"([^"]+)"/m);
  return match ? match[1].replace(/\.myshopify\.com$/, "") : null;
}

function storeDomain() {
  const raw = process.env.SHOPIFY_STORE || readTomlDevStore();
  if (!raw) {
    console.error("✗ Set SHOPIFY_STORE in tools/.env.local or [build].dev_store_url in shopify.app.toml");
    process.exit(1);
  }
  return raw.includes(".myshopify.com") ? raw : `${raw}.myshopify.com`;
}

const DEFAULT_OPTION = { key: null, label: "Default Title" };

/* One variant per mix (or one per product), all at the base price.
   `single` bundles keep SKU = skuPrefix; the rest keep their old Zone A SKU. */
function desiredVariants(bundle) {
  const price = bundle.base.toFixed(2);
  if (bundle.single) return [{ mix: null, sku: bundle.skuPrefix, price }];
  if (bundle.mixes) {
    return bundle.mixes.map((mix) => ({ mix, sku: `${bundle.skuPrefix}-${mix.sku}${KEEP_SUFFIX}`, price }));
  }
  return [{ mix: null, sku: `${bundle.skuPrefix}-${KEEP_SUFFIX}`, price }];
}

function buildProductSetInput(bundle, existing) {
  const existingId = existing?.id;
  const idBySku = new Map((existing?.variants || []).map((v) => [v.sku, v.id]));
  const input = {
    title: bundle.title,
    handle: bundle.handle,
    descriptionHtml: bundle.description,
    vendor: "Ricci's Italian Sausage",
    productType: bundle.productType || "Bundle",
    tags: bundle.tags,
    status: bundle.status || "ACTIVE",
    productOptions: bundle.mixes
      ? [{ name: "Mix", values: bundle.mixes.map((m) => ({ name: m.label })) }]
      : [{ name: "Title", values: [{ name: DEFAULT_OPTION.label }] }],
    /* Matching existing variants by SKU keeps their IDs (cart links, selling plans). */
    variants: desiredVariants(bundle).map((d) => ({
      ...(idBySku.has(d.sku) ? { id: idBySku.get(d.sku) } : {}),
      optionValues: d.mix
        ? [{ optionName: "Mix", name: d.mix.label }]
        : [{ optionName: "Title", name: DEFAULT_OPTION.label }],
      price: parseFloat(d.price),
      sku: d.sku,
      inventoryPolicy: "CONTINUE",
    })),
  };
  if (existingId) input.id = existingId;
  return input;
}

function ensureShopifyCli() {
  const check = spawnSync("shopify", ["version"], { encoding: "utf8" });
  if (check.status !== 0) {
    console.error("✗ Shopify CLI not available. Use Node 22+ and: npm install -g @shopify/cli@latest");
    console.error(check.stderr || check.stdout);
    process.exit(1);
  }
  return check.stdout.trim();
}

function runGraphQL(queryFile, variables, { mutation = false } = {}) {
  const tmp = mkdtempSync(join(tmpdir(), "ricci-shopify-"));
  const outFile = join(tmp, "out.json");
  const varFile = join(tmp, "vars.json");
  writeFileSync(varFile, JSON.stringify(variables));

  const args = [
    "store", "execute",
    "--store", storeDomain(),
    "--query-file", queryFile,
    "--variable-file", varFile,
    "--output-file", outFile,
    "--json",
  ];
  if (mutation) args.push("--allow-mutations");

  const result = spawnSync("shopify", args, { encoding: "utf8", cwd: ROOT });
  let body = null;
  if (existsSync(outFile)) {
    try {
      body = JSON.parse(readFileSync(outFile, "utf8"));
    } catch {
      body = { raw: readFileSync(outFile, "utf8") };
    }
  }

  rmSync(tmp, { recursive: true, force: true });

  if (result.status !== 0) {
    const msg = (result.stderr || result.stdout || "").trim();
    if (msg.includes("No stored app authentication")) {
      throw new Error(
        "No store auth yet. Run once:\n" +
        `  shopify store auth --store ${storeDomain()} --scopes read_products,write_products`
      );
    }
    throw new Error(msg || "shopify store execute failed");
  }

  if (body?.errors?.length) {
    const msgs = body.errors.map((e) => {
      if (e.extensions?.problems?.length) {
        return e.extensions.problems.map((p) => `${p.path?.join(".")}: ${p.explanation}`).join("; ");
      }
      return e.message;
    });
    throw new Error(msgs.join("; "));
  }

  return body?.data || body;
}

function normalizeProduct(node) {
  if (!node) return null;
  return {
    id: node.id,
    handle: node.handle,
    title: node.title,
    status: (node.status || "").toLowerCase(),
    variants: (node.variants?.nodes || []).map((v) => ({
      id: v.id,
      sku: v.sku,
      price: String(parseFloat(v.price).toFixed(2)),
      option1: v.selectedOptions?.find((o) => o.name === "Shipping Zone")?.value || v.selectedOptions?.[0]?.value || "",
      mix: v.selectedOptions?.find((o) => o.name === "Mix")?.value || null,
    })),
  };
}

function fetchProductByHandle(handle) {
  const data = runGraphQL(join(GRAPHQL, "product-by-handle.query.graphql"), { handle });
  return normalizeProduct(data?.productByHandle);
}

function upsertProduct(bundle, existing) {
  const data = runGraphQL(join(GRAPHQL, "product-set.mutation.graphql"), {
    synchronous: true,
    input: buildProductSetInput(bundle, existing),
  }, { mutation: true });
  const payload = data?.productSet;
  if (payload?.userErrors?.length) {
    throw new Error(payload.userErrors.map((e) => e.message).join("; "));
  }
  return normalizeProduct(payload?.product);
}

/* Online Store (cart permalinks) + the Headless storefront (site Cart API,
   js/shopify-cart.js) — a product missing from either breaks that checkout path. */
function fetchPublicationIds() {
  const data = runGraphQL(join(GRAPHQL, "publications.query.graphql"), {});
  const nodes = data?.publications?.nodes || [];
  HEADLESS_IDS = nodes.filter((p) => /Headless/.test(p.name)).map((p) => p.id);
  return nodes.filter((p) => p.name === "Online Store" || /Headless/.test(p.name)).map((p) => p.id);
}

function publishProduct(productId, publicationIds) {
  const data = runGraphQL(join(GRAPHQL, "publishable-publish.mutation.graphql"), {
    id: productId,
    input: publicationIds.map((publicationId) => ({ publicationId })),
  }, { mutation: true });
  const errs = data?.publishablePublish?.userErrors || [];
  if (errs.length) throw new Error(errs.map((e) => e.message).join("; "));
}

function verifyProduct(bundle, product) {
  const errors = [];
  const desired = desiredVariants(bundle).map((d) => ({ sku: d.sku, price: d.price, mix: d.mix ? d.mix.label : null }));
  const bySku = new Map((product.variants || []).map((v) => [v.sku, v]));

  if (product.handle !== bundle.handle) errors.push(`handle mismatch: ${product.handle}`);
  const wantStatus = (bundle.status || "ACTIVE").toLowerCase();
  if (product.status && product.status !== wantStatus) errors.push(`status is ${product.status}, want ${wantStatus}`);

  for (const want of desired) {
    const got = bySku.get(want.sku);
    if (!got) {
      errors.push(`missing variant ${want.sku}`);
      continue;
    }
    if (got.price !== want.price) errors.push(`${want.sku}: price ${got.price} ≠ ${want.price}`);
    if (got.mix !== want.mix) errors.push(`${want.sku}: option mismatch`);
  }
  const extra = (product.variants || []).filter((v) => !desired.some((d) => d.sku === v.sku));
  if (extra.length) errors.push(`leftover variants: ${extra.map((v) => v.sku).join(", ")}`);

  return { ok: errors.length === 0, errors };
}

function extractVariantMap(synced) {
  const map = {};
  for (const { bundle, product } of synced) {
    if (bundle.single) {
      const v = product.variants?.[0];
      map[bundle.handle] = { productId: product.id, title: bundle.title, variantId: v?.id, sku: v?.sku, price: v?.price };
      continue;
    }
    /* Readers (cart.js, buy-now.js, buy-options.js) look up zones.A /
       mixes.<key>.A; "A" is now just "the" variant, at the base price. */
    map[bundle.handle] = { productId: product.id, title: bundle.title, zones: {} };
    if (bundle.mixes) map[bundle.handle].mixes = {};
    for (const variant of product.variants || []) {
      const mix = bundle.mixes?.find((m) => m.label === variant.mix);
      const entry = { variantId: variant.id, sku: variant.sku, price: variant.price, label: variant.mix || bundle.title };
      if (!bundle.mixes || mix === bundle.mixes[0]) map[bundle.handle].zones[KEEP_SUFFIX] = entry;
      if (mix) (map[bundle.handle].mixes[mix.key] ||= {})[KEEP_SUFFIX] = entry;
    }
  }
  return map;
}

function printBundleResult(result) {
  console.log(`${result.ok ? "✓" : "✗"} ${result.title} (${result.handle})`);
  if (result.action === "dry-run") {
    for (const v of result.changes) console.log(`    keep   ${v.sku} → $${v.price}${v.id ? "" : "  (NEW variant)"}`);
    for (const v of result.drops || []) console.log(`    drop   ${v.sku} ($${v.price})`);
    if (result.note) console.log(`    ${result.note}`);
    return;
  }
  if (result.action) console.log(`  Action: ${result.action}`);
  for (const c of result.changes || []) {
    console.log(`    · ${c.label} ${c.sku} → $${c.price}`);
  }
  if (result.variantCount != null) console.log(`  Verified: ${result.variantCount} variants`);
  if (result.published) console.log("  Published to Online Store + Headless");
  for (const err of result.errors) console.log(`  ✗ ${err}`);
}

async function main() {
  const cliVersion = ensureShopifyCli();
  const store = storeDomain();

  console.log(DRY_RUN ? "=== DRY RUN ===\n" : "=== Shopify bundle sync (CLI) ===\n");
  console.log(`CLI: ${cliVersion}`);
  console.log(`Store: ${store}\n`);

  if (!DRY_RUN) {
    try {
      const shop = runGraphQL(join(GRAPHQL, "shop.query.graphql"), {});
      console.log("✓ Connected via shopify store execute");
      console.log(`Shop: ${shop.shop.name}`);
      console.log(`Domain: ${shop.shop.myshopifyDomain}\n`);
    } catch (err) {
      console.error("✗ Could not connect via Shopify CLI");
      console.error(`  ${err.message}`);
      console.error("\nOne-time setup:");
      console.error(`  shopify store auth --store ${store} --scopes read_products,write_products`);
      console.error("\nThen run:");
      console.error("  ./tools/shopify/sync-bundles.sh");
      process.exit(1);
    }
  }

  /* Copy + tags only: never touches variants (keeps subscribers' zone variants). */
  if (DESCRIPTIONS_ONLY) {
    const targets = ONLY.length ? BUNDLES.filter((b) => ONLY.includes(b.handle)) : BUNDLES;
    let ok = true;
    for (const bundle of targets) {
      const live = fetchProductByHandle(bundle.handle);
      if (!live) { console.log(`⚠ ${bundle.handle}: not in Shopify, skipped`); continue; }
      if (DRY_RUN) { console.log(`· ${bundle.title}: would set description + tags [${bundle.tags.join(", ")}]`); continue; }
      const res = runGraphQL(join(GRAPHQL, "product-update.mutation.graphql"), {
        product: { id: live.id, descriptionHtml: bundle.description, tags: bundle.tags },
      }, { mutation: true }).productUpdate;
      if (res.userErrors.length) { ok = false; console.log(`✗ ${bundle.title}: ${res.userErrors.map((e) => e.message).join("; ")}`); }
      else console.log(`✓ ${bundle.title}: description + tags updated`);
    }
    process.exit(ok ? 0 : 1);
  }

  // A product that isn't in the variant map yet has no zone variants or subscribers to lose.
  const existing = JSON.parse(readFileSync(join(TOOLS, "shopify-variant-map.json"), "utf8"));
  const onlyNew = ONLY.length > 0 && ONLY.every((h) => !existing[h]);
  if (!DRY_RUN && !DROP_ZONES && !onlyNew) {
    console.error("✗ A full sync deletes the Zone B–E variants that live subscriptions renew on.");
    console.error("  Use --descriptions for copy only, or --drop-zone-variants once subscribers are moved to Zone A.");
    process.exit(1);
  }

  if (PING_ONLY) {
    console.log("✓ Ping successful.");
    process.exit(0);
  }

  /* Online Store + Headless publications — see fetchPublicationIds. */
  let publicationIds = [];
  if (!DRY_RUN) {
    try {
      publicationIds = fetchPublicationIds();
      if (!publicationIds.length) console.warn("⚠ Online Store/Headless publications not found — skipping publish step\n");
    } catch (err) {
      console.warn("⚠ Could not read publications (re-auth with read_publications,write_publications scopes to auto-publish)");
      console.warn(`  ${err.message}\n`);
    }
  }

  const results = [];
  const targets = ONLY.length ? BUNDLES.filter((b) => ONLY.includes(b.handle)) : BUNDLES;
  if (ONLY.length && targets.length !== ONLY.length) {
    console.error(`✗ Unknown handle in --only (${ONLY.join(", ")})`);
    process.exit(1);
  }
  for (const bundle of targets) {
    const result = { handle: bundle.handle, title: bundle.title, ok: false, errors: [], changes: [] };
    try {
      if (DRY_RUN) {
        result.action = "dry-run";
        result.ok = true;
        const live = fetchProductByHandle(bundle.handle);
        const idBySku = new Map((live?.variants || []).map((v) => [v.sku, v.id]));
        const want = desiredVariants(bundle);
        result.changes = want.map((d) => ({ sku: d.sku, price: d.price, id: idBySku.get(d.sku) }));
        result.drops = (live?.variants || []).filter((v) => !want.some((d) => d.sku === v.sku));
        if (!live) result.note = "(product doesn't exist yet; would be created)";
      } else {
        const existing = fetchProductByHandle(bundle.handle);
        result.action = existing ? "updated" : "created";
        const product = upsertProduct(bundle, existing);
        const verified = fetchProductByHandle(bundle.handle);
        const check = verifyProduct(bundle, verified);
        result.product = verified;
        result.ok = check.ok;
        result.errors = check.errors;
        result.variantCount = verified?.variants?.length || 0;
        result.changes = (product?.variants || []).map((v) => ({
          label: result.action === "created" ? "Created" : "Synced",
          sku: v.sku,
          price: v.price,
        }));
        const headlessIds = HEADLESS_IDS;
        if (publicationIds.length && verified?.id && (bundle.status || "ACTIVE") === "ACTIVE") {
          // headlessOnly: sold only through riccisausage.com, never listed on the Shopify storefront.
          publishProduct(verified.id, bundle.headlessOnly ? publicationIds.filter((id) => headlessIds.includes(id)) : publicationIds);
          result.published = true;
        }
      }
    } catch (err) {
      result.errors.push(err.message);
    }
    printBundleResult(result);
    console.log();
    results.push(result);
  }

  const allOk = results.every((r) => r.ok);
  if (!DRY_RUN && allOk) {
    const mapPath = join(TOOLS, "shopify-variant-map.json");
    const prior = existsSync(mapPath) ? JSON.parse(readFileSync(mapPath, "utf8")) : {};
    const map = { ...prior, ...extractVariantMap(results.filter((r) => r.product).map((r) => ({
      bundle: BUNDLES.find((b) => b.handle === r.handle),
      product: r.product,
    }))) };
    const outPath = join(TOOLS, "shopify-variant-map.json");
    writeFileSync(outPath, JSON.stringify(map, null, 2) + "\n");
    console.log(`✓ Wrote ${outPath}`);

    const jsPath = join(ROOT, "site", "js", "shopify-variants.js");
    writeFileSync(
      jsPath,
      "/* AUTO-GENERATED by tools/sync-shopify-bundles.mjs — do not edit by hand */\n" +
        "window.RicciShopifyVariants = " +
        JSON.stringify(map, null, 2) +
        ";\n"
    );
    console.log(`✓ Wrote ${jsPath}`);
  }

  console.log("=== Summary ===");
  console.log(`${results.filter((r) => r.ok).length}/${results.length} bundles ${DRY_RUN ? "validated" : "synced"}`);
  process.exit(allOk ? 0 : 1);
}

main().catch((err) => {
  console.error("✗", err.message || err);
  process.exit(1);
});
