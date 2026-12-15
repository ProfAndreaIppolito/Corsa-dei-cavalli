# Corsa dei cavalli

Un modo giocoso per scegliere chi interrogare: gli alunni diventano fantini di una corsa di cavalli a ostacoli in 3D e chi arriva **ultimo** viene interrogato. Pensata per la lavagna interattiva (LIM) e per qualsiasi computer della scuola.

![La corsa in classe: a sinistra l'elenco della classe, a destra la pista 3D con un cavallo caduto nel fango dopo il primo ostacolo e l'avviso in alto](docs/corsa.jpg)

È una pagina web statica: funziona anche senza internet, aprendo direttamente `index.html`, e non invia dati da nessuna parte.

## Come funziona

- **Elenco della classe:** si inserisce una volta sola, anche incollandolo dal registro elettronico. Numeri e maiuscole vengono sistemati in automatico e i doppioni vengono segnalati.
- **Incolla da ClasseViva:** si può incollare direttamente la pagina delle presenze. L'app tiene solo i nomi e chi risulta assente oggi; date di nascita, sigle e appunti vengono scartati e non vengono salvati.
- **Estrazione dei partenti:** la pista ha 8 corsie, quindi a ogni corsa vengono estratti a sorte fino a 8 alunni tra quelli ancora in gioco. Con *N* alunni in gioco, ciascuno ha esattamente **1 possibilità su *N*** di essere interrogato.
- **Tre ostacoli:** una siepe, una barriera a strisce e un muretto da saltare lungo il percorso. Dopo ognuno c'è una pozzanghera di fango, in cui si atterra.
- **Imprevisti:** dopo un salto, ogni tanto un cavallo rallenta, scivola o cade nel fango (e poi si rialza e riparte). Un avviso sulla pista dice a chi è capitato e la classifica lo riporta.
- **Interrogati:** chi arriva ultimo viene spuntato e non viene più estratto finché non si preme «Ricomincia il giro». Le spunte si possono anche cambiare a mano.
- **Assenti:** escludono un alunno solo per il giorno in cui vengono segnati.
- **Cavalli in pista:** da 2 a 8 partenti per corsa.
- **Telecamere:** regia TV, elicottero o inseguimento. Dopo il primo arrivo l'inquadratura resta su chi deve ancora tagliare il traguardo.

## È un sorteggio alla pari

Gli imprevisti cambiano l'ordine d'arrivo, ma a ogni ostacolo hanno la stessa probabilità per tutti i cavalli, in qualunque corsia (il fango è solo scenografia: non cambia i tempi di nessuno). Nessun partente è trattato diversamente dagli altri, quindi ognuno ha la stessa probabilità di arrivare ultimo: su un milione di corse simulate con il codice dell'app, a 8 cavalli ogni corsia è arrivata ultima tra il 12,40% e il 12,56% delle volte (il valore esatto è 12,5%).

In una corsa a 8 capitano in media poco più di due imprevisti; una caduta circa una corsa su tre.

## In classe, passo per passo

1. Premi **Modifica elenco**, incolla i nomi della classe (uno per riga, oppure l'intera pagina delle presenze di ClasseViva) e premi **Salva elenco**. Va fatto una volta sola su ogni computer.
2. All'inizio della lezione segna gli **assenti**, oppure incolla di nuovo le presenze del giorno.
3. Premi **Avvia corsa**: l'app estrae i partenti tra gli alunni in gioco e mostra la probabilità di ciascuno.
4. Chi taglia il traguardo per ultimo viene interrogato e spuntato nell'elenco.
5. Quando tutta la classe è stata interrogata, premi **Ricomincia il giro**.

![Fine della corsa: l'ultimo arrivato viene interrogato](docs/interrogato.jpg)

## Cavalli e movimento

I cavalli hanno le proporzioni di un purosangue e mantelli diversi: baio con le estremità nere, sauro, morello, grigio pomellato, palomino, con balzane e liste bianche a caso.

Si muovono come cavalli veri. Cambiano andatura con la velocità: passo, trotto (con gli appoggi in diagonale), piccolo galoppo e galoppo disteso a quattro tempi, con la fase di sospensione in cui nessuno zoccolo tocca terra. Le zampe sono calcolate con la cinematica inversa: durante l'appoggio gli zoccoli restano fermi sul terreno mentre il corpo avanza.

![Quattro fasi di una falcata al galoppo](docs/galoppo.jpg)

Anche le velocità hanno la loro inerzia. Dai cancelletti i cavalli accelerano in modo progressivo (da 0 a circa 40 km/h in due secondi) fino a 60-65 km/h; quando uno rallenta perde velocità poco per volta, e dopo il traguardo il fantino lo riprende passando dal galoppo al trotto e al passo. In frenata il cavallo si siede sui posteriori e alza la testa, mentre il fantino si raddrizza in sella.

Sugli ostacoli il cavallo aggiusta la falcata, stacca con i posteriori, raccoglie gli anteriori sotto il petto e atterra prima con gli anteriori, dentro la pozzanghera: a ogni appoggio gli zoccoli sollevano schizzi di fango, e a ogni pozzanghera le zampe si sporcano un po' di più.

![Il salto della barriera: stacco, volo, discesa e atterraggio nel fango](docs/salto.jpg)

Quando cade, cade nel fango: la pozzanghera copre tutto il tratto in cui il cavallo va giù, striscia per qualche metro e resta a terra. Solleva una ventata di zolle, poi si rialza e riparte, e fino al traguardo lui e il fantino restano sporchi di fango.

![La caduta: il cavallo va giù nella pozzanghera, striscia nel fango, resta a terra e si rialza sporco](docs/caduta.jpg)

## Privacy

I nomi degli alunni **non fanno parte del codice** e non vengono mai inviati in rete. Elenco, spunte e assenze restano solo nella memoria del browser (`localStorage`) del computer su cui si usa l'app: ogni computer e ogni browser hanno il proprio elenco.

Per cancellare tutto basta eliminare i dati del sito dalle impostazioni del browser.

## Avvio

- **Sul computer:** scarica il progetto (pulsante *Code → Download ZIP*) e apri `index.html` con un browser recente che supporti WebGL.
- **Online con GitHub Pages:** nel repository apri *Settings → Pages*, scegli *Deploy from a branch*, ramo `main` e cartella `/ (root)`. Dopo un paio di minuti l'app è raggiungibile all'indirizzo `https://<nome-utente>.github.io/<nome-repository>/`.

Non serve installare né compilare nulla: sono solo file HTML, CSS e JavaScript.

## Struttura

| File | Contenuto |
| --- | --- |
| `index.html` | struttura della pagina |
| `app.js` | elenco della classe, estrazione, tempi di gara, imprevisti e classifica |
| `race3d.js` | scena 3D: pista, ostacoli, pozzanghere di fango, cavalli, andature, salti e telecamere |
| `styles.css` | grafica |
| `assets/vendor/three.min.js` | libreria [three.js](https://threejs.org) r152, inclusa per funzionare anche offline |
| `docs/` | immagini di questo README (nomi inventati) |

## Licenza

Il codice è distribuito con licenza [MIT](LICENSE). three.js è distribuito con licenza MIT ([testo della licenza](assets/vendor/LICENSE-three.txt)).
