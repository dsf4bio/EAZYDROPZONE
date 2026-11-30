# 🪂 EasyDropZone

Centro di controllo per airdrop e programmi a punti su **EVM** e **Solana**.
Si entra con il wallet (MetaMask, Rabby, Coinbase Wallet, Phantom, Solflare, Backpack…) senza registrazione; l'e-mail resta disponibile per gli account creati prima.

## Cosa c'è in questa versione (remake — MVP wallet)

| Area | Funzioni |
|---|---|
| **Accesso** | Un solo pulsante *Connect wallet* che apre la scelta EVM / Solana. Login firmando un messaggio (Sign in with Ethereum / Solana, EIP-4361): gratis, nessuna transazione, nessun accesso ai fondi. Scoperta automatica di tutti i wallet EVM installati (EIP-6963). Su mobile: link per aprire il sito dentro Phantom o MetaMask. E-mail + password come alternativa. |
| **Wallet** | Più wallet per account, EVM e Solana. Il wallet del login è **verificato** dal server; gli altri sono in sola lettura. Link a DeBank / Solscan. |
| **Aggiunta automatica** | Cerchi un protocollo o incolli il suo sito: nome, logo, sito, X, chain, categoria e presenza del token arrivano dal catalogo pubblico DeFiLlama; vengono creati i task tipici della categoria e assegnato il wallet del login. Suggerimenti: protocolli senza token con TVL più alto. Se non è in catalogo basta il nome. |
| **Progetti** | Stato (modificabile con un clic dal dettaglio) (Research, Farming, Waiting TGE, Claimable, Claimed, Ended), chain, categoria, tag, punti, stagione, prossima scadenza (snapshot, TGE, claim…), costi e ricompense in USD, link, wallet usati, note. |
| **Task** | Task giornalieri, settimanali o una tantum con scadenza; contatore di giorni consecutivi (streak); suggerimenti pronti. |
| **Dashboard** | Statistiche (progetti attivi, task di oggi, prossima scadenza, risultato netto), lista "Oggi", scadenze dei prossimi 30 giorni, filtri per stato e chain, ricerca (`/`), nuovo progetto (`n`). |
| **Dati** | Export CSV e backup JSON. |
| **Sicurezza** | Row Level Security su tutte le tabelle, nessun `innerHTML` con dati utente, solo link `http(s)`, colonna `plan` non modificabile dal browser. |

Il sito resta **statico** (HTML + JavaScript moderno, nessun build): si pubblica su Vercel, Netlify, Cloudflare Pages o GitHub Pages come prima.

## Attivazione su Supabase (una volta sola)

1. **Database** — Supabase → *SQL Editor* → esegui, in ordine:
   - `supabase/migrations/20261130_wallet_mvp.sql`
   - `supabase/migrations/20261130b_auto_fill.sql` (logo e dati del catalogo)
   Sono sicuri da rieseguire e mantengono utenti e progetti esistenti.
2. **Login con wallet** — *Authentication → Sign In / Providers → Web3 Wallet*: attiva **Ethereum** e **Solana** (sono due interruttori separati).
3. **URL consentiti** — *Authentication → URL Configuration*:
   - *Site URL*: l'indirizzo del sito (es. `https://easydropzone.xyz`)
   - *Redirect URLs*: aggiungi `https://easydropzone.xyz/**` (e `http://localhost:8080/**` per i test locali).
   Supabase rifiuta le firme che arrivano da domini non elencati qui.
4. **Anti-abuso** (consigliato) — *Authentication → Rate Limits*: limite per i login Web3 (es. 30 ogni 5 minuti per IP) e, se serve, CAPTCHA.

## Struttura

```
index.html              pagina di accesso (wallet + e-mail)
dashboard.html          area riservata
assets/css/             stili (app, landing, dashboard)
assets/js/config.js     URL e chiave pubblica Supabase, testo della firma
assets/js/wallets.js    scoperta wallet e login Web3
assets/js/data.js       accesso al database
assets/js/tasks.js      logica dei task ricorrenti, streak e task suggeriti per categoria
assets/js/catalog.js    catalogo protocolli DeFiLlama (cache 24h nel browser)
assets/js/dashboard.js  interfaccia della dashboard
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
