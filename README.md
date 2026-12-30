# SideBuySide

SideBuySide started as a Chrome Manifest V3 extension and companion web app designed to turn shopping into a unified, cross-retailer shelf powered by an AI agent (**SideKick**).

> **Status: Archived / Rethinking (December 2026)** — Deployed live on Google Cloud to validate the concept, then taken down to rethink the product from first principles.

## Reflection (December 2026)

When we brainstormed SideBuySide in September 2026, the vision was genuinely exciting: breaking product recommendations out of the walled gardens of individual e-commerce sites and putting shoppers back in control.

Once we built the full prototype and deployed it live, however, it failed to deliver that excitement. In practice, the experience felt like a list of bookmarked shopping links, and prompted shopping personas ("Expert", "Bestie", "Mom", "Financial Advisor") felt flat compared to the rapid leap in general personal agents (Muse, Dots, Duets, Gemini agents, and ChatGPT).

In less than **three months**, the ground shifted completely:
- **Browser extensions became unnecessary friction.** Back in September, ChatGPT didn't even have a Chrome extension; now general agents don't even need one — autonomous browsing lets them navigate across the entire web directly.
- **Agents outgrew static comparison UIs.** Modern personal agents can browse across platforms, sign up on secondhand marketplaces to compare options, and even call sellers to negotiate prices on a user's behalf.
- **Wrapper-level features were commoditized overnight.** Manual product clipping, static comparison tables, and prompted chat personas no longer hold standalone product value.

### What Still Holds Value Going Forward
Getting the prototype all the way to a live site was still worth it — it killed the illusion fast and clarified what *isn't* solved yet in an agent-first world:
1. **A private, portable preference & memory layer** — Who owns a shopper's cross-retailer history (sizing, returns, taste, warranties, household constraints) so *any* personal agent can query it cleanly without locking the user inside one vendor's walled garden.
2. **Real human social trust** — Agents can scrape and haggle, but they can't replace knowing what friends, roommates, or trusted peers actually bought and kept.
3. **Agent-native rails over human UI** — Building tools, structured data, or private vaults that personal agents call, rather than another manual bookmarking shelf for humans.

---

Right-click a shopping product page, choose **Add2SideBuySide**, and the extension extracts product metadata into a card. 

## Elevator Pitch

Check out our pitch video here:

https://github.com/user-attachments/assets/051c5c0b-b16d-45f8-a57d-1da5d017e5b5


## Who is Sidekick

Sidekick is SideBuySide’s AI agent. It helps you organize your Side Shelf, compare items within the same category, and scout the internet for better deals.

## Q: How does SideBuySide keep my data private and still give me tailored recommendations?

Most shopping platforms personalize by collecting your history on their servers. SideBuySide takes a different approach, inspired by Retrieval-Augmented Generation (RAG).

Your shopping history lives in a **private vector database on your own device**, not on our servers or any vendor's. Each purchase, saved item and preference is stored as a searchable "memory" that only you control.

When you ask SideKick to find a better deal, it **retrieves only what's relevant to that one shopping task**. Say you're looking for running shoes. SideKick might pull your usual size, the brands you've bought before and your typical price range. It won't touch your grocery orders or last year's electronics purchases. That small, task-specific context shapes the search, and vendors see only an anonymous product request. Your full history never leaves your hands.

## What SideKick can do

SideKick runs as a tool-calling agent on the Node backend (supporting Google Gemini API and OpenAI-compatible providers). It never answers from memory about your shelf — it calls a tool, and anything a tool could not establish is reported as missing rather than guessed.

### Organize the shelf

| Tool | What it does |
| --- | --- |
| `list_items` | Filter by text, store, brand, category, tag, or price range, and sort by price, rating, recency, or value for money. |
| `organize_items` | Group and physically reorder the cards by store, brand, price band, category, value, rating, recency, or duplicate cluster. |
| `tag_items` | Label cards (`finalist`, `too pricey`, …) and add a one-line note. Labels survive re-adding the page and show up on the card. |
| `find_duplicates` | Spot the same product saved from two different stores and show the price spread inside each cluster. |

### Compare what is on it

| Tool | What it does |
| --- | --- |
| `compare_items` | An attribute-by-attribute matrix with per-attribute winners, the price spread in money and percent, and an explicit list of which facts are missing on which card. |
| `rank_items` | A weighted score across price, rating, review volume, and availability, with a per-item breakdown and a confidence level that drops when fields had to be estimated. |
| `price_summary` | Per-currency statistics plus an approximate combined total. |

Prices from different currencies are normalized through an offline rate table before anything is compared, and every converted figure is flagged approximate so SideKick has to say so.

### Search the internet for a better deal

| Tool | What it does |
| --- | --- |
| `search_deals` | Builds a query from a saved card (or your own text), searches the web, and by default opens the top results server-side to read their real prices instead of trusting a snippet. |
| `fetch_offer` | Opens one product URL and extracts price, currency, availability, rating, and seller from its JSON-LD or meta tags. |
| `evaluate_deal` | Does the savings math against the saved card — landed price including shipping, savings in money and percent, ranked best-first — and attaches the caveats that make a deal worse than it looks (unconfirmed price, marketplace seller, refurbished stock, currency conversion, a title that does not match the saved model). |

Results come back into the side panel as deal cards with a confirmed/unconfirmed badge, and the best find is summarized on the shelf card itself.

Outbound fetches are restricted to public http(s) addresses: private, loopback, and link-local targets are refused, redirects are re-validated at every hop, and responses are size- and time-capped.

### Remember the shelf and recommend from it

The side panel keeps an append-only log of what you save, cart, remove, and hunt deals on. The backend folds that log into a vector database — one record per product, carrying its facts, its interaction history, and an embedding of its description — so SideKick can search what you have shopped for by meaning rather than by exact words.

| Tool | What it does |
| --- | --- |
| `search_history` | Semantic search across every product ever saved, including cards you removed. Filter by store, brand, category, or whether it is still on the shelf. |
| `similar_items` | The nearest neighbours of one card or of a description — what you already considered before. |
| `taste_profile` | Favourite brands, stores, and categories, recurring themes, and the price range you actually shop in per category. |
| `recommend_products` | Ranks past items you never kept against your taste profile, and with `include_web` also searches the internet and re-ranks the findings by profile fit. |

Each interaction is weighted by what it says and how recent it is: carting a product counts for far more than saving it, and a removal that was never reversed pushes a product down instead of being averaged away. Every recommendation names the saved items that justify it, so a suggestion can be checked rather than taken on faith.

Removing a card takes it off the shelf but keeps it in memory — that is what makes "you looked at three of these and bought none" possible. **Settings → Forget shelf history** deletes the index and the local log.

## Setup

```bash
cp backend/.env.example backend/.env   # add your GEMINI_API_KEY (or OPENAI_API_KEY)
npm start                              # web app + API on http://localhost:8080
npm test                               # backend test suite
```

Then load `extension/` as an unpacked extension (`chrome://extensions` → Developer mode → Load unpacked) and point **Settings** at your backend URL.


