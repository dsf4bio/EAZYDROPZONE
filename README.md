# 🪂 EasyDropZone

Centro di controllo per airdrop e programmi a punti su **EVM** e **Solana**.
Si entra con il wallet (MetaMask, Rabby, Coinbase Wallet, Phantom, Solflare, Backpack…) senza registrazione. I vecchi account e-mail possono ancora entrare da `index.html?email`.

## Cosa c'è in questa versione (remake — MVP wallet)

| Area | Funzioni |
|---|---|
| **Accesso** | *Connect wallet* → scelta EVM o Solana → elenco dei wallet installati nel browser (più quelli popolari da installare). Si firma un messaggio: gratis, nessuna transazione. Su mobile: link per aprire il sito dentro Phantom o MetaMask. |
| **Wallet** | Più wallet per account, EVM e Solana. Il wallet del login è **verificato** dal server; gli altri sono in sola lettura. Link a DeBank / Solscan. |
| **Scheda progetto** | Un solo modulo per creare e modificare: nome, breve descrizione, task (scritti a mano o scelti tra quelli comuni), link, wallet (anche con un clic dai propri), e in "Più dettagli" stato, scadenza, chain, punti, costi, note. La scheda espansa è in sola lettura; modifiche ed eliminazione solo da *Edit*. Data di creazione automatica. |
| **Progetti** | Stato (Research, Farming, Waiting TGE, Claimable, Claimed, Ended), chain, categoria, tag, punti, stagione, prossima scadenza (snapshot, TGE, claim…), costi e ricompense in USD, link, wallet usati, note. |
| **Task** | Task giornalieri, settimanali o una tantum con scadenza; contatore di giorni consecutivi (streak); suggerimenti pronti. |
| **Dashboard** | Statistiche (progetti attivi, task di oggi, prossima scadenza, risultato netto), lista "Oggi", scadenze dei prossimi 30 giorni, filtri per stato e chain, ricerca (`/`), nuovo progetto (`n`). |
| **Dati** | Export CSV e backup JSON. |
| **Sicurezza** | Row Level Security su tutte le tabelle, nessun `innerHTML` con dati utente, solo link `http(s)`, colonna `plan` non modificabile dal browser. |

Il sito resta **statico** (HTML + JavaScript moderno, nessun build): si pubblica su Vercel, Netlify, Cloudflare Pages o GitHub Pages come prima.

## Attivazione su Supabase (una volta sola)

1. **Database** — Supabase → *SQL Editor* → esegui, in ordine:
   - `supabase/migrations/20261130_wallet_mvp.sql`
   - `supabase/migrations/20261130b_auto_fill.sql` (colonne opzionali per il logo)
   - `supabase/migrations/20261130c_edz_points.sql` (punti $EDZ)
   - `supabase/migrations/20261130d_edz_project_created.sql` (+2 per ogni nuovo progetto)
   Sono sicuri da rieseguire e mantengono utenti e progetti esistenti.
2. **Login con wallet** — *Authentication → Sign In / Providers → Web3 Wallet*: attiva **Ethereum** e **Solana** (sono due interruttori separati).
3. **URL consentiti** — *Authentication → URL Configuration*:
   - *Site URL*: l'indirizzo del sito (es. `https://easydropzone.xyz`)
   - *Redirect URLs*: aggiungi `https://easydropzone.xyz/**` (e `http://localhost:8080/**` per i test locali).
   Supabase rifiuta le firme che arrivano da domini non elencati qui.
4. **Anti-abuso** (consigliato) — *Authentication → Rate Limits*: limite per i login Web3 (es. 30 ogni 5 minuti per IP) e, se serve, CAPTCHA.

## Punti $EDZ

Ogni azione nella dashboard fa guadagnare punti **$EDZ**, mostrati nel contatore animato in cima alla dashboard:

| Azione | $EDZ |
|---|---|
| Benvenuto (primo accesso) | +25 |
| Apertura della dashboard | +2 al giorno |
| Nuovo progetto | +2 (max 10 al giorno) |
| Scheda progetto completa (descrizione, link, wallet, almeno un task) | +10 per progetto |
| Task spuntato | +1 (max 30 al giorno) |
| Wallet collegato | +3 (max 10 wallet) |
| Progetto cancellato | restituisce i punti che aveva dato (−2, e −10 se era completo) |

I punti sono calcolati **solo dal database** (`supabase/migrations/20261130c_edz_points.sql`): il browser non può scriverli. Ogni movimento è registrato in `edz_ledger`. I $EDZ non hanno valore economico e non garantiscono un token futuro.

## SEO

Pagine in 13 lingue, sitemap, dati strutturati, immagine social e guida per Google/Bing: vedi [SEO.md](SEO.md). Per modificare i testi della home: `seo/i18n.json` e poi `node seo/build.mjs`.

## Struttura

```
index.html, <lingua>/    home e pagine tradotte (generate da seo/build.mjs)
dashboard.html          area riservata (servita come /dashboard)
assets/css/             stili (app, landing, dashboard)
assets/js/config.js     URL e chiave pubblica Supabase, testo della firma
assets/js/wallets.js    scoperta wallet e login Web3
assets/js/data.js       accesso al database
assets/js/tasks.js      logica dei task ricorrenti, streak e task comuni
assets/js/dashboard.js  interfaccia della dashboard
assets/js/edz.js        contatore dei punti $EDZ
supabase/migrations/    schema del database e regole di sicurezza
tests/                  test della migrazione (Postgres) e test nel browser (Playwright)
```

## Test

```bash
# Migrazione su un Postgres locale usa-e-getta (serve Postgres installato, utente non root)
tests/sql/run.sh

# Test end-to-end in Chrome con Supabase e wallet simulati (serve Playwright)
NODE_PATH=$(npm root -g) node tests/browser/e2e.cjs
```

Avvio locale: `python3 -m http.server 8080` nella cartella del progetto, poi http://localhost:8080.

## Prossimi passi

- [ ] Avvisi su Telegram ed e-mail per scadenze e task (Edge Function + cron)
- [ ] Attività on-chain automatica dei wallet (transazioni, volume, gas per protocollo)
- [ ] Radar dei claim e protezione anti-truffa (token falsi, approvals rischiose)
- [ ] AI: incolli un link e ottieni la checklist dei task; briefing giornaliero
- [ ] Piano Pro: Stripe (carta) + pagamento in USDC/SOL o pass NFT
- [ ] Spazi per gruppi/community con liste condivise
