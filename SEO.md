# SEO: come far trovare EasyDropZone nel mondo

## Cosa c'è già nel sito

| Elemento | File | A cosa serve |
|---|---|---|
| URL puliti (senza `.html`) | `vercel.json` (`cleanUrls`) | `/dashboard` invece di `/dashboard.html`; i vecchi link `.html` vengono reindirizzati in automatico |
| Pagine in 13 lingue | `index.html`, `it/`, `es/`, `pt/`, `fr/`, `de/`, `tr/`, `ru/`, `zh/`, `ko/`, `ja/`, `vi/`, `id/` | Ogni paese trova la pagina nella sua lingua |
| `hreflang` + `x-default` | nell'`<head>` di ogni pagina e nella sitemap | Google mostra la lingua giusta a ogni utente |
| Titolo e descrizione per lingua | `seo/i18n.json` | Il testo che compare nei risultati di ricerca |
| Dati strutturati (JSON-LD) | nell'`<head>` | WebApplication gratuita, Organization, WebSite, FAQ, HowTo |
| Contenuto indicizzabile | sezioni "Come funziona", "Funzioni", "FAQ" | Testo che i motori leggono e su cui posizionano il sito |
| Anteprima social | `og-image.png` + meta Open Graph / Twitter | Immagine e testo quando il link viene condiviso su X, Telegram, Discord, WhatsApp |
| Icone | `favicon.svg`, `favicon-32.png`, `apple-touch-icon.png`, `icon-*.png`, `site.webmanifest` | Icona nei risultati, nei tab, installazione su telefono |
| `sitemap.xml` | radice | Elenco di tutte le pagine per i motori |
| `robots.txt` | radice | Indicizza tutto tranne `/dashboard` (area privata) |
| `llms.txt` | radice | Descrizione per i motori di ricerca AI (ChatGPT, Perplexity, Claude) |
| IndexNow | `<chiave>.txt` + `seo/indexnow.mjs` | Avvisa subito Bing, Yandex, Naver, Seznam a ogni aggiornamento |
| Pagina 404 | `404.html` | Pagina non trovata con link alla home |

## Come modificare i testi

1. Modifica `seo/i18n.json` (una sezione per lingua). La pagina è in `seo/landing.template.html`.
2. Esegui `node seo/build.mjs`: rigenera tutte le pagine e la sitemap.
3. Fai il commit e il push. Vercel pubblica da solo.
4. Facoltativo: `node seo/indexnow.mjs` per avvisare subito Bing e gli altri.

Per aggiungere una lingua basta una nuova sezione in `seo/i18n.json` con un nuovo `path` (es. `/pl`), poi aggiungerla a `llms.txt`.

## Da fare a mano (una volta, circa 30 minuti)

### 1. Google Search Console (Google, il motore più usato al mondo)
1. Apri https://search.google.com/search-console e aggiungi la proprietà **Prefisso URL**: `https://eazydropzone.vercel.app/`.
2. Verifica con il metodo **Tag HTML**: copia il contenuto del tag `google-site-verification` e mandamelo, oppure aggiungilo tu nell'`<head>` di `seo/landing.template.html` e rigenera.
3. Menu *Sitemap* → invia `sitemap.xml`.
4. *Controllo URL* → incolla la home → **Richiedi indicizzazione**. Ripeti per 2 o 3 lingue principali.

### 2. Bing Webmaster Tools (Bing e i servizi che usano il suo indice, come Copilot)
1. Apri https://www.bing.com/webmasters → **Importa da Google Search Console** (più veloce), oppure aggiungi il sito a mano.
2. Invia `https://eazydropzone.vercel.app/sitemap.xml`.
3. IndexNow è già pronto: dopo ogni aggiornamento esegui `node seo/indexnow.mjs`.

### 3. Motori locali (facoltativi, per i mercati crypto più grandi)
- **Yandex** (Russia e paesi CIS): https://webmaster.yandex.com, invia la sitemap. Riceve già gli avvisi IndexNow.
- **Naver** (Corea del Sud): https://searchadvisor.naver.com, verifica con tag HTML e invia la sitemap.
- **Baidu** (Cina): https://ziyuan.baidu.com. Registrazione più complessa e risultati limitati per i siti ospitati fuori dalla Cina: da fare solo se punti a quel mercato.

### 4. Dominio proprio (consigliato)
`eazydropzone.vercel.app` funziona, ma un dominio tuo (es. `easydropzone.xyz` o `.io`) pesa di più per i motori e riduce gli avvisi dei wallet.
1. Compralo e collegalo in Vercel → *Settings → Domains*.
2. Sostituisci l'indirizzo in `seo/i18n.json` (`site`), `robots.txt` e `llms.txt`, poi esegui `node seo/build.mjs`.
3. Aggiungi il dominio anche in Supabase → *Authentication → URL Configuration*.
4. In Search Console aggiungi la nuova proprietà e usa *Cambio di indirizzo*.

**Nome**: il dominio si scrive *eazy*, il marchio *Easy*. I motori collegano già le due forme (dichiarate nei dati strutturati), ma conviene sceglierne una sola per dominio, logo e social.

### 5. Link verso il sito (fanno salire il posizionamento)
- Profilo X / Telegram / Discord del progetto con il link nella bio.
- Directory: Product Hunt, AlternativeTo (alternativa a Earnifi, DropsTab, Alpha Drops), DappRadar, Alchemy Dapp Store, liste "awesome" su GitHub dedicate a strumenti crypto.
- Repository GitHub: aggiungi descrizione, sito e topic (`airdrop`, `airdrop-tracker`, `crypto`, `web3`, `solana`, `ethereum`, `defi`).
- Thread e post su Reddit (r/airdrops, r/CryptoAirdrop) e guide su Medium o Mirror che spiegano come organizzare il farming.

## Parole chiave coperte
airdrop tracker, crypto airdrop tracker, free airdrop tracker, airdrop checklist, airdrop farming, points program tracker, Solana airdrop tracker, EVM airdrop, retroactive airdrop, testnet tasks, claim airdrop, e le traduzioni in ciascuna lingua (es. *tracker airdrop*, *rastreador de airdrops*, *трекер аирдропов*, *空投追踪*, *에어드랍 트래커*, *エアドロップ管理*).
