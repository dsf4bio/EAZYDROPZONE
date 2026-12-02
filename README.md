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
   - `supabase/migrations/20261130e_donations_streak.sql` (donazioni e serie giornaliera)
   - `supabase/migrations/20261130f_anti_abuse.sql` (limiti anti-abuso)
   - `supabase/migrations/20261201g_manual_claims.sql` (claim manuale: bonus benvenuto +25 e bonus supporto +100)
   - `supabase/migrations/20261201h_donation_1000.sql` (bonus supporto portato a +1000; chi aveva già +100 può riscattare +900)
   - `supabase/migrations/20261201i_referrals_shares.sql` (link invito, referral +50/+50, post su X +10)
   - `supabase/migrations/20261201j_x_account.sql` (account X collegato: +10, uno per dashboard; i post devono essere suoi)
   - `supabase/migrations/20261201k_x_optional.sql` (collegamento X facoltativo: i post si validano con il codice invito)
   - `supabase/migrations/20261201l_referral_on_create.sql` (bonus referral appena il nuovo utente crea la prima scheda, anche incompleta)
   - `supabase/migrations/20261202m_donation_intents.sql` (importo esatto con cifre identificative: un hash copiato non vale)

   Oppure, in un colpo solo: `supabase/all_migrations.sql` (tutte, in ordine).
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
| Scheda progetto completa (descrizione di almeno 10 caratteri, link web, wallet valido, almeno un task) | +10 (max 5 al giorno, prime 50 schede) |
| Task spuntato | +1 (max 30 al giorno) |
| Wallet collegato | +3 (max 10 wallet) |
| 7 giorni consecutivi di accesso | +5 ogni 7 giorni |
| Donazione BTC o ETH verificata on-chain (da ~$7), poi Claim | +1000 (una volta per account) |
| Progetto cancellato | restituisce i punti che aveva dato (−2, e −10 se era completo) |

I punti sono calcolati **solo dal database** (`supabase/migrations/20261130c_edz_points.sql`): il browser non può scriverli. Ogni movimento è registrato in `edz_ledger`. I $EDZ non hanno valore economico e non garantiscono un token futuro.

### Limiti anti-abuso (nel database)
100 schede per utente, 20 nuove schede all'ora, 50 task per scheda, 10 link e 10 wallet per scheda. La data di creazione la decide il server. I bonus +10 oltre il limite giornaliero vengono pagati all'apertura della dashboard nei giorni successivi.

## Invita & guadagna (referral e post su X)

- Ogni account ha un link invito `https://easydropzone.com/r/CODICE` (sezione "Invite & earn" della dashboard).
- **Referral:** chi entra dal link (o inserisce il codice a mano in "Have an invite code?") ottiene **+50 $EDZ** e chi ha invitato **+50 $EDZ**, appena il nuovo utente crea la sua prima scheda progetto, anche incompleta. Solo account nuovi (meno di 3 giorni), mai il proprio codice; max 10 bonus referral al giorno e 100 in totale per chi invita.
- **Account X (facoltativo, spento):** `X_CONNECT_ENABLED` in `assets/js/config.js` è `false`, quindi non serve un'app su X Developer: i post si validano con il codice invito. Se un giorno lo si attiva, "Connect X" collega l'account X alla dashboard (Supabase `linkIdentity`, provider **X / Twitter (OAuth 2.0)**): **+10 $EDZ**, un solo account X per dashboard e un solo bonus per account X. Configurazione: X Developer Portal → app OAuth 2.0 con callback `https://hazsagekjopuvxknqoxa.supabase.co/auth/v1/callback`; Supabase → Authentication → Providers → X / Twitter (OAuth 2.0) con Client ID e Secret; Supabase → Authentication → abilitare **Allow manual linking**.
- **Post su X:** "Post on X" apre X con un testo già pronto (link e codice). L'utente incolla il link del post e la Edge Function `verify-share` controlla, tramite gli endpoint pubblici di embed di X (oEmbed, nessuna API a pagamento), che il post sia pubblico, scritto dall'account X collegato e contenga il suo codice: **+10 $EDZ** per post, massimo 2 per account, ogni post vale una volta sola.
- Deploy della funzione: `supabase functions deploy verify-share` oppure, dal pannello, Edge Functions → nuova funzione con nome esatto `verify-share` e il contenuto di `supabase/functions/verify-share/single-file.ts`.

## Donazioni (+1000 $EDZ)

**Anti-furto di hash:** un hash di transazione è pubblico, quindi da solo non prova nulla. Prima di inviare, l'utente preme "Get my exact amount": il server gli assegna l'importo con cifre finali casuali (es. 0.002341234 ETH o 0.00100417 BTC), valido 48 ore. La donazione vale solo se arriva con quell'importo esatto e dopo la richiesta, oppure (solo ETH) se parte dal wallet di login verificato. I wallet "osservati" non contano come mittenti.


Nella dashboard la sezione **Support EasyDropZone** mostra gli indirizzi BTC ed ETH con copia e QR code.
- **ETH** (Ethereum, Base, Arbitrum, Optimism): dona con un clic dal wallet; la transazione viene verificata in automatico.
- **BTC**: si invia all'indirizzo (QR) e si incolla l'ID della transazione.

La verifica la fa la Edge Function `supabase/functions/verify-donation`: controlla on-chain destinatario, importo minimo (~7 USD al prezzo live; solo mainnet), esito e, per ETH, che il mittente sia un wallet dell'utente. Ogni transazione vale una sola volta; il bonus +1000 è **una volta per account**.

Attivazione (una volta):
1. SQL Editor: esegui `supabase/migrations/20261130e_donations_streak.sql`.
2. Supabase → **Edge Functions** → *Deploy a new function* → *Via Editor*, nome `verify-donation`, incolla il contenuto di `supabase/functions/verify-donation/single-file.ts` e premi *Deploy*. Lascia attiva l'opzione *Verify JWT*.
   In alternativa con la CLI: `supabase functions deploy verify-donation`.
3. Facoltativo (*Edge Functions → Secrets*): `DONATION_BTC`, `DONATION_EVM`, `MIN_DONATION_WEI`, `MIN_DONATION_SATS`, `RPC_ETHEREUM`, `RPC_BASE`, `RPC_ARBITRUM`, `RPC_OPTIMISM`.

Test della logica di verifica: `node --experimental-strip-types tests/functions/verify.test.mjs`.

> Dare punti in cambio di una donazione, se i punti diventassero un token, può essere considerato una vendita di token (in UE: MiCA). Il bonus è fisso e una volta per account, e i $EDZ sono dichiarati senza valore; prima di un eventuale token serve un parere legale.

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
assets/js/support.js    sezione donazioni BTC/ETH
assets/js/guide.js      primi passi, aiuto to-do, export calendario
supabase/migrations/    schema del database e regole di sicurezza
tests/                  test della migrazione (Postgres) e test nel browser (Playwright)
```

## Pubblicare un aggiornamento

Prima di ogni push che cambia CSS o JavaScript:

```bash
node tools/bump-version.mjs   # nuova versione su tutti i file (cache)
node seo/build.mjs            # rigenera le pagine della home
```

Così i browser scaricano sempre i file nuovi e non mescolano pagina nuova e script vecchi.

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
