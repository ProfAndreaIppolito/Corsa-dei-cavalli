# Corsa dei cavalli

Un modo giocoso per scegliere chi interrogare: gli alunni diventano fantini di una corsa di cavalli in 3D e chi arriva **ultimo** viene interrogato.

È una pagina web statica: funziona anche senza internet, aprendo direttamente `index.html`, e non invia dati da nessuna parte.

## Come funziona

- **Elenco della classe:** si inserisce una volta sola, anche incollandolo dal registro elettronico. Numeri e maiuscole vengono sistemati in automatico e i doppioni vengono segnalati.
- **Incolla da ClasseViva:** si può incollare direttamente la pagina delle presenze. L'app tiene solo i nomi e chi risulta assente oggi; date di nascita, sigle e appunti vengono scartati e non vengono salvati.
- **Estrazione dei partenti:** la pista ha 8 corsie, quindi a ogni corsa vengono estratti a sorte fino a 8 alunni tra quelli ancora in gioco. Con *N* alunni in gioco, ciascuno ha esattamente **1 possibilità su *N*** di essere interrogato.
- **Interrogati:** chi arriva ultimo viene spuntato e non viene più estratto finché non si preme «Ricomincia il giro». Le spunte si possono anche cambiare a mano.
- **Assenti:** escludono un alunno solo per il giorno in cui vengono segnati.
- **Cavalli in pista:** da 2 a 8 partenti per corsa.
- **Telecamere:** regia TV, elicottero o inseguimento.

## Privacy

I nomi degli alunni **non fanno parte del codice** e non vengono mai inviati in rete. Elenco, spunte e assenze restano solo nella memoria del browser (`localStorage`) del computer su cui si usa l'app: ogni computer e ogni browser hanno il proprio elenco.

Per cancellare tutto basta eliminare i dati del sito dalle impostazioni del browser.

## Avvio

- **Sul computer:** scarica il progetto e apri `index.html` con un browser recente (serve il supporto per WebGL).
- **Online con GitHub Pages:** nel repository apri *Settings → Pages*, scegli *Deploy from a branch*, ramo `main` e cartella `/ (root)`. Dopo un paio di minuti l'app è raggiungibile all'indirizzo `https://<nome-utente>.github.io/<nome-repository>/`.

Non serve installare né compilare nulla: sono solo file HTML, CSS e JavaScript.

## Struttura

| File | Contenuto |
| --- | --- |
| `index.html` | struttura della pagina |
| `app.js` | elenco della classe, estrazione, corsa e classifica |
| `race3d.js` | scena 3D: pista, cavalli, cancelletti e telecamere |
| `styles.css` | grafica |
| `assets/vendor/three.min.js` | libreria [three.js](https://threejs.org) r152, inclusa per funzionare anche offline |

## Licenza

Il codice è distribuito con licenza [MIT](LICENSE). three.js è distribuito con licenza MIT ([testo della licenza](assets/vendor/LICENSE-three.txt)).
