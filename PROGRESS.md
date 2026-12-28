# ShopWithUs — Progress & Handoff Log

**App Name:** `ShopWithUs`
**Project Path:** `C:\Antigravity projects\ShopWithUs`
**Active Integration:** Live Zepto MCP (`https://mcp.zepto.co.in/mcp`) — Blinkit backend retained but hidden in UI.

## Current Architecture
- **Brand:** `ShopWithUs` (renamed across UI, backend, PWA manifest, `.env`, `.env.example`, `docker-compose.yml`).
- **Instamart / Swiggy:** Completely removed from code, config, tests, and SQLite migrations. *(Separate public GitHub repo `GroceryApp` remains untouched.)*
- **No Demo / No Preview:** Removed `demoCatalog.ts`, `DemoProviderCartAdapter`, 19 bundled demo SKU JPGs, `Demo Mode` badges, and Zepto's `confirmOrder: false` preview route/stage. All catalog results, images (`cdn.zeptonow.com`), prices, stock, and carts come strictly live from Zepto MCP.
- **Direct Zepto Checkout Flow:**
  1. `Sync to Zepto Cart` → `update_cart` + `view_cart()` on persistent Streamable HTTP session (`device_id` persisted in SQLite).
  2. `Proceed to Zepto Checkout` → `GET /api/zepto/payment-methods` (`Cash on Delivery`, `Pay Online (UPI / Cards / Wallets)` + authoritative order total).
  3. Direct `Place Real Order · ₹…` button → `POST /api/zepto/checkout/confirm` (`confirmOrder: true`), returns order confirmation or secure `https://` Zepto payment link + `GET /api/zepto/orders/:orderId/payment-status`.

## How to Run Locally
```powershell
cd "C:\Antigravity projects\ShopWithUs"
# Terminal 1 (API Server on http://localhost:3001)
npm run start -w @quicksync/server
# Terminal 2 (PWA Frontend on http://localhost:5173)
npm run dev:web
```
