# SideBuySide

SideBuySide started as a Chrome Manifest V3 extension and companion web app designed to turn shopping into a unified, cross-retailer shelf powered by an AI agent (**SideKick**).

> **Status: Archived / Rethinking (December 2026).** It was deployed live on Google Cloud to validate the concept, then taken down to rethink the product from first principles.

<p align="center">
  <img src="docs/add2sidebuyside-flow.svg" width="800" alt="Animated walkthrough: right-click a product page, choose Add2SideBuySide from the menu, and the side panel opens with the product's name, price, store and rating as a shelf card.">
</p>

## Reflection (December 2026)

When we brainstormed SideBuySide in September 2026, the idea felt exciting: pull product recommendations out of each store's walled garden and put the shopper back in control, with one shelf across every retailer.

Once we built the whole thing and put it live, it didn't deliver that feeling. In use it was a list of bookmarked shopping links, and the prompted personas ("Expert", "Bestie", "Mom", "Financial Advisor") felt flat next to how fast general personal agents (Muse, Dots, Duets, Gemini agents, ChatGPT) were improving.

### We are no longer living in the 2015 web

SideBuySide was designed for the 2015 web: open product pages that any extension, scraper, or search engine could read, so whoever aggregated them could build on top. In less than three months, general agents broke that assumption from the other side:

- **General agents already break down the walls.** Back in September, ChatGPT didn't even have a Chrome extension. Now general agents don't need one: they browse any site directly, compare stores, sign up on second-hand marketplaces, and can even message or call a seller to negotiate. A browser extension that clips product pages is just friction in front of that.
- **Wrapper features stopped being products.** Product clipping, comparison tables, and prompted chat personas are now things any general agent does in passing.
- **I think the web will answer by closing up.** When an agent can read and act on every open page, the places that hold real value (listings, prices, reviews, people) have every reason to wall themselves off. I expect the web to move toward isolated islands like Xiaohongshu or Facebook Marketplace, where open access may only be available through a gated app, behind a login, on that platform's terms.

So the open, crawlable shopping web SideBuySide was built to aggregate is the part that is disappearing.

### What still holds value

Getting the prototype all the way to a live site was still worth it. It killed the illusion fast and showed what an agent-first, island-shaped web still hasn't solved:

1. **A private, portable preference and memory layer.** The shopper should own their cross-retailer history (sizes, returns, taste, warranties, household constraints) so any agent can query it, instead of each island or agent vendor keeping its own copy.
2. **Real human trust.** Agents can browse and haggle, but they can't replace knowing what friends, roommates, or trusted peers actually bought and kept.
3. **Agent-native rails over human UI.** The useful thing to build is tools, structured data, and private vaults that agents call, rather than another bookmarking shelf for humans.

<p align="center">
  <img src="docs/then-now-divider.svg" width="800" alt="Divider: a thin timeline from September to December 2026, with a dot rewinding from today's reflection back to the excitement of September.">
</p>

> Back to September 2026, when we were so excited for this idea.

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

SideKick runs as a tool-calling agent on the Node backend (supporting Google Gemini API and OpenAI-compatible providers). It never answers from memory about your shelf. It calls a tool, and anything a tool could not establish is reported as missing rather than guessed.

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
| `evaluate_deal` | Does the savings math against the saved card (landed price including shipping, savings in money and percent, ranked best-first) and attaches the caveats that make a deal worse than it looks (unconfirmed price, marketplace seller, refurbished stock, currency conversion, a title that does not match the saved model). |

Results come back into the side panel as deal cards with a confirmed/unconfirmed badge, and the best find is summarized on the shelf card itself.

Outbound fetches are restricted to public http(s) addresses: private, loopback, and link-local targets are refused, redirects are re-validated at every hop, and responses are size- and time-capped.

### Remember the shelf and recommend from it

The side panel keeps an append-only log of what you save, cart, remove, and hunt deals on. The backend folds that log into a vector database, with one record per product carrying its facts, its interaction history, and an embedding of its description, so SideKick can search what you have shopped for by meaning rather than by exact words.

| Tool | What it does |
| --- | --- |
| `search_history` | Semantic search across every product ever saved, including cards you removed. Filter by store, brand, category, or whether it is still on the shelf. |
| `similar_items` | The nearest neighbours of one card or of a description, showing what you already considered before. |
| `taste_profile` | Favourite brands, stores, and categories, recurring themes, and the price range you actually shop in per category. |
| `recommend_products` | Ranks past items you never kept against your taste profile, and with `include_web` also searches the internet and re-ranks the findings by profile fit. |

Each interaction is weighted by what it says and how recent it is: carting a product counts for far more than saving it, and a removal that was never reversed pushes a product down instead of being averaged away. Every recommendation names the saved items that justify it, so a suggestion can be checked rather than taken on faith.

Removing a card takes it off the shelf but keeps it in memory, which is what makes "you looked at three of these and bought none" possible. **Settings → Forget shelf history** deletes the index and the local log.

## Setup

```bash
cp backend/.env.example backend/.env   # add your GEMINI_API_KEY (or OPENAI_API_KEY)
cp .env.example .env                   # Firebase web config for the React site (VITE_FIREBASE_*)
npm install && npm run build           # build the web app into web/dist
npm start                              # web app + API on http://localhost:8080
npm test                               # backend test suite
```

Keys live only in `.env` files, which git and `gcloud` ignore. For a Cloud Run deploy, store backend secrets (`GEMINI_API_KEY`, `OPENAI_API_KEY`, and the required `SIDEBUYSIDE_TOKEN`) in Secret Manager (`--set-secrets`) instead of plain environment variables, set `CORS_ALLOWED_ORIGINS` to your deployed site and extension origins, and pass the `VITE_FIREBASE_*` values as build-time environment variables, since Vite bakes them into the built site. Persistent shelf vector memory stays local-only and is isolated per request on Cloud Run.

Then load `extension/` as an unpacked extension (`chrome://extensions` → Developer mode → Load unpacked) and point **Settings** at your backend URL.


